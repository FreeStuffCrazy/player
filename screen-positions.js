// Where each of a group's screens is in what it is playing (a group being the screens of one account), and which
// of them are controlled by another, so a car's front screen can drive its rear one without anyone touching it:
// the controlled screen shows what the controller plays, pauses when it pauses, moves when it moves. Kept in
// memory only: a position is worth nothing a few minutes later, and nothing here is saved or sent anywhere.
//
// Links form a star. A screen is a controller (others follow it), controlled (it follows one controller), or
// neither. A controlled screen cannot control another, and a controller cannot be controlled, so there are no
// loops and no chains. A link outlives the controller's video: when the controller plays something else the
// controlled screens go there too, and wait for it while it is between videos or has none yet.

// A playing screen reports every 10 seconds, but a stalled one or one in a background tab (a browser slows its
// timers to about one a minute there) may be quieter than that; one silent for this long has gone.
const PLAYING_FRESH_MS = 75000;
// A paused screen reports once, when it paused, and its place does not move after that.
const PAUSED_FRESH_MS = 30 * 60000;
// A controlled screen asks about its controller about once a second, but not while its next page is loading (it only
// starts to once the video is up, which can take a while on a slow screen); one that has stopped asking for this long
// has gone.
const LINK_FRESH_MS = 30000;
// A group has a few screens at most; this only stops a runaway client from growing the table.
const MAX_SCREENS_PER_GROUP = 8;
// An open page says it is there about every 20 seconds (a page in the background is slowed to about once a minute).
const PRESENCE_FRESH_MS = 150000;
// A page that is closing says so, but the next page of the same screen is a moment behind it: a screen that said it
// was leaving is gone only if nothing more is heard from it for this long.
const LEAVE_GRACE_MS = 5000;
// One that controls others gets longer: its next page can take a while on a slow connection, and letting go of it ends
// the link.
const LEAVE_GRACE_LEADING_MS = 15000;

export function createScreenPositions({ now = Date.now } = {}) {
  const groups = new Map(); // group -> Map(screen -> { itemId, timeMs, state, at })
  const links = new Map(); // group -> Map(controlled -> { leader, at })
  const presence = new Map(); // group -> Map(screen -> { label, title, activity, at, first })

  const GONE = 'between-videos';
  // A controller with followers that stops a video is kept for as long as they wait for the next one: no time limit,
  // they are let go only when they unlink or stop asking.
  const fresh = (entry, at) => entry.state === GONE || at - entry.at < (entry.state === 'playing' ? PLAYING_FRESH_MS : PAUSED_FRESH_MS);
  const positionOf = (entry, at) => ({
    timeMs: Math.round(entry.state === 'playing' ? entry.timeMs + (at - entry.at) : entry.timeMs),
    state: entry.state,
  });
  // A screen is there while it has a page open, or plays something. (One between videos is not playing: it is only
  // there while a page is open, so a controller that was closed mid-video does not keep its screens waiting.)
  const alive = (group, screen) => Boolean(presence.get(group)?.has(screen) || (groups.get(group)?.has(screen) && groups.get(group).get(screen).state !== GONE));
  const labelOf = (group, screen) => presence.get(group)?.get(screen)?.label ?? 'Screen';

  const followerCount = (group, screen) => {
    let count = 0;
    for (const link of links.get(group)?.values() ?? []) if (link.leader === screen) count += 1;
    return count;
  };

  function prune(group, at) {
    const here = presence.get(group);
    if (here) {
      for (const [screen, entry] of here) if (at - entry.at >= PRESENCE_FRESH_MS) here.delete(screen);
      if (!here.size) presence.delete(group);
    }
    const screens = groups.get(group);
    if (screens) for (const [screen, entry] of screens) if (!fresh(entry, at)) screens.delete(screen);
    const mine = links.get(group);
    if (mine) {
      for (const [follower, link] of mine) if (at - link.at >= LINK_FRESH_MS || !alive(group, link.leader)) mine.delete(follower);
      if (!mine.size) links.delete(group);
    }
    // A controller that was kept for its followers is let go with the last of them.
    if (screens) {
      for (const [screen, entry] of screens) if (entry.state === GONE && !followerCount(group, screen)) screens.delete(screen);
      if (!screens.size) groups.delete(group);
    }
  }

  // A progress report from a screen. A screen that has stopped is no longer playing anything; the screens it
  // controls wait for what it plays next.
  function record(group, screen, { itemId, timeMs, state, shown = false }) {
    if (!group || !screen) return;
    const at = now();
    if (state === 'stopped') {
      const screens = groups.get(group);
      if (screens?.has(screen)) {
        if (followerCount(group, screen)) screens.set(screen, { ...screens.get(screen), state: GONE, at });
        else screens.delete(screen);
      }
      prune(group, at);
      return;
    }
    if (state !== 'playing' && state !== 'paused') return;
    prune(group, at);
    const here = presence.get(group)?.get(screen);
    if (here) here.at = at;
    let screens = groups.get(group);
    if (!screens) groups.set(group, screens = new Map());
    if (!screens.has(screen) && screens.size >= MAX_SCREENS_PER_GROUP) return;
    // (A position a screen reports is its own say; it is kept to what a video could be.)
    screens.set(screen, { itemId: String(itemId), timeMs: Math.min(Math.max(0, timeMs), 86400000), state, shown: shown === true, at });
  }

  // A page says it is open, and what to call it (for the list of screens to control).
  function seen(group, screen, { label, title, activity } = {}) {
    if (!group || !screen) return;
    const at = now();
    prune(group, at);
    if (!presence.has(group)) presence.set(group, new Map());
    const here = presence.get(group);
    const before = here.get(screen);
    if (!before && here.size >= MAX_SCREENS_PER_GROUP) return;
    here.set(screen, {
      label: String(label ?? '').slice(0, 60) || 'Screen',
      title: String(title ?? '').slice(0, 100),
      // What the page is for: 'watching' (a video's player) or 'browsing' (anything else).
      activity: activity === 'watching' ? 'watching' : 'browsing',
      at,
      first: before?.first ?? at,
    });
  }

  // A page is closing. The screen is gone in a few seconds unless another of its pages says it is open.
  function leaving(group, screen) {
    const entry = presence.get(group)?.get(screen);
    if (entry) entry.at = Math.min(entry.at, now() - PRESENCE_FRESH_MS + (followerCount(group, screen) ? LEAVE_GRACE_LEADING_MS : LEAVE_GRACE_MS));
  }

  // The group's other screens that are open, oldest first: { id, label, title, activity, state, link } where state
  // is 'playing' or 'paused' for one with a video, else null, and link is 'yours' for one this screen controls or
  // 'other' for one controlled by another. Two with the same label are told apart by a number.
  function others(group, screen) {
    const at = now();
    prune(group, at);
    const found = [];
    for (const [id, entry] of presence.get(group) ?? []) {
      if (id !== screen) found.push({ id, label: entry.label, title: entry.title, activity: entry.activity, first: entry.first });
    }
    // One that is playing but has not said it is open (an older page) is still one to control.
    for (const [id, entry] of groups.get(group) ?? []) {
      if (id !== screen && entry.state !== GONE && !found.some(f => f.id === id)) found.push({ id, label: 'Screen', title: '', activity: 'watching', first: entry.at });
    }
    found.sort((a, b) => a.first - b.first);
    const counts = new Map();
    for (const f of found) counts.set(f.label, (counts.get(f.label) ?? 0) + 1);
    const numbered = new Map();
    return found.map(({ id, label, title, activity }) => {
      const n = (numbered.get(label) ?? 0) + 1;
      numbered.set(label, n);
      const state = groups.get(group)?.get(id)?.state;
      const leader = links.get(group)?.get(id)?.leader;
      return {
        id, title, activity,
        label: counts.get(label) > 1 ? `${label} (${n})` : label,
        state: state === 'playing' || state === 'paused' ? state : null,
        link: leader ? (leader === screen ? 'yours' : 'other') : null,
      };
    });
  }

  // `controller` takes control of `target`. { ok: true } or { ok: false, reason: 'following' | 'leading' | 'gone' | 'full' | 'error' }:
  // a screen that is itself controlled cannot control, and one that controls others cannot be controlled.
  function drive(group, controller, target) {
    if (!group || !controller || !target || controller === target) return { ok: false, reason: 'error' };
    const at = now();
    prune(group, at);
    if (links.get(group)?.has(controller)) return { ok: false, reason: 'following' };
    if (followerCount(group, target)) return { ok: false, reason: 'leading' };
    // One controlled by another screen is not taken from it: that screen lets it go first.
    const holder = links.get(group)?.get(target)?.leader;
    if (holder && holder !== controller) return { ok: false, reason: 'taken' };
    if (!alive(group, target)) return { ok: false, reason: 'gone' };
    if (!links.has(group)) links.set(group, new Map());
    const mine = links.get(group);
    if (!mine.has(target) && mine.size >= MAX_SCREENS_PER_GROUP) return { ok: false, reason: 'full' };
    mine.set(target, { leader: controller, at });
    return { ok: true };
  }

  // The controlled screen asks where its controller is now (this also keeps the link alive): { by, itemId, timeMs,
  // state }, which is on another video when the controller has moved on; { by, waiting: true } while the controller
  // has nothing playing yet; { by, gone: true } while it is between videos; null when this screen is not controlled.
  function follow(group, follower) {
    const at = now();
    prune(group, at);
    const link = links.get(group)?.get(follower);
    if (!link) return null;
    link.at = at;
    // A follower that waits paused reports nothing, and asking is how it shows it is still there.
    const me = groups.get(group)?.get(follower);
    if (me && me.state === 'paused') me.at = at;
    const by = { id: link.leader, label: labelOf(group, link.leader) };
    const lead = groups.get(group)?.get(link.leader);
    if (!lead) return { by, waiting: true };
    if (lead.state === GONE) return { by, gone: true };
    return { by, itemId: lead.itemId, ...positionOf(lead, at) };
  }

  // The controlled screen lets go of its controller.
  function unlink(group, follower) {
    links.get(group)?.delete(follower);
  }

  // The controller lets go of one screen it controls.
  function release(group, controller, target) {
    const mine = links.get(group);
    if (mine?.get(target)?.leader === controller) mine.delete(target);
  }

  // The screens this one controls: [{ id, label, loading }]. A screen is loading while the video this one is playing
  // is not yet up on it: it has not reported being on the same video with a picture showing (`shown`), so the
  // controller can wait for it.
  function controlling(group, screen) {
    prune(group, now());
    const lead = groups.get(group)?.get(screen);
    const found = [];
    for (const [id, link] of links.get(group) ?? []) {
      if (link.leader !== screen) continue;
      const mine = groups.get(group)?.get(id);
      const loading = Boolean(lead && lead.state !== GONE && !(mine && mine.itemId === lead.itemId && mine.shown));
      found.push({ id, label: labelOf(group, id), loading });
    }
    return found;
  }

  // Every group's old entries out, for groups nobody has touched in a while (a group is otherwise only tidied when one
  // of its screens asks).
  function sweep() {
    const at = now();
    for (const group of new Set([...groups.keys(), ...links.keys(), ...presence.keys()])) prune(group, at);
  }

  return { sweep, record, seen, leaving, others, drive, follow, unlink, release, controlling, followersOf: (group, screen) => controlling(group, screen).length };
}
