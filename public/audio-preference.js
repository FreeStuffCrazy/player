// Which sound track a film or episode starts on. The viewer's last choice is remembered as a language on this
// device, so the next episode starts in it too; with no choice, or none in that language, it is the server's pick.

const KEY = 'freeStuffCrazyPlayer.audioLanguage';
const LANGUAGE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;

// (Reaching for the storage can itself throw when the browser blocks it, so that happens inside the try.)
export function readAudioLanguage(storage) {
  try {
    const stored = (storage ?? globalThis.localStorage).getItem(KEY);
    return stored && LANGUAGE.test(stored) ? stored : null;
  } catch { return null; }
}

export function writeAudioLanguage(language, storage) {
  try {
    if (language && LANGUAGE.test(language)) (storage ?? globalThis.localStorage).setItem(KEY, language);
  } catch { /* the choice is not kept */ }
}

// `asked` is a track ID from the address. Commentary and description tracks are never picked by language.
export function pickAudio(tracks, { asked = null, language = null, defaultId = null } = {}) {
  if (!tracks.length) return null;
  const named = tracks.find(track => track.id === asked);
  if (named) return named.id;
  const spoken = language ? tracks.find(track => !track.extra && track.language === language) : null;
  if (spoken) return spoken.id;
  return (tracks.find(track => track.id === defaultId) || tracks[0]).id;
}
