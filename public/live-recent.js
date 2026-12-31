const PREFIX = 'freeStuffCrazyPlayer.liveChannels.';
const VALID = /^[A-Za-z0-9._-]{1,64}$/;
export function readRecentChannels(scope, storage) {
  if (!scope) return [];
  try {
    storage ||= globalThis.localStorage;
    const ids = JSON.parse(storage.getItem(PREFIX + scope) || '[]');
    return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string' && VALID.test(id)))].slice(0, 10) : [];
  } catch { return []; }
}
export function recordRecentChannel(scope, channelId, storage) {
  if (!scope || !VALID.test(String(channelId))) return;
  try {
    storage ||= globalThis.localStorage;
    const id = String(channelId);
    storage.setItem(PREFIX + scope, JSON.stringify([id, ...readRecentChannels(scope, storage).filter(other => other !== id)].slice(0, 10)));
  } catch { /* History is optional when browser storage is blocked. */ }
}
