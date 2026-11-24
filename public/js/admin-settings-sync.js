(function () {
  const ns = window.AdminSettings = window.AdminSettings || {};

  function showStatus(message) {
    document.getElementById('syncStatus').textContent = message;
  }

  async function request(url, options) {
    const response = await fetch(url, options);
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || '操作失败');
    return result.data;
  }

  async function refresh() {
    const connections = await request('/api/sync/connections');
    const list = document.getElementById('syncConnections');
    list.replaceChildren();
    if (!connections.length) {
      list.textContent = '还没有同步连接。';
      return;
    }
    for (const connection of connections) {
      const row = document.createElement('div');
      row.className = 'bulk-action-box';
      const description = document.createElement('p');
      description.className = 'form-hint';
      description.textContent = `${connection.name} · ${connection.last_sync ? `上次同步 ${connection.last_sync} UTC` : '等待扩展首次同步'}`;
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'button-secondary';
      revoke.textContent = '撤销连接';
      revoke.addEventListener('click', async () => {
        if (!confirm(`撤销「${connection.name}」的同步授权？已同步的书签会保留。`)) return;
        revoke.disabled = true;
        try {
          await request(`/api/sync/connections?id=${encodeURIComponent(connection.id)}`, { method: 'DELETE' });
          showStatus('连接已撤销，项目书签仍保留。');
          await refresh();
        } catch (error) { showStatus(error.message); }
        finally { revoke.disabled = false; }
      });
      row.append(description, revoke);
      list.appendChild(row);
    }
  }

  function init() {
    const create = document.getElementById('syncCreateBtn');
    if (!create) return;
    create.addEventListener('click', async () => {
      create.disabled = true;
      try {
        const data = await request('/api/sync/connections', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: document.getElementById('syncConnectionName').value }),
        });
        document.getElementById('syncPairing').hidden = false;
        document.getElementById('syncSiteUrl').value = data.siteUrl;
        document.getElementById('syncToken').value = data.token;
        showStatus('授权码已生成，请复制到扩展设置中。');
        await refresh();
      } catch (error) { showStatus(error.message); }
      finally { create.disabled = false; }
    });
    document.getElementById('syncCopyBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(document.getElementById('syncToken').value);
        showStatus('授权码已复制。');
      } catch {
        const token = document.getElementById('syncToken');
        token.type = 'text';
        token.select();
        showStatus('请复制选中的授权码。');
      }
    });
    document.getElementById('syncRefreshBtn').addEventListener('click', () => refresh().catch(error => showStatus(error.message)));
    document.querySelector('[data-tab="sync-settings"]')?.addEventListener('click', () => refresh().catch(error => showStatus(error.message)));
  }

  ns.sync = { init };
})();
