import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestDelete as revokeConnection } from '../functions/api/sync/connections.js';
import { applyTwoWay } from '../extension/sync-engine.js';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';
import { fixture, pair, snapshot, apply, call } from './helpers/bookmark-sync-fixture.mjs';

function revoke(env, id) {
  const request = new Request(`https://nav.example/api/sync/connections?id=${id}`, {
    method: 'DELETE', headers: { Cookie: 'admin_session=admin' },
  });
  return revokeConnection({ request, env });
}

test('撤销旧连接后重连，空分类仍能确认删除，其他项目内容保留', async () => {
  const f = await twoWayFixture();
  const folder = await f.folder('空子分类');
  await f.bookmark();
  await f.sync();
  const id = f.db.prepare('SELECT id FROM bookmark_sync_clients').get().id;
  const sites = f.db.prepare('SELECT id, name, url, catelog_id, is_private FROM sites').all();
  assert.equal((await revoke(f.env, id)).status, 200);
  assert.deepEqual(f.db.prepare('SELECT id, name, url, catelog_id, is_private FROM sites').all(), sites);

  const { token } = await pair(f.env);
  await chrome.storage.local.remove('twoWayState');
  const config = { ...f.config, token };
  const request = async (_, body) => {
    const result = await call(f.env, token, body);
    assert.equal(result.status, 200, result.body.message);
    return result.body.data;
  };
  await applyTwoWay(config, f.read, request, async () => true);
  await chrome.bookmarks.remove(folder.id);
  const result = await applyTwoWay(config, f.read, request, async () => true, {
    confirmedIds: [`project:${folder.id}`],
  });
  assert.equal(f.db.prepare("SELECT id FROM category WHERE catelog='空子分类'").get(), undefined);
  assert.equal(result.preview.pendingDeletions.length, 0);
  assert.deepEqual(f.db.prepare('SELECT id, name, url, catelog_id, is_private FROM sites').all(), sites);
  f.db.close();
});

test('撤销只清理本连接的同步元数据，其他连接和共享内容保留', async () => {
  const { db, env } = fixture();
  const old = await pair(env);
  const other = await pair(env);
  await apply(env, old.token, snapshot());
  await apply(env, other.token, snapshot([]));
  const remaining = db.prepare('SELECT * FROM bookmark_sync_folders WHERE sync_key=?').get(`${other.id}:root`);
  assert.equal((await revoke(env, old.id)).status, 200);
  assert.deepEqual(db.prepare('SELECT * FROM bookmark_sync_folders').all(), [remaining]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_sites').get().n, 0);
  assert.equal(db.prepare('SELECT sync_key FROM category').get().sync_key, null);
  assert.deepEqual({ ...db.prepare('SELECT sync_key, sync_data FROM sites').get() }, { sync_key: null, sync_data: null });
  assert.equal((await call(env, other.token, { mode: 'preview', snapshot: snapshot([]) })).status, 200);
  assert.equal((await call(env, old.token, { mode: 'preview', snapshot: snapshot() })).status, 401);
  db.close();
});

test('清理关联失败时撤销事务回滚，授权和内容均保留', async () => {
  const { db, env } = fixture();
  const { id, token } = await pair(env);
  await apply(env, token, snapshot());
  db.exec("CREATE TRIGGER fail_revoke BEFORE DELETE ON bookmark_sync_sites BEGIN SELECT RAISE(ABORT, 'revoke_failed'); END");
  await assert.rejects(revoke(env, id), /revoke_failed/);
  assert.equal((await call(env, token, { mode: 'preview', snapshot: snapshot() })).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_folders').get().n, 1);
  assert.equal(db.prepare('SELECT sync_key FROM sites').get().sync_key, `${id}:link`);
  db.close();
});
