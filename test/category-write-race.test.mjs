import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as createSite } from '../functions/api/config/index.js';
import { onRequestPut as updateSite } from '../functions/api/config/[id].js';
import { onRequestPost as importSites } from '../functions/api/config/import.js';
import { onRequestPost as batchSites } from '../functions/api/config/batch.js';
import { onRequestPost as createCategory } from '../functions/api/categories/create.js';
import { onRequestPut as updateCategory } from '../functions/api/categories/[id].js';
import { fixture } from './helpers/bookmark-sync-fixture.mjs';

function removeCategoryBeforeWrite(env, db, matches, categoryId) {
  const prepare = env.NAV_DB.prepare.bind(env.NAV_DB);
  let removed = false;
  env.NAV_DB.prepare = sql => {
    const statement = prepare(sql);
    if (!removed && matches(sql)) {
      const run = statement.run.bind(statement);
      statement.run = async (...args) => {
        removed = true;
        db.prepare('DELETE FROM category WHERE id = ?').run(categoryId);
        return run(...args);
      };
    }
    return statement;
  };
}

function adminRequest(path, method, body) {
  return new Request(`https://nav.example${path}`, {
    method,
    headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function setup(t) {
  const state = fixture();
  t.after(() => state.db.close());
  state.db.exec("INSERT INTO category (id, catelog) VALUES (1, '默认'), (2, '目标')");
  return state;
}

test('新建和导入子分类时父级刚被删除，返回冲突且不写入子分类', async t => {
  for (const isImport of [false, true]) await t.test(isImport ? '导入' : '创建', async t => {
    const { db, env } = await setup(t);
    removeCategoryBeforeWrite(env, db, sql => sql.includes('INSERT INTO category'), 2);
    const child = { id: 3, catelog: '子分类', parent_id: 2 };
    const response = isImport
      ? await importSites({ env, request: adminRequest('/api/config/import', 'POST', {
        category: [{ id: 2, catelog: '目标' }, child], sites: [],
      }) })
      : await createCategory({ env, request: adminRequest('/api/categories/create', 'POST', child) });
    assert.equal(response.status, 409);
    assert.deepEqual(db.prepare('SELECT catelog FROM category').all().map(row => row.catelog), ['默认']);
  });
});

test('移动分类时父级刚被删除，不会改名或传播私密标记', async t => {
  const { db, env } = await setup(t);
  db.exec(`INSERT INTO category (id, catelog, parent_id) VALUES (3, '下级', 1);
    INSERT INTO sites (name, url, catelog_id, catelog_name) VALUES ('书签', 'https://example.com', 1, '默认')`);
  const batch = env.NAV_DB.batch;
  env.NAV_DB.batch = statements => {
    db.exec('DELETE FROM category WHERE id = 2');
    return batch(statements);
  };
  const response = await updateCategory({ env, params: { id: '1' },
    request: adminRequest('/api/categories/1', 'PUT', { catelog: '改名', parent_id: 2, is_private: true }) });
  assert.equal(response.status, 409);
  assert.deepEqual(db.prepare('SELECT catelog, parent_id, is_private FROM category ORDER BY id').all().map(Object.values),
    [['默认', 0, 0], ['下级', 1, 0]]);
  assert.deepEqual(Object.values(db.prepare('SELECT catelog_name, is_private FROM sites').get()), ['默认', 0]);
});

test('创建书签时分类已被并发删除，不会写入孤立站点', async t => {
  const { db, env } = await setup(t);
  removeCategoryBeforeWrite(env, db, sql => sql.includes('INSERT INTO sites'), 1);

  const response = await createSite({ env, request: adminRequest('/api/config', 'POST', {
    name: '新书签', url: 'https://new.example', catelogId: 1,
  }) });

  assert.equal(response.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 1);
});

test('修改分类时目标分类已被并发删除，不会移动成孤立站点', async t => {
  const { db, env } = await setup(t);
  db.prepare("INSERT INTO sites (id, name, url, catelog_id) VALUES (1, '旧书签', 'https://old.example', 1)").run();
  removeCategoryBeforeWrite(env, db, sql => sql.includes('UPDATE sites'), 2);

  const response = await updateSite({ env, request: adminRequest('/api/config/1', 'PUT', {
    name: '新名称', url: 'https://old.example', catelog_id: 2,
  }), params: { id: '1' } });

  assert.equal(response.status, 409);
  const site = db.prepare('SELECT name, catelog_id FROM sites WHERE id = 1').get();
  assert.equal(site.name, '旧书签');
  assert.equal(site.catelog_id, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM category WHERE id = 2').get().n, 0);
});

test('导入时目标分类已被并发删除，不会留下孤立站点', async t => {
  const { db, env } = await setup(t);
  removeCategoryBeforeWrite(env, db, sql => sql.includes('INSERT INTO sites'), 1);

  const response = await importSites({ env, request: adminRequest('/api/config/import', 'POST', [
    { name: '导入书签', url: 'https://import.example', catelog: '默认' },
  ]) });

  assert.equal(response.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 1);
});

test('批量移动书签时目标分类已被并发删除，不会留下孤立站点', async t => {
  const { db, env } = await setup(t);
  db.prepare("INSERT INTO sites (id, name, url, catelog_id) VALUES (1, '旧书签', 'https://old.example', 1)").run();
  const batch = env.NAV_DB.batch.bind(env.NAV_DB);
  env.NAV_DB.batch = statements => {
    db.prepare('DELETE FROM category WHERE id = 2').run();
    return batch(statements);
  };

  const response = await batchSites({ env, request: adminRequest('/api/config/batch', 'POST', {
    action: 'update_category', ids: [1], payload: { categoryId: 2 },
  }) });

  assert.equal(response.status, 409);
  const site = db.prepare('SELECT name, catelog_id FROM sites WHERE id = 1').get();
  assert.equal(site.name, '旧书签');
  assert.equal(site.catelog_id, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM category WHERE id = 2').get().n, 0);
});

test('编辑和覆盖导入使用写入时的分类名称和私密状态', async t => {
  for (const isImport of [false, true]) await t.test(isImport ? '覆盖导入' : '编辑', async t => {
    const { db, env } = await setup(t);
    const url = 'https://old.example';
    db.prepare("INSERT INTO sites (name, url, catelog_id) VALUES ('旧书签', ?, 1)").run(url);
    const prepare = env.NAV_DB.prepare;
    env.NAV_DB.prepare = sql => {
      const stmt = prepare(sql);
      if (sql.includes('UPDATE sites')) {
        const run = stmt.run;
        stmt.run = async () => {
          db.exec("UPDATE category SET catelog='新的分类名', is_private=1 WHERE id=2");
          return run();
        };
      }
      return stmt;
    };
    const site = { name: '改名', url, catelog_id: 2 };
    const response = isImport
      ? await importSites({ env, request: adminRequest('/api/config/import', 'POST', {
        category: [{ id: 2, catelog: '目标' }], sites: [site], override: true,
      }) })
      : await updateSite({ env, params: { id: '1' }, request: adminRequest('/api/config/1', 'PUT', site) });
    assert.equal(response.status, isImport ? 201 : 200);
    assert.deepEqual(Object.values(db.prepare('SELECT name, catelog_id, catelog_name, is_private FROM sites').get()),
      ['改名', 2, '新的分类名', 1]);
  });
});

test('预检后父分类转为私密，创建、移动和导入均提示刷新且不写入公开子级', async t => {
  for (const operation of ['创建', '移动', '导入']) await t.test(operation, async t => {
    const { db, env } = await setup(t);
    const makePrivate = () => db.exec('UPDATE category SET is_private = 1 WHERE id = 2');
    if (operation === '移动') {
      const batch = env.NAV_DB.batch;
      env.NAV_DB.batch = statements => { makePrivate(); return batch(statements); };
    } else {
      const prepare = env.NAV_DB.prepare;
      env.NAV_DB.prepare = sql => {
        const stmt = prepare(sql);
        if (sql.includes('INSERT INTO category')) {
          const run = stmt.run;
          stmt.run = () => { makePrivate(); return run(); };
        }
        return stmt;
      };
    }
    const child = { id: 3, catelog: '子分类', parent_id: 2 };
    let response;
    if (operation === '导入') {
      response = await importSites({ env, request: adminRequest('/api/config/import', 'POST', {
        category: [{ id: 2, catelog: '目标' }, child], sites: [],
      }) });
    } else if (operation === '移动') {
      response = await updateCategory({ env, params: { id: '1' }, request: adminRequest('/api/categories/1', 'PUT', child) });
    } else {
      response = await createCategory({ env, request: adminRequest('/api/categories/create', 'POST', child) });
    }
    assert.equal(response.status, 409);
    assert.match((await response.json()).message, /刷新/);
    assert.deepEqual(db.prepare('SELECT catelog, parent_id, is_private FROM category ORDER BY id').all().map(Object.values),
      [['默认', 0, 0], ['目标', 0, 1]]);
  });
});

test('批量移入私密分类时，历史 NULL 隐私标记也会更新为私密', async t => {
  const { db, env } = await setup(t);
  db.exec(`UPDATE category SET is_private = 1 WHERE id = 2;
    INSERT INTO sites (name, url, catelog_id, is_private) VALUES ('旧书签', 'https://old.example', 1, NULL)`);
  const response = await batchSites({ env, request: adminRequest('/api/config/batch', 'POST', {
    action: 'update_category', ids: [1], payload: { categoryId: 2 },
  }) });
  assert.equal(response.status, 200);
  assert.deepEqual(Object.values(db.prepare('SELECT catelog_id, catelog_name, is_private FROM sites').get()), [2, '目标', 1]);
});
