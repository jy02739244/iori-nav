import test from 'node:test';
import assert from 'node:assert/strict';
import { twoWayFixture } from './helpers/sync-chrome-fixture.mjs';

test('写入前的并发修改使删除整批回滚，自动和确认模式均保护项目内容', async t => {
  const changes = {
    '书签移出范围': (f, site, parent, outside) => f.db.prepare('UPDATE sites SET catelog_id=? WHERE id=?').run(outside, site.id),
    '祖先移出范围': (f, site, parent, outside) => f.db.prepare('UPDATE category SET parent_id=? WHERE id=?').run(outside, parent.id),
    '书签被改名': (f, site) => f.db.prepare("UPDATE sites SET name='管理员的新名称' WHERE id=?").run(site.id),
    '书签被改网址': (f, site) => f.db.prepare("UPDATE sites SET url='https://admin-edit.example/' WHERE id=?").run(site.id),
    '祖先分类被删除': (f, site, parent) => f.db.prepare('DELETE FROM category WHERE id=?').run(parent.id),
  };
  for (const automatic of [false, true]) {
    for (const [name, change] of Object.entries(changes)) {
      await t.test(`${automatic ? '自动' : '确认'}删除：${name}`, async () => {
        const f = await twoWayFixture();
        const parent = await f.folder('祖先');
        const child = await f.folder('子级', parent.id);
        const bookmark = await f.bookmark('保留并发编辑', 'https://guard.example/', child.id);
        await f.sync();
        const site = f.db.prepare('SELECT * FROM sites').get();
        const projectParent = f.db.prepare("SELECT id FROM category WHERE catelog='祖先'").get();
        const outside = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('范围外',1) RETURNING id").get().id;
        await chrome.bookmarks.remove(bookmark.id);
        const preview = await f.preview();
        await f.bookmark('也应回滚的新增', 'https://rollback-add.example/');
        f.config.autoDelete = automatic;
        const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
        const batch = f.env.NAV_DB.batch;
        let hasChanged = false;
        f.env.NAV_DB.batch = async statements => {
          if (!hasChanged) { hasChanged = true; change(f, site, projectParent, outside); }
          return batch(statements);
        };
        await assert.rejects(f.sync({ confirmedIds: automatic ? [] : preview.pendingDeletions.map(item => item.id) }),
          /项目书签、分类或同步关联已变化，请重新预览/);
        assert.ok(f.db.prepare('SELECT id FROM sites WHERE id=?').get(site.id), '并发修改的书签应保留');
        assert.equal(f.db.prepare("SELECT id FROM sites WHERE url='https://rollback-add.example'").get(), undefined);
        assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1, '整批新增也应回滚');
        assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
        assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_delete_guards').get().n, 0);
        assert.equal(f.db.prepare('SELECT lock_token FROM bookmark_sync_clients').get().lock_token, null);
        if (name.endsWith('移出范围')) {
          f.env.NAV_DB.batch = batch;
          await f.sync();
          assert.ok(f.db.prepare('SELECT id FROM sites WHERE id=?').get(site.id), '重新预览后也不应删除范围外内容');
        }
        f.db.close();
      });
    }
  }
});

test('空分类在删除写入前移出范围时保留，校验成功后不留下临时记录', async () => {
  const f = await twoWayFixture();
  const child = await f.folder('空分类');
  await f.sync();
  const category = f.db.prepare("SELECT * FROM category WHERE catelog='空分类'").get();
  const outside = f.db.prepare("INSERT INTO category (catelog,is_private) VALUES ('范围外',1) RETURNING id").get().id;
  await chrome.bookmarks.remove(child.id);
  const preview = await f.preview();
  const batch = f.env.NAV_DB.batch;
  f.env.NAV_DB.batch = async statements => {
    f.db.prepare('UPDATE category SET parent_id=? WHERE id=?').run(outside, category.id);
    return batch(statements);
  };
  await assert.rejects(f.sync({ confirmedIds: preview.pendingDeletions.map(item => item.id) }), /分类或同步关联已变化/);
  assert.equal(f.db.prepare('SELECT parent_id FROM category WHERE id=?').get(category.id).parent_id, outside);
  f.env.NAV_DB.batch = batch;
  f.db.prepare('UPDATE category SET parent_id=? WHERE id=?').run(category.parent_id, category.id);
  await f.sync({ confirmedIds: (await f.preview()).pendingDeletions.map(item => item.id) });
  assert.equal(f.db.prepare('SELECT id FROM category WHERE id=?').get(category.id), undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_delete_guards').get().n, 0);
  f.db.close();
});

test('普通更新、分类合并和关联的并发修改均使整批回滚', async t => {
  const cases = {
    '书签更新': f => f.db.prepare("UPDATE sites SET name='管理员并发修改'").run(),
    '分类更新': f => f.db.prepare("UPDATE category SET catelog='管理员分类' WHERE catelog='A'").run(),
    '合并分类新增内容': f => f.db.prepare("INSERT INTO sites (name,url,catelog_id,is_private) SELECT '并发新增','https://concurrent.example/',id,1 FROM category WHERE catelog='A'").run(),
    '分类关联': f => f.db.prepare("UPDATE bookmark_sync_folders SET sync_data='{}' WHERE sync_key LIKE '%:root'").run(),
    '书签关联': f => f.db.prepare("UPDATE bookmark_sync_sites SET sync_data='{}'").run(),
    '待审核内容移动': f => f.db.prepare("UPDATE pending_sites SET catelog_id=(SELECT id FROM category WHERE catelog='B')").run(),
  };
  for (const [name, change] of Object.entries(cases)) {
    await t.test(name, async () => {
      const f = await twoWayFixture();
      const a = await f.folder('A');
      await f.folder('B');
      const bookmark = await f.bookmark('原名称', 'https://write-guard.example/', a.id);
      await f.sync();
      f.db.prepare("INSERT INTO pending_sites (name,url,catelog_id) SELECT '待审核','https://pending-guard.example/',id FROM category WHERE catelog='A'").run();
      await chrome.bookmarks.update(bookmark.id, { title: 'Chrome 修改' });
      await chrome.bookmarks.update(a.id, { title: name === '分类更新' ? 'Chrome 分类' : 'B' });
      const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
      const batch = f.env.NAV_DB.batch;
      f.env.NAV_DB.batch = async statements => { change(f); return batch(statements); };
      await assert.rejects(f.sync(), /已变化，请重新预览/);
      assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
      assert.ok(f.db.prepare("SELECT id FROM category WHERE catelog=?").get(name === '分类更新' ? '管理员分类' : 'A'));
      assert.equal(f.db.prepare("SELECT name FROM sites WHERE url='https://write-guard.example'").get().name,
        name === '书签更新' ? '管理员并发修改' : '原名称');
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_delete_guards').get().n, 0);
      assert.equal(f.db.prepare('SELECT lock_token FROM bookmark_sync_clients').get().lock_token, null);
      f.db.close();
    });
  }
});

test('有剩余操作的中间批次同样校验项目状态并回滚全部写入', async t => {
  for (const kind of ['folder', 'bookmark']) {
    await t.test(kind, async () => {
      const f = await twoWayFixture();
      const existing = await f.bookmark();
      await f.sync();
      const revision = f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision;
      for (let i = 0; i < (kind === 'folder' ? 12 : 205); i++) {
        if (kind === 'folder') await f.folder(`分批分类${i}`);
        else await f.bookmark(`分批书签${i}`, `https://guard-batch.example/${i}`);
      }
      await chrome.bookmarks.update(existing.id, { title: 'Chrome 修改' });
      const batch = f.env.NAV_DB.batch;
      f.env.NAV_DB.batch = async statements => {
        f.db.prepare("UPDATE sites SET name='管理员并发修改'").run();
        return batch(statements);
      };
      await assert.rejects(f.sync(), /已变化，请重新预览/);
      assert.equal(f.db.prepare('SELECT name FROM sites').get().name, '管理员并发修改');
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 1);
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM category').get().n, 1);
      assert.equal(f.db.prepare('SELECT revision FROM bookmark_sync_clients').get().revision, revision);
      f.db.close();
    });
  }
});

test('提交后的项目排序变化留待下一轮同步，基线只记录事务实际完成的顺序', async () => {
  const f = await twoWayFixture();
  const a = await f.bookmark('A', 'https://baseline-a.example/');
  const b = await f.bookmark('B', 'https://baseline-b.example/');
  await f.sync();
  await chrome.bookmarks.update(a.id, { title: '这轮 Chrome 改名' });
  const batch = f.env.NAV_DB.batch;
  let hasChanged = false;
  f.env.NAV_DB.batch = async statements => {
    const result = await batch(statements);
    if (!hasChanged) {
      hasChanged = true;
      f.db.prepare("UPDATE sites SET sort_order=10 WHERE name='这轮 Chrome 改名'").run();
    }
    return result;
  };
  const result = await f.sync();
  assert.ok(result.preview.details.some(item => item.direction === 'chrome'));
  assert.deepEqual(f.nodes.get('root').children, [a.id, b.id]);
  assert.equal(f.storage.twoWayState.project.bookmarks.find(item => item.name === '这轮 Chrome 改名').index, 0);
  await f.sync();
  assert.deepEqual(f.nodes.get('root').children, [b.id, a.id]);
  assert.equal((await f.preview()).details.length, 0);
  f.db.close();
});

test('大量长网址删除校验按 D1 绑定值上限分块，所有删除仍在同一事务内完成', async () => {
  const f = await twoWayFixture();
  const bookmarks = [];
  for (let i = 0; i < 450; i++) {
    bookmarks.push(await f.bookmark('长'.repeat(200), `https://long-guard.example/${i}/${'x'.repeat(1800)}`));
  }
  await f.sync();
  for (const bookmark of bookmarks) await chrome.bookmarks.remove(bookmark.id);
  f.config.autoDelete = true;
  const prepare = f.env.NAV_DB.prepare;
  let chunks = 0;
  f.env.NAV_DB.prepare = sql => {
    const statement = prepare(sql);
    if (sql.startsWith('UPDATE bookmark_sync_delete_guards')) {
      const bind = statement.bind;
      statement.bind = (...values) => {
        assert.ok(new TextEncoder().encode(values[0]).byteLength < 2000000);
        if (sql.includes('JOIN sites')) chunks++;
        return bind.apply(statement, values);
      };
    }
    return statement;
  };
  await f.sync();
  assert.ok(chunks > 1, '长网址校验应分块');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sites').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM bookmark_sync_delete_guards').get().n, 0);
  f.db.close();
});

test('项目父子文件夹对调时先移动祖先，内容和顺序保留且后续同步收敛', async () => {
  const f = await twoWayFixture();
  const a = await f.folder('A');
  const b = await f.folder('B', a.id);
  const first = await f.bookmark('一', 'https://order-one.example/', b.id);
  const second = await f.bookmark('二', 'https://order-two.example/', b.id);
  await f.sync();
  const categories = f.db.prepare('SELECT id,catelog FROM category').all();
  const rootId = categories.find(row => row.catelog === '我的书签').id;
  const aId = categories.find(row => row.catelog === 'A').id;
  const bId = categories.find(row => row.catelog === 'B').id;
  f.db.prepare('UPDATE category SET parent_id=?,sort_order=0 WHERE id=?').run(rootId, bId);
  f.db.prepare('UPDATE category SET parent_id=?,sort_order=2 WHERE id=?').run(bId, aId);
  const start = f.operations.length;
  await f.sync();
  assert.equal(f.nodes.get(b.id).parentId, 'root');
  assert.equal(f.nodes.get(a.id).parentId, b.id);
  assert.deepEqual(f.nodes.get(b.id).children, [first.id, second.id, a.id]);
  const moves = f.operations.slice(start).filter(item => item.action === 'move').map(item => item.id);
  assert.ok(moves.indexOf(b.id) < moves.indexOf(a.id));
  await f.sync();
  assert.equal((await f.preview()).details.length, 0);
  assert.equal((await f.preview()).conflicts.length, 0);
  f.db.close();
});
