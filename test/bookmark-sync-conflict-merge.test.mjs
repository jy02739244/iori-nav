import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';

test('来源或目标子分类有冲突时延后父级合并，解决后恢复合并并保留内容', async t => {
  for (const side of ['source', 'target']) {
    for (const choice of ['chrome', 'project']) {
      await t.test(`${side} / ${choice}`, async () => {
        const f = await twoWayFixture();
        const a = await f.folder('A');
        const b = await f.folder('B');
        const c = await f.folder(side === 'source' ? '原子级' : '项目子级', a.id);
        const d = await f.folder(side === 'target' ? '原子级' : '项目子级', b.id);
        const conflictFolder = side === 'source' ? c : d;
        await f.bookmark('C内容', 'https://merge-conflict.example/c', c.id);
        await f.bookmark('D内容', 'https://merge-conflict.example/d', d.id);
        const unrelated = await f.bookmark('无关书签', 'https://merge-conflict.example/other');
        await f.sync();
        const links = structuredClone(f.storage.twoWayState.links.folders);
        await chrome.bookmarks.update(a.id, { title: 'B' });
        await chrome.bookmarks.update(conflictFolder.id, { title: 'Chrome子级' });
        f.db.prepare('UPDATE category SET catelog=? WHERE id=?').run('项目子级', links[conflictFolder.id]);
        await chrome.bookmarks.update(unrelated.id, { title: '无关修改继续同步' });
        for (let retry = 0; retry < 2; retry++) {
          const result = await f.sync();
          assert.ok(result.preview.conflicts.some(item => item.chromeId === conflictFolder.id && item.field === 'name'));
          assert.ok(result.preview.skipped.some(item => item.id === a.id && /合并已延后/.test(item.reason)));
          assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 5);
          assert.equal(f.db.prepare('SELECT catelog FROM category WHERE id=?').get(links[conflictFolder.id]).catelog, '项目子级');
          assert.equal(f.db.prepare('SELECT parent_id FROM category WHERE id=?').get(links[c.id]).parent_id, Number(links[a.id]));
          assert.deepEqual(f.storage.twoWayState.links.folders, links);
          assert.equal(f.storage.twoWayState.chrome.folders.find(item => item.id === a.id).name, 'A');
        }
        assert.equal(f.db.prepare("SELECT name FROM sites WHERE url='https://merge-conflict.example/other'").get().name,
          '无关修改继续同步');
        const conflict = (await f.preview()).conflicts.find(item => item.chromeId === conflictFolder.id && item.field === 'name');
        await f.sync({ resolutions: { [conflict.id]: choice } });
        await f.sync();
        const result = await f.preview();
        assert.equal(result.conflicts.length, 0);
        assert.equal(result.details.length, 0);
        assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM category WHERE catelog='B'").get().n, 1);
        assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n, choice === 'project' ? 3 : 4);
        assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 3);
        assert.ok(f.db.prepare('SELECT id FROM category WHERE id=?').get(links[b.id]));
        if (choice === 'project') {
          assert.equal(f.storage.twoWayState.links.folders[c.id], f.storage.twoWayState.links.folders[d.id]);
        } else {
          assert.equal(f.db.prepare('SELECT catelog FROM category WHERE id=?').get(links[conflictFolder.id]).catelog, 'Chrome子级');
        }
        f.db.close();
      });
    }
  }
});

test('书签字段冲突同样保护所属分类合并，其他分类继续合并', async t => {
  for (const side of ['source', 'target']) {
    await t.test(side, async () => {
      const f = await twoWayFixture();
      const a = await f.folder('A');
      const b = await f.folder('B');
      const other = await f.folder('其他A');
      await f.folder('其他B');
      const bookmark = await f.bookmark('原名称', 'https://bookmark-conflict-merge.example/', side === 'source' ? a.id : b.id);
      await f.sync();
      const links = structuredClone(f.storage.twoWayState.links);
      await chrome.bookmarks.update(a.id, { title: 'B' });
      await chrome.bookmarks.update(other.id, { title: '其他B' });
      await chrome.bookmarks.update(bookmark.id, { title: 'Chrome名称' });
      f.db.prepare('UPDATE sites SET name=?').run('项目名称');
      await f.sync();
      assert.equal(f.db.prepare('SELECT name FROM sites').get().name, '项目名称');
      assert.ok(f.db.prepare('SELECT id FROM category WHERE id=?').get(links.folders[a.id]));
      assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM category WHERE catelog='其他B'").get().n, 1);
      const conflict = (await f.preview()).conflicts.find(item => item.chromeId === bookmark.id && item.field === 'name');
      assert.ok(conflict);
      await f.sync({ resolutions: { [conflict.id]: 'chrome' } });
      await f.sync();
      assert.equal(f.db.prepare('SELECT name FROM sites').get().name, 'Chrome名称');
      assert.equal(f.db.prepare('SELECT id FROM category WHERE id=?').get(links.folders[a.id]), undefined);
      assert.equal((await f.preview()).conflicts.length, 0);
      f.db.close();
    });
  }
});
