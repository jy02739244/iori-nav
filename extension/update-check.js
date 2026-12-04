function versionParts(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){0,3}$/.test(value)) {
    throw new Error('扩展版本信息无效');
  }
  const parts = value.split('.').map(Number);
  if (parts.some(part => part > 65535)) throw new Error('扩展版本信息无效');
  return parts;
}

export function isNewerVersion(latest, installed) {
  const a = versionParts(latest);
  const b = versionParts(installed);
  for (let i = 0; i < 4; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

export async function fetchExtensionUpdate(installed) {
  try {
    const response = await fetch(EXTENSION_UPDATE_URL, {
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404) return { version: null, available: false, downloadUrl: null };
    if ([403, 429].includes(response.status)) throw new Error('GitHub 检查请求受限，请稍后重试');
    if (!response.ok) throw new Error(`无法检查扩展更新（HTTP ${response.status}）`);
    const data = await response.json();
    if (data?.draft || data?.prerelease || typeof data?.tag_name !== 'string' || !data.tag_name.startsWith('extension-v')) {
      throw new Error('GitHub 最新发布未包含正式扩展版本');
    }
    const version = data.tag_name.slice('extension-v'.length);
    const available = isNewerVersion(version, installed);
    if (!Array.isArray(data.assets) || !data.assets.some(asset => asset?.name === 'iori-nav-chrome.zip' && asset.state === 'uploaded')) {
      throw new Error('GitHub 最新发布缺少扩展下载包，请稍后重试');
    }
    return { version, available, downloadUrl: `${EXTENSION_RELEASES_URL}/download/${encodeURIComponent(data.tag_name)}/iori-nav-chrome.zip` };
  } catch (error) {
    if (['TimeoutError', 'AbortError'].includes(error.name)) throw new Error('检查更新超时（10 秒），请确认能访问 GitHub 后重试');
    if (error instanceof SyntaxError) throw new Error('扩展版本信息无效');
    if (error instanceof TypeError) throw new Error('无法连接 GitHub，请确认网络和扩展访问权限');
    throw error;
  }
}
export const EXTENSION_RELEASES_URL = 'https://github.com/jy02739244/iori-nav/releases';
export const EXTENSION_UPDATE_URL = 'https://api.github.com/repos/jy02739244/iori-nav/releases/latest';
