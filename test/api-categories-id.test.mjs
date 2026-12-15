import test from 'node:test';
import assert from 'node:assert/strict';

import { onRequestPut } from '../functions/api/categories/[id].js';
import { onRequestPost as submit } from '../functions/api/config/submit.js';
import { onRequestDelete as reject } from '../functions/api/pending/[id].js';
import { fixture } from './helpers/bookmark-sync-fixture.mjs';

function deleteCategory(env) {
  const request = new Request('https://nav.example/api/categories/1', {
    method: 'PUT', headers: { Cookie: 'admin_session=admin' }, body: JSON.stringify({ reset: true }),
  });
  return onRequestPut({ env, request, params: { id: '1' } });
}

function submitSite(env) {
  const request = new Request('https://nav.example/api/config/submit', {
    method: 'POST', body: JSON.stringify({ name: '投稿', url: 'https://pending.example', catelog_id: 1 }),
  });
  return submit({ env, request });
}

test('待审投稿阻止删除分类，驳回后可删除，已删除或私密分类不能再收到投稿', async t => {
  const { db, env } = fixture();
  t.after(() => db.close());
  env.ENABLE_PUBLIC_SUBMISSION = 'true';
  db.exec("INSERT INTO category (id, catelog) VALUES (1, '公开')");
  assert.equal((await submitSite(env)).status, 201);
  const pending = db.prepare('SELECT * FROM pending_sites').get();
  assert.equal(pending.catelog_name, '公开');
  const response = await deleteCategory(env);
  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /待审核投稿/);
  assert.deepEqual(db.prepare('SELECT * FROM pending_sites').get(), pending);
  assert.equal(db.prepare('SELECT catelog FROM category').get().catelog, '公开');
  const request = new Request('https://nav.example/api/pending/1', {
    method: 'DELETE', headers: { Cookie: 'admin_session=admin' },
  });
  assert.equal((await reject({ env, request, params: { id: String(pending.id) } })).status, 200);
  assert.equal((await deleteCategory(env)).status, 200);
  assert.equal((await submitSite(env)).status, 400);
  db.exec("INSERT INTO category (id, catelog, is_private) VALUES (1, '私密', 1)");
  assert.equal((await submitSite(env)).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pending_sites').get().n, 0);
});

test('分类删除预检后有投稿写入，删除语句仍保留分类和投稿', async t => {
  const { db, env } = fixture();
  t.after(() => db.close());
  env.ENABLE_PUBLIC_SUBMISSION = 'true';
  db.exec("INSERT INTO category (id, catelog) VALUES (1, '公开')");
  const prepare = env.NAV_DB.prepare;
  env.NAV_DB.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes('DELETE FROM category')) {
      const run = statement.run;
      statement.run = async () => {
        assert.equal((await submitSite(env)).status, 201);
        return run();
      };
    }
    return statement;
  };
  assert.equal((await deleteCategory(env)).status, 409);
  assert.equal(db.prepare('SELECT c.catelog FROM category c JOIN pending_sites p ON c.id = p.catelog_id').get().catelog, '公开');
});

function createKv(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
    store,
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

function getDescendantIds(categories, rootId) {
  const ids = new Set([Number(rootId)]);
  let changed = true;

  while (changed) {
    changed = false;
    for (const category of categories) {
      if (!ids.has(category.id) && ids.has(Number(category.parent_id || 0))) {
        ids.add(category.id);
        changed = true;
      }
    }
  }

  return ids;
}

function createDb({ categories, sites }) {
  const calls = [];

  const runStatement = async (sql, params) => {
    calls.push({ sql, params });

    if (sql.includes('UPDATE category SET catelog = ?')) {
      const [catelog, sortOrder, parentId, isPrivate, id] = params;
      const category = categories.find(item => item.id === Number(id));
      category.catelog = catelog;
      category.sort_order = sortOrder;
      category.parent_id = Number(parentId);
      category.is_private = isPrivate;
      return { success: true };
    }

    if (sql.includes('UPDATE sites SET catelog_name = ?')) {
      const [catelogName, categoryId] = params;
      sites
        .filter(site => site.catelog_id === Number(categoryId))
        .forEach(site => {
          site.catelog_name = catelogName;
        });
      return { success: true };
    }

    if (sql.includes('WITH RECURSIVE descendants') && sql.includes('UPDATE category')) {
      const descendantIds = getDescendantIds(categories, params[0]);
      categories
        .filter(category => descendantIds.has(category.id))
        .forEach(category => {
          category.is_private = 1;
        });
      return { success: true };
    }

    if (sql.includes('WITH RECURSIVE descendants') && sql.includes('UPDATE sites')) {
      const descendantIds = getDescendantIds(categories, params[0]);
      sites
        .filter(site => descendantIds.has(site.catelog_id))
        .forEach(site => {
          site.is_private = 1;
        });
      return { success: true };
    }

    throw new Error(`Unexpected run() SQL: ${sql}`);
  };

  return {
    calls,
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              if (sql.includes('SELECT id, is_private FROM category WHERE id = ?')) {
                return categories.find(category => category.id === Number(params[0])) ?? null;
              }

              if (sql.includes('WITH RECURSIVE ancestors')) {
                // 防环检测：拒绝走回自己，也拒绝父节点祖先链自身成环。
                // 真实实现是一条递归 CTE，这里在 JS 里复现同样的语义。
                const [parentId, targetId] = params;
                const seen = new Set();
                let current = Number(parentId);
                while (current && !seen.has(current)) {
                  if (current === Number(targetId)) return { hit: 1 };
                  seen.add(current);
                  const row = categories.find(category => category.id === current);
                  current = Number(row?.parent_id || 0);
                }
                return seen.has(current) ? { hit: 1 } : null;
              }

              if (sql.includes('SELECT id FROM category WHERE catelog = ? AND parent_id = ? AND id != ?')) {
                const [catelog, parentId, id] = params;
                return categories.find(category => (
                  category.catelog === catelog
                  && Number(category.parent_id || 0) === Number(parentId)
                  && category.id !== Number(id)
                )) ?? null;
              }

              throw new Error(`Unexpected first() SQL: ${sql}`);
            },
            async run() {
              return runStatement(sql, params);
            },
          };
        },
      };
    },
    async batch(statements) {
      for (const statement of statements) {
        await statement.run();
      }
    },
  };
}

test('PUT /api/categories/:id marks private descendants and their sites private', async () => {
  const categories = [
    { id: 1, catelog: 'Root', parent_id: 0, is_private: 0, sort_order: 1 },
    { id: 2, catelog: 'Child', parent_id: 1, is_private: 0, sort_order: 2 },
    { id: 3, catelog: 'Grandchild', parent_id: 2, is_private: 0, sort_order: 3 },
    { id: 4, catelog: 'Other', parent_id: 0, is_private: 0, sort_order: 4 },
  ];
  const sites = [
    { id: 1, catelog_id: 1, catelog_name: 'Root', is_private: 0 },
    { id: 2, catelog_id: 2, catelog_name: 'Child', is_private: 0 },
    { id: 3, catelog_id: 3, catelog_name: 'Grandchild', is_private: 0 },
    { id: 4, catelog_id: 4, catelog_name: 'Other', is_private: 0 },
  ];
  const db = createDb({ categories, sites });
  const request = new Request('https://example.com/api/categories/1', {
    method: 'PUT',
    headers: {
      Cookie: 'admin_session=token',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      catelog: 'Private Root',
      sort_order: 10,
      parent_id: 0,
      is_private: true,
    }),
  });

  const response = await onRequestPut({
    request,
    env: {
      NAV_AUTH: createKv({ session_token: '1' }),
      NAV_DB: db,
    },
    params: { id: '1' },
  });
  const body = await response.json();

  assert.equal(response.status, 200, body.message);
  assert.equal(body.code, 200);
  assert.deepEqual(categories.map(category => category.is_private), [1, 1, 1, 0]);
  assert.deepEqual(sites.map(site => site.is_private), [1, 1, 1, 0]);
  assert.equal(sites[0].catelog_name, 'Private Root');
  assert.equal(db.calls.some(call => call.sql.includes('WITH RECURSIVE descendants') && call.sql.includes('UPDATE category')), true);
  assert.equal(db.calls.some(call => call.sql.includes('WITH RECURSIVE descendants') && call.sql.includes('UPDATE sites')), true);
});
