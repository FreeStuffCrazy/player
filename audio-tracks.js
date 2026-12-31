// The sound tracks of a film or episode, as the page sees them, shared by the Plex, Jellyfin and Emby
// sources. A source lists them (audioTracks(itemId)) and starts playback on the one named by ?audio=<id>.

import { normalizeLanguage } from './subtitles.js';

// Plex stream IDs and Jellyfin or Emby stream indexes are digits.
export const AUDIO_ID = /^[0-9]{1,10}$/;

const MAX_LABEL = 80;
const MAX_TRACKS = 40;

// A track that describes the picture or talks over it rather than carrying the film's own sound.
const EXTRA_TITLE = /commentary|audio description|descriptive|video description|visually impaired|\bAD\b/i;

const clean = value => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_LABEL) : '');

// One track: nothing about where it is stored or how to ask for it.
export function describeAudioTrack({ id, label, title, language, codec, channels, isDefault = false }) {
  const name = clean(label) || clean(title) || clean(language) || 'Audio';
  return {
    id: String(id),
    label: name,
    language: normalizeLanguage(language),
    codec: clean(codec).toLowerCase() || null,
    channels: Number.isFinite(Number(channels)) && Number(channels) > 0 ? Number(channels) : null,
    default: !!isDefault,
    extra: EXTRA_TITLE.test(`${clean(title)} ${name}`),
  };
}

// In the order the server gives them, and never more than a sensible number.
export const orderAudioTracks = tracks => tracks.slice(0, MAX_TRACKS);

// The track playback starts on when the viewer has not chosen: the server's own pick, unless that is a
// commentary or description track and an ordinary one exists.
export function defaultAudioTrack(tracks, serverDefaultId = null) {
  if (!tracks.length) return null;
  const preferred = tracks.find(track => track.id === String(serverDefaultId)) || tracks.find(track => track.default);
  if (preferred && !preferred.extra) return preferred.id;
  return (tracks.find(track => !track.extra) || preferred || tracks[0]).id;
}

// Whether `asked` (from the address) names one of the tracks; anything else is ignored.
export const askedAudioTrack = (tracks, asked) => (typeof asked === 'string' && AUDIO_ID.test(asked) && tracks.some(track => track.id === asked) ? asked : null);

// A Jellyfin or Emby media source's audio streams, and the one the server would start on (its
// DefaultAudioStreamIndex follows the signed-in user's own language settings).
export function audioTracksOfSource(source) {
  const serverDefault = Number.isInteger(source?.DefaultAudioStreamIndex) ? source.DefaultAudioStreamIndex : null;
  const tracks = orderAudioTracks((source?.MediaStreams || [])
    .filter(stream => stream.Type === 'Audio' && Number.isInteger(stream.Index) && AUDIO_ID.test(String(stream.Index)))
    .map(stream => describeAudioTrack({
      id: stream.Index, label: stream.DisplayTitle, title: stream.Title, language: stream.Language, codec: stream.Codec,
      channels: stream.Channels, isDefault: serverDefault === null ? stream.IsDefault : stream.Index === serverDefault,
    })));
  return { tracks, defaultId: defaultAudioTrack(tracks, serverDefault) };
}
