import test from 'node:test';
import assert from 'node:assert/strict';
import { consumeRateLimit, clearRateLimitIfUnchanged, getClientIp } from '../functions/lib/rate-limit.js';
import { createRateLimitDb } from './helpers/rate-limit-fixture.mjs';

test.beforeEach(t => t.mock.method(Math, 'random', () => 1));

test('并发占用只允许前 5 次，超额不写计数或延长过期时间', async t => {
  const db = createRateLimitDb(t);
  const env = { NAV_DB: db };
  const grants = await Promise.all(Array.from({ length: 20 }, () => consumeRateLimit(env, 'login_ip', 5, 600)));
  assert.equal(grants.filter(grant => grant.allowed).length, 5);
  assert.equal(grants.filter(grant => !grant.allowed).length, 15);
  assert.deepEqual(grants.filter(grant => grant.allowed).map(grant => grant.remaining).sort(), [0, 1, 2, 3, 4]);
  const before = db.sqlite.prepare('SELECT * FROM rate_limits').get();
  db.setTime(1599);
  assert.equal((await consumeRateLimit(env, 'login_ip', 5, 600)).allowed, false);
  assert.deepEqual(db.sqlite.prepare('SELECT * FROM rate_limits').get(), before);
});

test('过期边界重开窗口，获准请求刷新等待时间，各 IP 和操作互不影响', async t => {
  const db = createRateLimitDb(t);
  const env = { NAV_DB: db };
  const first = await consumeRateLimit(env, 'login_a', 2, 60);
  db.setTime(1050);
  const second = await consumeRateLimit(env, 'login_a', 2, 60);
  assert.equal(second.windowId, first.windowId);
  assert.equal(db.sqlite.prepare('SELECT expires_at FROM rate_limits').get().expires_at, 1110);
  db.setTime(1109);
  assert.equal((await consumeRateLimit(env, 'login_a', 2, 60)).allowed, false);
  assert.equal((await consumeRateLimit(env, 'login_b', 2, 60)).remaining, 1);
  assert.equal((await consumeRateLimit(env, 'submit_a', 2, 60)).remaining, 1);
  db.setTime(1110);
  const next = await consumeRateLimit(env, 'login_a', 2, 60);
  assert.equal(next.attempts, 1);
  assert.notEqual(next.windowId, first.windowId);
});

test('成功清零保留同窗口的后续尝试和过期后新窗口，避免 ABA 误清', async t => {
  const db = createRateLimitDb(t);
  const env = { NAV_DB: db };
  const first = await consumeRateLimit(env, 'login_a', 5, 600);
  const second = await consumeRateLimit(env, 'login_a', 5, 600);
  assert.equal(await clearRateLimitIfUnchanged(env, first), true);
  assert.equal(db.sqlite.prepare('SELECT attempts FROM rate_limits').get().attempts, 2);
  assert.equal(await clearRateLimitIfUnchanged(env, second), true);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 0);
  const next = await consumeRateLimit(env, 'login_a', 5, 600);
  await clearRateLimitIfUnchanged(env, first);
  assert.equal(db.sqlite.prepare('SELECT window_id FROM rate_limits').get().window_id, next.windowId);
  db.setTime(1600);
  const expired = await consumeRateLimit(env, 'login_a', 5, 600);
  await clearRateLimitIfUnchanged(env, next);
  assert.equal(db.sqlite.prepare('SELECT window_id FROM rate_limits').get().window_id, expired.windowId);
});

test('限流查询和成功清零故障均报告不可用，不放行', async t => {
  t.mock.method(console, 'error', () => {});
  const env = { NAV_DB: { prepare() { throw new Error('D1 unavailable'); } } };
  assert.deepEqual(await consumeRateLimit(env, 'login_a', 5, 600), { allowed: false, remaining: 0, unavailable: true });
  assert.equal(await clearRateLimitIfUnchanged(env, { key: 'login_a', windowId: 'old', attempts: 1 }), false);
  assert.equal((await consumeRateLimit({}, 'login_a', 5, 600)).unavailable, true);
});

test('清理最多删除 200 条过期记录，保留未过期记录且使用过期索引', async t => {
  t.mock.method(Math, 'random', () => 0);
  const db = createRateLimitDb(t);
  const insert = db.sqlite.prepare('INSERT INTO rate_limits VALUES (?, 5, ?, ?)');
  for (let i = 0; i < 250; i++) insert.run(`expired_${i}`, 1000, 'expired');
  insert.run('active', 2000, 'active');
  const grant = await consumeRateLimit({ NAV_DB: db }, 'login_a', 5, 600);
  assert.equal(grant.allowed, true);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits WHERE expires_at <= 1000').get().n, 50);
  assert.ok(db.sqlite.prepare("SELECT * FROM rate_limits WHERE key = 'active'").get());
  const plan = db.sqlite.prepare('EXPLAIN QUERY PLAN SELECT key FROM rate_limits WHERE expires_at <= unixepoch() ORDER BY expires_at LIMIT 200').all();
  assert.match(plan.map(row => row.detail).join(' '), /idx_rate_limits_expires_at/);
});

test('清理失败不改变已经取得的额度结果', async t => {
  t.mock.method(Math, 'random', () => 0);
  t.mock.method(console, 'warn', () => {});
  const db = createRateLimitDb(t);
  const prepare = db.prepare.bind(db);
  db.prepare = sql => {
    if (sql.startsWith('DELETE')) throw new Error('cleanup failed');
    return prepare(sql);
  };
  assert.equal((await consumeRateLimit({ NAV_DB: db }, 'login_a', 1, 60)).allowed, true);
  assert.equal((await consumeRateLimit({ NAV_DB: db }, 'login_a', 1, 60)).allowed, false);
});

test('IP 仅信任 Cloudflare 头，缺失时不能通过伪造转发头更换额度', () => {
  assert.equal(getClientIp(new Request('https://example.com', {
    headers: { 'CF-Connecting-IP': '203.0.113.1', 'X-Forwarded-For': '203.0.113.2' },
  })), '203.0.113.1');
  for (const ip of ['203.0.113.2', '203.0.113.3']) {
    assert.equal(getClientIp(new Request('https://example.com', { headers: { 'X-Forwarded-For': ip } })), 'unknown');
  }
});
