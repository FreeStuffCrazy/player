// Artist radio: a queue that begins with a track by the artist and carries on with the artist's own
// tracks mixed with tracks by artists like it, so it keeps feeling familiar without being one record.
// It is built from what any source already offers (an artist's tracks, and the artists like it), so it
// works for every source that does.

export const RADIO_SIZE = 40;       // a radio's queue is kept at this many tracks
export const OWN_TRACKS = 14;      // how many of the artist's own tracks go in the mix
export const PER_SIMILAR = 4;      // and how many of each similar artist's

const shuffled = (items, random) => {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
};

// `artistTracks`: the artist's tracks. `similarTracks`: one list of tracks per similar artist.
// The first track is one of the artist's own; the rest are mixed, each track once.
// `exclude` is the keys of tracks not to play again (what the radio has already queued).
export function mixRadio({ artistTracks, similarTracks = [], random = Math.random, size = RADIO_SIZE, exclude = [] }) {
  const seen = new Set([...exclude].map(String));
  const fresh = track => track?.ratingKey != null && !seen.has(String(track.ratingKey)) && (seen.add(String(track.ratingKey)), true);

  // Takes up to `count` tracks not yet seen, and marks only those as seen: a track left behind by one list is still
  // free for the next (lists of similar tracks overlap).
  const take = (tracks, count) => {
    const picked = [];
    for (const track of tracks) {
      if (picked.length >= count) break;
      if (fresh(track)) picked.push(track);
    }
    return picked;
  };

  const own = shuffled(artistTracks, random);
  const first = own.find(fresh);
  const mix = [
    ...take(own, OWN_TRACKS),
    ...similarTracks.flatMap(tracks => take(shuffled(tracks, random), PER_SIMILAR)),
  ];
  const rest = shuffled(mix, random).slice(0, Math.max(0, size - (first ? 1 : 0)));
  return first ? [first, ...rest] : rest;
}

// Gathers what a radio is made from, through the routes every page uses, and mixes it. Used to start a
// radio and, later, to keep it going: `exclude` keeps the tracks already queued from coming round again.
export async function gatherRadio({ fetchJson, artistKey, exclude = [], size = RADIO_SIZE, random = Math.random, similarArtists = 8 }) {
  const tracksOf = key => fetchJson(`/api/library/show/${key}/episodes`).then(items => items.filter(item => item.type === 'track')).catch(() => []);
  const artistTracks = await tracksOf(artistKey);
  let similar = [];
  try { similar = (await fetchJson(`/api/library/similar/${artistKey}`)).sections.flatMap(section => section.items).slice(0, similarArtists); } catch { /* from the artist alone */ }
  const similarTracks = await Promise.all(similar.map(item => tracksOf(item.ratingKey)));
  return mixRadio({ artistTracks, similarTracks, random, size, exclude });
}

// A radio is a window that rolls along: the tracks already played go from the front (all but the last few,
// kept so Previous still has somewhere to go) and new ones are added to the end, so it stays RADIO_SIZE long.
export const RADIO_KEEP_PLAYED = 10;

// Album radio: the album's own tracks, then tracks that sound like them. A few of the album's tracks are the
// seeds, each asked for what sounds like it; a source with nothing to say (a library Plex has not analysed)
// falls back to the album artist's radio, so the button always has something to play.
export const ALBUM_SEEDS = 5;

// The tracks to find more like: spread along the album, so the radio is not only like its opening songs.
export function pickSeeds(tracks, count = ALBUM_SEEDS) {
  const keys = tracks.map(track => track?.ratingKey).filter(key => key != null);
  if (keys.length <= count) return keys;
  return Array.from({ length: count }, (_, i) => keys[Math.floor((i * keys.length) / count)]);
}

// `albumTracks` is the album at the start; later, when the radio tops itself up, only the seeds' keys are known.
export async function gatherAlbumRadio({ fetchJson, albumTracks = [], seedKeys = null, artistKey = null, exclude = [], size = RADIO_SIZE, random = Math.random }) {
  const seeds = (seedKeys?.length ? seedKeys : pickSeeds(albumTracks)).slice(0, ALBUM_SEEDS);
  const similarTracks = await Promise.all(seeds.map(key => fetchJson(`/api/library/similar-tracks/${key}`)
    .then(items => (Array.isArray(items) ? items.filter(item => item?.type === 'track') : []))
    .catch(() => [])));
  const list = mixRadio({ artistTracks: albumTracks, similarTracks, random, size, exclude });
  // Only when little that sounds alike came back is the artist asked too (that is another dozen requests).
  const own = new Set(albumTracks.map(track => String(track.ratingKey)));
  const fromSimilar = list.filter(track => !own.has(String(track.ratingKey))).length;
  if (fromSimilar >= MIN_SIMILAR || artistKey == null) return list;
  const more = await gatherRadio({ fetchJson, artistKey, exclude: [...exclude, ...list.map(track => track.ratingKey)], size: size - list.length, random });
  return [...list, ...more];
}

// How many tracks that sound alike make an album radio enough on their own, without the artist's radio.
export const MIN_SIMILAR = 10;

// More tracks for a radio that is running (or starting), whichever kind it is: an album radio finds more like its
// seed tracks, an artist radio more by the artist and artists like it.
export function gatherMore({ radio, fetchJson, exclude = [], size = RADIO_SIZE, random = Math.random }) {
  return radio?.seedKeys?.length
    ? gatherAlbumRadio({ fetchJson, seedKeys: radio.seedKeys, artistKey: radio.artistKey ?? null, exclude, size, random })
    : gatherRadio({ fetchJson, artistKey: radio?.artistKey, exclude, size, random });
}

// A radio that came back with nothing leaves it alone for a while, so skipping through tracks does not ask again
// (a dozen requests or more) every time.
export function createBackoff({ now = Date.now, ms = 30000 } = {}) {
  let until = 0;
  return { active: () => now() < until, hit: () => { until = now() + ms; }, clear: () => { until = 0; } };
}

// The step the player takes to top a radio up, kept out of the page so it can be tested: it remembers what the radio
// has queued, asks for more (leaving those out), tries again allowing repeats when a small library has run dry, and
// leaves a radio that found nothing alone for a while. `force` skips that wait: the end of the queue has no
// other way to get more, so it always asks.
export function createRadioFeeder({ fetchJson, size = RADIO_SIZE, backoff = createBackoff(), seen = new Set(), random = Math.random }) {
  return {
    remember(keys) { rememberKeys(seen, keys); },
    // Resolves { tracks, repeats }, or null when it is waiting. `queued`: keys in the queue and waiting to join it;
    // `recent`: the keys just played, the only ones left out when repeats are allowed.
    async more(radio, { queued = [], recent = [], force = false } = {}) {
      if (!force && backoff.active()) return null;
      const gather = exclude => gatherMore({ radio, fetchJson, exclude, size, random });
      let tracks = await gather([...seen, ...queued]);
      let repeats = false;
      if (!tracks.length) { repeats = true; tracks = await gather(recent); }
      if (tracks.length) backoff.clear(); else backoff.hit();
      return { tracks, repeats };
    },
  };
}

// The tracks a radio has queued, remembered after they leave the window, so a top-up does not queue them again.
// The oldest are forgotten past `cap`.
export const RADIO_REMEMBER = 300;
export function rememberKeys(seen, keys, cap = RADIO_REMEMBER) {
  for (const key of keys) { seen.delete(String(key)); seen.add(String(key)); }
  for (const old of seen) { if (seen.size <= cap) break; seen.delete(old); }
  return seen;
}
