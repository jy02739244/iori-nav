import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test.use({ trace: 'off' });

test('Chrome 扩展可保存并重新读取超过 10MB 的双边同步基线', async () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'iori-sync-storage-e2e-'));
  let context;
  try {
    const extensionPath = path.resolve('extension');
    context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const options = await context.newPage();
    await options.goto(`chrome-extension://${new URL(worker.url()).hostname}/options.html`);
    const result = await options.evaluate(async () => {
      const { buildSyncBaseline } = await import('./sync-merge.js');
      const snapshot = { sourceId: 'storage-test', folderId: 'root',
        folders: [{ id: 'root', name: '根目录', parentId: null, index: 0 }],
        bookmarks: Array.from({ length: 2500 }, (_, index) => ({
          id: String(index + 1), name: '长'.repeat(200), parentId: 'root', index,
          url: `https://storage-test.example/${index}/${'x'.repeat(1800)}`,
        })),
      };
      const project = { folders: [{ ...snapshot.folders[0], id: '1' }],
        bookmarks: snapshot.bookmarks.map(item => ({ ...item, parentId: '1' })) };
      const baseline = buildSyncBaseline(snapshot, project, { folders: { root: '1' }, bookmarks: {} });
      await chrome.storage.local.set({ twoWayState: baseline });
      const saved = (await chrome.storage.local.get('twoWayState')).twoWayState;
      return { snapshotBytes: new TextEncoder().encode(JSON.stringify(snapshot)).length,
        baselineBytes: new TextEncoder().encode(JSON.stringify(baseline)).length,
        baseline, saved };
    });
    expect(result.snapshotBytes).toBeLessThan(10 * 1024 * 1024);
    expect(result.baselineBytes).toBeGreaterThan(10 * 1024 * 1024);
    expect(result.saved).toEqual(result.baseline);
  } finally {
    await context?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
