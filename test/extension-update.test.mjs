import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTENSION_UPDATE_URL, EXTENSION_RELEASES_URL, fetchExtensionUpdate, isNewerVersion } from '../extension/update-check.js';
import { extensionRelease } from './helpers/extension-release-fixture.mjs';

test('扩展版本按数值比较，兼容四段版本且不提示降级', () => {
  assert.equal(isNewerVersion('2.0.10', '2.0.7'), true);
  assert.equal(isNewerVersion('2.1', '2.0.99'), true);
  assert.equal(isNewerVersion('2.0.7.1', '2.0.7'), true);
  assert.equal(isNewerVersion('2', '2.0.0.0'), false);
  assert.equal(isNewerVersion('2.0.7', '2.0.7'), false);
  assert.equal(isNewerVersion('2.0.7', '2.0.10'), false);
  assert.equal(isNewerVersion('1.99', '2'), false);
});

test('无效扩展版本不能产生更新提示', () => {
  for (const value of [undefined, null, 207, '', '2.0.7-beta', '2.01.7', '2.0.7.0.1', '65536.0', '<script>']) {
    assert.throws(() => isNewerVersion(value, '2.0.7'), /版本信息无效/);
  }
});

test('从 GitHub 正式发布检查更新，使用该版本下载包且不发送授权码或 Cookie', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, EXTENSION_UPDATE_URL);
    assert.equal(url, 'https://api.github.com/repos/jy02739244/iori-nav/releases/latest');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    const data = extensionRelease();
    data.assets[0].browser_download_url = 'https://other.example/extension.zip';
    return Response.json(data);
  });
  assert.deepEqual(await fetchExtensionUpdate('2.0.7'), { version: '2.0.10', available: true,
    downloadUrl: `${EXTENSION_RELEASES_URL}/download/extension-v2.0.10/iori-nav-chrome.zip` });
});

test('尚未发布、请求受限、离线与无效响应分别处理', async t => {
  const mocked = t.mock.method(globalThis, 'fetch');
  mocked.mock.mockImplementation(async () => new Response('', { status: 404 }));
  assert.deepEqual(await fetchExtensionUpdate('2.0.7'), { version: null, available: false, downloadUrl: null });
  mocked.mock.mockImplementation(async () => new Response('', { status: 403 }));
  await assert.rejects(fetchExtensionUpdate('2.0.7'), /GitHub 检查请求受限/);
  mocked.mock.mockImplementation(async () => new Response('', { status: 503 }));
  await assert.rejects(fetchExtensionUpdate('2.0.7'), /HTTP 503/);
  mocked.mock.mockImplementation(async () => new Response('<html>旧站点</html>'));
  await assert.rejects(fetchExtensionUpdate('2.0.7'), /版本信息无效/);
  mocked.mock.mockImplementation(async () => Response.json(extensionRelease('2.0.7')));
  assert.equal((await fetchExtensionUpdate('2.0.7')).available, false);
  mocked.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(fetchExtensionUpdate('2.0.7'), /无法连接 GitHub/);
});

test('草稿、预发布、错误标签及缺失下载包不作为可用更新', async t => {
  const mocked = t.mock.method(globalThis, 'fetch');
  for (const values of [{ draft: true }, { prerelease: true }, { tag_name: 'site-v3' }, { assets: [] }, { assets: [null] }]) {
    mocked.mock.mockImplementation(async () => Response.json({ ...extensionRelease(), ...values }));
    await assert.rejects(fetchExtensionUpdate('2.0.7'), /正式扩展版本|缺少扩展下载包/);
  }
  mocked.mock.mockImplementation(async () => Response.json(extensionRelease('2.0.10-beta')));
  await assert.rejects(fetchExtensionUpdate('2.0.7'), /版本信息无效/);
});

test('请求和响应体超时均报告超时，允许重新检查', async t => {
  const mocked = t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('超时', 'TimeoutError'); });
  await assert.rejects(fetchExtensionUpdate('2.0.7'), /超时（10 秒）/);
  mocked.mock.mockImplementation(async () => ({ status: 200, ok: true,
    async json() { throw new DOMException('响应体中断', 'AbortError'); } }));
  await assert.rejects(fetchExtensionUpdate('2.0.7'), /超时（10 秒）/);
  mocked.mock.mockImplementation(async () => Response.json(extensionRelease()));
  assert.equal((await fetchExtensionUpdate('2.0.7')).available, true);
});
