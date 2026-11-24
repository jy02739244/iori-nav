import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequest as middleware } from '../../functions/_middleware.js';
import { onRequestPost as sync } from '../../functions/api/sync/bookmarks.js';
import { onRequestPost as createConnection } from '../../functions/api/sync/connections.js';
import { PRIVACY_GUARD_TRIGGER_STATEMENTS } from '../../functions/lib/schema-migration.js';

export function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8'));
  PRIVACY_GUARD_TRIGGER_STATEMENTS.forEach(sql => db.exec(sql));
  const kv = new Map([['session_admin', '1'], ['csrf_admin', 'csrf']]);
  const env = {
    NAV_AUTH: {
      async get(key) { return kv.get(key) ?? null; },
      async put(key, value) { kv.set(key, value); },
      async delete(key) { kv.delete(key); },
    },
    NAV_DB: {
      prepare(sql) {
        let values = [];
        return {
          bind(...params) { values = params; return this; },
          async first() { return db.prepare(sql).get(...values) || null; },
          async all() { return { results: db.prepare(sql).all(...values) }; },
          async run() {
            const statement = db.prepare(sql);
            if (statement.columns().length) return { results: statement.all(...values), meta: { changes: 0 } };
            const result = statement.run(...values);
            return { meta: { changes: result.changes, last_row_id: Number(result.lastInsertRowid) } };
          },
        };
      },
      async batch(statements) {
        db.exec('BEGIN');
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.run());
          db.exec('COMMIT');
          return results;
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      },
    },
  };
  return { db, env, kv };
}

export async function pair(env) {
  const request = new Request('https://nav.example/api/sync/connections', {
    method: 'POST', headers: { Cookie: 'admin_session=admin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '测试 Chrome' }),
  });
  const response = await createConnection({ request, env });
  assert.equal(response.status, 201);
  return (await response.json()).data;
}

export function snapshot(bookmarks = [{ id: 'link', parentId: 'root', name: '示例', url: 'https://example.com/', index: 0 }],
  folders = [{ id: 'root', parentId: null, name: '我的书签', index: 0 }]) {
  return { sourceId: 'browser-1', folderId: 'root', folders, bookmarks };
}

export async function call(env, token, body) {
  const request = new Request('https://nav.example/api/sync/bookmarks', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const context = { request, env, data: {} };
  context.next = () => sync(context);
  const response = await middleware(context);
  return { status: response.status, body: await response.json() };
}

export async function preview(env, token, data) {
  const result = await call(env, token, { mode: 'preview', snapshot: data });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.data;
}

export async function apply(env, token, data, confirmed = [], current) {
  current ||= await preview(env, token, data);
  return call(env, token, { mode: 'apply', snapshot: data, revision: current.revision,
    digest: current.digest, confirmDeletions: confirmed });
}

