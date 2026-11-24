import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';

test('排序开始前及自身移动期间的手动拖动均停止同步，保留原基线供冲突对账', async t => {
  for (const timing of ['排序前', '移动后']) {
    await t.test(timing, async () => {
      const f = await twoWayFixture();
      const a = await f.bookmark('A', 'https://concurrent-order.example/a');
      const b = await f.bookmark('B', 'https://concurrent-order.example/b');
      const c = await f.bookmark('C', 'https://concurrent-order.example/c');
      await f.sync();
      const baseline = structuredClone(f.storage.twoWayState);
      for (const [name, index] of [['B', 0], ['C', 1], ['A', 2]]) {
        f.db.prepare('UPDATE sites SET sort_order=? WHERE name=?').run(index, name);
      }
      const getChildren = chrome.bookmarks.getChildren;
      const move = chrome.bookmarks.move;
      let hasChanged = false;
      if (timing === '排序前') {
        chrome.bookmarks.getChildren = async id => {
          if (!hasChanged) {
            hasChanged = true;
            await move(c.id, { parentId: 'root', index: 0 });
          }
          return getChildren(id);
        };
      } else {
        chrome.bookmarks.move = async (...args) => {
          const result = await move(...args);
          if (!hasChanged) {
            hasChanged = true;
            await move(c.id, { parentId: 'root', index: 0 });
          }
          return result;
        };
      }
      await assert.rejects(f.sync(), /Chrome 书签已变化/);
      assert.equal(hasChanged, true);
      assert.deepEqual(f.nodes.get('root').children, timing === '排序前' ? [c.id, a.id, b.id] : [c.id, b.id, a.id]);
      assert.deepEqual(f.storage.twoWayState, baseline);
      assert.ok((await f.preview()).conflicts.some(item => item.chromeId === c.id && item.field === 'index'));
      f.db.close();
    });
  }
});

test('先移入再移出的组合按最终顺序整理，未修改的兄弟项也正确归位', async () => {
  const f = await twoWayFixture();
  const a = await f.folder('A');
  const folder = await f.folder('F');
  const z = await f.bookmark('Z', 'https://order-z.example/');
  const x = await f.bookmark('X', 'https://order-x.example/', a.id);
  const y = await f.bookmark('Y', 'https://order-y.example/', a.id);
  await f.sync();
  const aId = f.db.prepare("SELECT id FROM category WHERE catelog='A'").get().id;
  const fId = f.db.prepare("SELECT id FROM category WHERE catelog='F'").get().id;
  f.db.prepare('UPDATE category SET parent_id=?,sort_order=2 WHERE id=?').run(aId, fId);
  f.db.prepare("UPDATE sites SET catelog_id=?,sort_order=0 WHERE name='X'").run(fId);
  f.db.prepare("UPDATE sites SET catelog_id=?,sort_order=0 WHERE name='Z'").run(aId);
  await f.sync();
  assert.deepEqual(f.nodes.get('root').children, [a.id]);
  assert.deepEqual(f.nodes.get(a.id).children, [z.id, y.id, folder.id]);
  assert.deepEqual(f.nodes.get(folder.id).children, [x.id]);
  assert.equal(f.db.prepare("SELECT sort_order FROM sites WHERE name='Y'").get().sort_order, 1);
  assert.equal((await f.preview()).details.length, 0);
  await f.sync();
  assert.deepEqual(f.nodes.get(a.id).children, [z.id, y.id, folder.id]);
  f.db.close();
});

test('最终排序支持新建临时 ID、确认删除和冲突保护项', async () => {
  const f = await twoWayFixture();
  const a = await f.bookmark('A', 'https://protected-a.example/');
  const p = await f.bookmark('P', 'https://protected-p.example/');
  const b = await f.bookmark('B', 'https://protected-b.example/');
  const c = await f.bookmark('C', 'https://protected-c.example/');
  const deleted = await f.bookmark('删除', 'https://protected-delete.example/');
  await f.sync();
  await chrome.bookmarks.update(p.id, { title: 'Chrome 冲突' });
  f.db.prepare("UPDATE sites SET name='项目冲突' WHERE name='P'").run();
  for (const [name, index] of [['C', 0], ['项目冲突', 1], ['B', 2], ['A', 3]]) {
    f.db.prepare('UPDATE sites SET sort_order=? WHERE name=?').run(index, name);
  }
  f.db.prepare("DELETE FROM sites WHERE name='删除'").run();
  const root = f.db.prepare('SELECT id FROM category').get().id;
  const folderId = f.db.prepare("INSERT INTO category (catelog,parent_id,sort_order,is_private) VALUES ('新增',?,4,1) RETURNING id").get(root).id;
  f.db.prepare("INSERT INTO sites (name,url,catelog_id,sort_order,is_private) VALUES ('新内容','https://new-order.example/',?,0,1)").run(folderId);
  const start = f.operations.length;
  await f.sync({ confirmedIds: [`chrome:${deleted.id}`] });
  const newFolder = [...f.nodes.values()].find(item => item.title === '新增');
  assert.deepEqual(f.nodes.get('root').children, [c.id, p.id, b.id, a.id, newFolder.id]);
  assert.equal(f.nodes.get(newFolder.id).children.length, 1);
  assert.equal(f.nodes.has(deleted.id), false);
  assert.equal(f.operations.slice(start).some(item => item.id === p.id), false, '未解决冲突项不得被修改或移动');
  assert.equal((await f.preview()).conflicts.length, 1);
  await f.sync();
  assert.equal((await f.preview()).conflicts.length, 1);
  f.db.close();
});

test('确定种子的复杂树变换保持项目目标顺序，反复同步均收敛', async () => {
  const f = await twoWayFixture();
  let seed = 42117;
  const random = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  function shuffle(items) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
      const j = random(i + 1);
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }
  const folders = [];
  for (let i = 0; i < 6; i++) folders.push(await f.folder(`随机分类${i}`));
  const bookmarks = [];
  for (let i = 0; i < 8; i++) bookmarks.push(await f.bookmark(`随机书签${i}`, `https://random-order.example/${i}`));
  await f.sync();
  const rootId = f.db.prepare("SELECT id FROM category WHERE catelog='我的书签'").get().id;
  const projectId = item => f.storage.twoWayState.links[item.url === undefined ? 'folders' : 'bookmarks'][item.id];
  for (let round = 0; round < 60; round++) {
    const expected = new Map(['root', ...folders.map(item => item.id)].map(id => [id, []]));
    // 先铺平，再按目标父级顺序构造树；测试数据本身始终没有循环。
    f.db.prepare('UPDATE category SET parent_id=? WHERE id!=?').run(rootId, rootId);
    const available = ['root'];
    for (const folder of shuffle(folders)) {
      const parent = available[random(available.length)];
      expected.get(parent).push(folder);
      available.push(folder.id);
      f.db.prepare('UPDATE category SET parent_id=? WHERE id=?').run(parent === 'root' ? rootId : projectId(folders.find(item => item.id === parent)), projectId(folder));
    }
    for (const bookmark of bookmarks) {
      const parent = available[random(available.length)];
      expected.get(parent).push(bookmark);
      f.db.prepare('UPDATE sites SET catelog_id=? WHERE id=?').run(parent === 'root' ? rootId : projectId(folders.find(item => item.id === parent)), projectId(bookmark));
    }
    for (const [parent, items] of expected) {
      const ordered = shuffle(items);
      expected.set(parent, ordered.map(item => item.id));
      ordered.forEach((item, index) => f.db.prepare(`UPDATE ${item.url === undefined ? 'category' : 'sites'} SET sort_order=? WHERE id=?`).run(index, projectId(item)));
    }
    await f.sync();
    for (const [id, children] of expected) assert.deepEqual(f.nodes.get(id).children, children, `第 ${round + 1} 轮父级 ${id}`);
    assert.equal((await f.preview()).details.length, 0, `第 ${round + 1} 轮应收敛`);
  }
  f.db.close();
});
