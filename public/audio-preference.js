// Which sound track a film or episode starts on. The viewer's last choice is remembered as a language on this
// device, so the next episode starts in it too; with no choice, or none in that language, it is the server's pick.

const KEY = 'freeStuffCrazyPlayer.audioLanguage';
const LANGUAGE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;

export function readAudioLanguage(storage = globalThis.localStorage) {
  try {
    const stored = storage.getItem(KEY);
    return stored && LANGUAGE.test(stored) ? stored : null;
  } catch { return null; }
}

export function writeAudioLanguage(language, storage = globalThis.localStorage) {
  try {
    if (language && LANGUAGE.test(language)) storage.setItem(KEY, language);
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
