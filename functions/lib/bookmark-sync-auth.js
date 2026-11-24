export async function digestSyncValue(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function getBookmarkSyncClient(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const match = authorization.match(/^Bearer (iori_[a-f0-9]{64})$/);
  if (!match) return null;
  const hash = await digestSyncValue(match[1]);
  return env.NAV_DB.prepare('SELECT * FROM bookmark_sync_clients WHERE token_hash = ?')
    .bind(hash).first();
}
