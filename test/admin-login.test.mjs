import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimitDb } from './helpers/rate-limit-fixture.mjs';

import { onRequestGet, onRequestPost } from '../functions/admin/login.js';

if (!globalThis.crypto.subtle.timingSafeEqual) {
  globalThis.crypto.subtle.timingSafeEqual = (left, right) => {
    if (left.byteLength !== right.byteLength) return false;
    let diff = 0;
    for (let i = 0; i < left.byteLength; i += 1) {
      diff |= left[i] ^ right[i];
    }
    return diff === 0;
  };
}

function createKv(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  const putCalls = [];
  return {
    store,
    putCalls,
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value, options) {
      putCalls.push({ key, value, options });
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function createLoginRequest(body) {
  return new Request('https://example.com/admin/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'CF-Connecting-IP': '203.0.113.10',
    },
    body: new URLSearchParams(body),
  });
}

test('GET /admin/login renders Turnstile widget when site key is configured', async t => {
  const response = await onRequestGet({
    request: new Request('https://example.com/admin/login'),
    env: {
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'secret-key',
    },
  });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  assert.match(html, /class="cf-turnstile"/);
  assert.match(html, /data-sitekey="site-key"/);
});

test('POST /admin/login keeps working when Turnstile is not configured', async t => {
  const kv = createKv({
    admin_username: 'admin',
    admin_password: 'password',
  });
  const response = await onRequestPost({
    request: createLoginRequest({
      username: 'admin',
      password: 'password',
      duration: '1',
    }),
    env: { NAV_AUTH: kv, NAV_DB: createRateLimitDb(t) },
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), '/admin');
  assert.match(response.headers.get('Set-Cookie'), /admin_session=/);
});

test('POST /admin/login rejects unsupported session durations', async t => {
  const kv = createKv({
    admin_username: 'admin',
    admin_password: 'password',
  });
  const response = await onRequestPost({
    request: createLoginRequest({
      username: 'admin',
      password: 'password',
      duration: '999999',
    }),
    env: { NAV_AUTH: kv, NAV_DB: createRateLimitDb(t) },
  });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /登录有效期无效/);
  assert.equal([...kv.store.keys()].some(key => key.startsWith('session_')), false);
  assert.equal([...kv.store.keys()].some(key => key.startsWith('csrf_')), false);
});

test('POST /admin/login accepts the maximum listed session duration', async t => {
  const kv = createKv({
    admin_username: 'admin',
    admin_password: 'password',
  });
  const response = await onRequestPost({
    request: createLoginRequest({
      username: 'admin',
      password: 'password',
      duration: '90',
    }),
    env: { NAV_AUTH: kv, NAV_DB: createRateLimitDb(t) },
  });

  assert.equal(response.status, 302);
  assert.match(response.headers.get('Set-Cookie'), /Max-Age=7776000/);
  assert.equal(kv.putCalls.some(call => call.key.startsWith('session_') && call.options?.expirationTtl === 7776000), true);
  assert.equal(kv.putCalls.some(call => call.key.startsWith('csrf_') && call.options?.expirationTtl === 7776000), true);
});

test('POST /admin/login requires Turnstile token when configured', async t => {
  const kv = createKv({
    admin_username: 'admin',
    admin_password: 'password',
  });
  const response = await onRequestPost({
    request: createLoginRequest({
      username: 'admin',
      password: 'password',
      duration: '1',
    }),
    env: {
      NAV_AUTH: kv,
      NAV_DB: createRateLimitDb(t),
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'secret-key',
    },
  });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /请先完成人机验证/);
  assert.equal([...kv.store.keys()].some(key => key.startsWith('session_')), false);
});

test('POST /admin/login verifies Turnstile token before creating session', async t => {
  const originalFetch = globalThis.fetch;
  const kv = createKv({
    admin_username: 'admin',
    admin_password: 'password',
  });

  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(init.method, 'POST');
    assert.equal(init.body.get('secret'), 'secret-key');
    assert.equal(init.body.get('response'), 'turnstile-token');
    assert.equal(init.body.get('remoteip'), '203.0.113.10');
    return Response.json({ success: true });
  };

  try {
    const response = await onRequestPost({
      request: createLoginRequest({
        username: 'admin',
        password: 'password',
        duration: '1',
        'cf-turnstile-response': 'turnstile-token',
      }),
      env: {
        NAV_AUTH: kv,
        NAV_DB: createRateLimitDb(t),
        TURNSTILE_SITE_KEY: 'site-key',
        TURNSTILE_SECRET_KEY: 'secret-key',
      },
    });

    assert.equal(response.status, 302);
    assert.equal(response.headers.get('Location'), '/admin');
    assert.equal([...kv.store.keys()].some(key => key.startsWith('session_')), true);
    assert.equal([...kv.store.keys()].some(key => key.startsWith('csrf_')), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('POST /admin/login reports a config error when the stored password exceeds the comparison limit', async t => {
  // timingSafeEqual 对超长输入直接返回 false；KV 里的凭据没有写入侧校验，
  // 必须给出明确的配置错误，否则会表现为「密码完全正确却一直登不上」。
  const overlong = 'x'.repeat(4097);
  const kv = createKv({
    admin_username: 'admin',
    admin_password: overlong,
  });
  const response = await onRequestPost({
    request: createLoginRequest({
      username: 'admin',
      password: overlong,
      duration: '1',
    }),
    env: { NAV_AUTH: kv, NAV_DB: createRateLimitDb(t) },
  });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /系统配置错误/);
  assert.equal(response.headers.get('Set-Cookie'), null);
});

test('POST /admin/login preserves leading and trailing spaces in password', async t => {
  const kv = createKv({
    admin_username: 'admin',
    admin_password: ' pass ',
  });
  const response = await onRequestPost({
    request: createLoginRequest({
      username: 'admin',
      password: ' pass ',
      duration: '1',
    }),
    env: { NAV_AUTH: kv, NAV_DB: createRateLimitDb(t) },
  });

  assert.equal(response.status, 302);
  assert.match(response.headers.get('Set-Cookie'), /admin_session=/);
});

test('20 个并发错误登录只校验 5 次密码，其余返回 429', async t => {
  const kv = createKv({ admin_username: 'admin', admin_password: 'password' });
  const db = createRateLimitDb(t);
  let passwordReads = 0;
  const get = kv.get;
  kv.get = async key => {
    if (key === 'admin_password') passwordReads++;
    return get(key);
  };
  const responses = await Promise.all(Array.from({ length: 20 }, () => onRequestPost({
    request: createLoginRequest({ username: 'admin', password: 'wrong' }),
    env: { NAV_AUTH: kv, NAV_DB: db },
  })));
  assert.equal(responses.filter(response => response.status === 429).length, 15);
  assert.equal(responses.filter(response => response.status === 200).length, 5);
  assert.equal(passwordReads, 5);
  assert.equal(kv.putCalls.length, 0);
  assert.match(await responses.find(response => response.status === 429).text(), /登录尝试过于频繁/);
});

test('登录格式错误也占额度，成功登录清零后可以继续尝试', async t => {
  const kv = createKv({ admin_username: 'admin', admin_password: 'password' });
  const db = createRateLimitDb(t);
  const env = { NAV_AUTH: kv, NAV_DB: db };
  for (let i = 0; i < 4; i++) {
    const response = await onRequestPost({ request: createLoginRequest({}), env });
    assert.match(await response.text(), /请输入用户名和密码/);
  }
  const success = await onRequestPost({ request: createLoginRequest({ username: 'admin', password: 'password' }), env });
  assert.equal(success.status, 302);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 0);
  assert.equal((await onRequestPost({ request: createLoginRequest({}), env })).status, 200);
  assert.equal(db.sqlite.prepare('SELECT attempts FROM rate_limits').get().attempts, 1);
});

test('较早的成功登录保留并发失败尝试的计数', async t => {
  const kv = createKv({ admin_username: 'admin', admin_password: 'password' });
  const db = createRateLimitDb(t);
  const env = { NAV_AUTH: kv, NAV_DB: db };
  let release;
  let notify;
  const blocked = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { notify = resolve; });
  const get = kv.get;
  let first = true;
  kv.get = async key => {
    if (key === 'admin_password' && first) {
      first = false;
      notify();
      await blocked;
    }
    return get(key);
  };
  const login = onRequestPost({ request: createLoginRequest({ username: 'admin', password: 'password' }), env });
  await started;
  try {
    const wrong = await onRequestPost({ request: createLoginRequest({ username: 'admin', password: 'wrong' }), env });
    assert.equal(wrong.status, 200);
  } finally {
    release();
  }
  assert.equal((await login).status, 302);
  assert.equal(db.sqlite.prepare('SELECT attempts FROM rate_limits').get().attempts, 2);
});

test('限流或清零失败返回 503，不签发 session 和 CSRF', async t => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(Math, 'random', () => 1);
  for (const failReset of [false, true]) {
    const kv = createKv({ admin_username: 'admin', admin_password: 'password' });
    const db = createRateLimitDb(t);
    const prepare = db.prepare.bind(db);
    db.prepare = sql => {
      if (!failReset || sql.startsWith('DELETE')) throw new Error('D1 unavailable');
      return prepare(sql);
    };
    const response = await onRequestPost({
      request: createLoginRequest({ username: 'admin', password: 'password' }),
      env: { NAV_AUTH: kv, NAV_DB: db },
    });
    assert.equal(response.status, 503);
    assert.match(await response.text(), /限流服务暂时不可用/);
    assert.equal(kv.putCalls.length, 0);
    assert.equal(response.headers.get('Set-Cookie'), null);
  }
});
