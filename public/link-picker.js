// What the Link buttons share: telling the server this page is open (so other screens of the account can list it),
// a list to choose which of them to control, and the watch every page keeps on whether another screen controls it.
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const PRESENCE_MS = 20000;

// What to call this screen in another's list.
export function deviceLabel() {
  const ua = navigator.userAgent || '';
  if (/Tesla/i.test(ua)) return `Tesla ${screen.width}×${screen.height}`;
  const device = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${browser} on ${device}`;
}

// Say this page is open, now and every so often, and what it is doing: `watching` is the title of the video it plays,
// or nothing for a page that is only browsing.
export function startPresence(watching = () => '') {
  const send = () => {
    const title = watching() || '';
    fetch('/api/library/screens', {
      method: 'POST', headers: JSON_HEADERS, keepalive: true,
      body: JSON.stringify({ label: deviceLabel(), title, activity: title ? 'watching' : 'browsing' }),
    }).catch(() => {});
  };
  send();
  setInterval(send, PRESENCE_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) send(); });
  // Closing, or going on to another page (which says it is open as soon as it loads): the server gives it a few seconds.
  window.addEventListener('pagehide', () => { try { navigator.sendBeacon('/api/library/screens/leave', new Blob(['{}'], { type: 'application/json' })); } catch { /* it lapses by itself */ } });
}

function describe(screen) {
  if (screen.link === 'yours') return 'Controlled by this screen';
  if (screen.link === 'other') return 'Controlled by another screen';
  if (screen.activity === 'watching' || screen.state) {
    const what = screen.title ? `Watching ${screen.title}` : 'Watching a video';
    return screen.state === 'paused' ? `${what} (paused)` : what;
  }
  return 'On the browse screen';
}

// The account's other open screens: { screens, failed }.
async function fetchScreens() {
  try {
    const res = await fetch('/api/library/screens', { cache: 'no-store' });
    if (res.ok) return { screens: (await res.json()).screens || [], failed: false };
  } catch { /* said below */ }
  return { screens: [], failed: true };
}

// Ask which screens to control: the ones ticked when Done is tapped are controlled, and the ones that were controlled
// and are no longer ticked are unlinked. Resolves with { add: [{ id, label }], release: [{ id, label }] } or null when cancelled.
function pickScreens(screens, failed) {
  return new Promise(resolve => {
    const style = (el, css) => { el.style.cssText = css; return el; };
    const make = (tag, css, text) => { const el = style(document.createElement(tag), css); if (text) el.textContent = text; return el; };
    const backdrop = make('div', 'position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px;font-family:-apple-system,system-ui,sans-serif');
    const box = make('div', 'background:#1c1c1c;color:#fff;border:1px solid #444;border-radius:12px;padding:18px;width:min(460px,100%);max-height:80vh;overflow:auto;box-sizing:border-box');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Control which screens');
    box.setAttribute('aria-modal', 'true');
    box.append(make('div', 'font-size:18px;font-weight:600;margin-bottom:4px', 'Control which screens?'));
    box.append(make('div', 'font-size:13px;color:#aaa;margin-bottom:14px', 'Select the screens to control. They show what this one plays and follow its pause, play and place.'));

    const done = value => { document.removeEventListener('keydown', onKey); backdrop.remove(); resolve(value); };
    const onKey = ev => {
      if (ev.key === 'Escape') { done(null); return; }
      // Tab stays inside the dialog.
      if (ev.key !== 'Tab') return;
      const buttons = [...box.querySelectorAll('button:not(:disabled)')];
      if (!buttons.length) return;
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && (document.activeElement === last || !box.contains(document.activeElement))) { ev.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    backdrop.addEventListener('click', ev => { if (ev.target === backdrop) done(null); });

    if (!screens.length) {
      box.append(make('div', 'font-size:14px;color:#ddd;margin-bottom:14px', failed
        ? 'Could not get the list of screens. Try again.'
        : 'No other screen is open. Sign in to the same account on another screen first, then try again.'));
    }
    const ticked = new Set(screens.filter(sc => sc.link === 'yours').map(sc => sc.id));
    const finish = make('button', 'width:100%;background:#0878e6;color:#fff;border:none;border-radius:8px;padding:12px;min-height:48px;cursor:pointer;font:600 16px inherit;margin-bottom:8px', 'Done');
    for (const screen of screens) {
      const taken = screen.link === 'other';
      const row = make('button', `display:flex;align-items:center;gap:12px;width:100%;text-align:left;background:#2a2a2a;color:#fff;border:1px solid #444;border-radius:8px;padding:12px 14px;margin-bottom:8px;min-height:48px;cursor:${taken ? 'default' : 'pointer'};font:inherit;opacity:${taken ? '.5' : '1'}`);
      row.type = 'button';
      row.disabled = taken;
      row.setAttribute('role', 'checkbox');
      const mark = make('span', 'flex:none;width:22px;height:22px;box-sizing:border-box;border:2px solid #888;border-radius:5px;display:flex;align-items:center;justify-content:center;font-size:16px;line-height:1');
      const text = make('span', 'flex:1;min-width:0');
      text.append(make('div', 'font-size:16px;font-weight:600', screen.label));
      text.append(make('div', `font-size:13px;margin-top:2px;color:${screen.link === 'yours' || screen.activity === 'watching' || screen.state ? '#7fc4ff' : '#aaa'}`, describe(screen)));
      row.append(mark, text);
      const render = () => {
        const on = ticked.has(screen.id);
        row.setAttribute('aria-checked', on ? 'true' : 'false');
        mark.textContent = on ? '\u2713' : '';
        mark.style.background = on ? '#0878e6' : 'transparent';
        mark.style.borderColor = on ? '#0878e6' : '#888';
        row.style.borderColor = on ? '#0878e6' : '#444';
      };
      render();
      row.addEventListener('click', () => { if (ticked.has(screen.id)) ticked.delete(screen.id); else ticked.add(screen.id); render(); });
      box.append(row);
    }
    finish.addEventListener('click', () => done({
      add: screens.filter(sc => ticked.has(sc.id) && sc.link !== 'yours').map(({ id, label }) => ({ id, label })),
      release: screens.filter(sc => !ticked.has(sc.id) && sc.link === 'yours').map(({ id, label }) => ({ id, label })),
    }));
    const cancel = make('button', 'width:100%;background:transparent;color:#ddd;border:1px solid #555;border-radius:8px;padding:12px;min-height:48px;cursor:pointer;font:inherit', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => done(null));
    finish.type = 'button';
    if (screens.length) box.append(finish);
    box.append(cancel);
    backdrop.append(box);
    document.body.append(backdrop);
    (box.querySelector('button:not(:disabled)') || cancel).focus();
  });
}

const REASONS = {
  following: 'This screen is controlled by another',
  leading: 'That screen controls others',
  taken: 'That screen is controlled by another screen',
  gone: 'That screen is no longer open',
  full: 'Too many screens linked',
};
const post = body => fetch('/api/library/peer-link', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), keepalive: true });

// Ask every couple of seconds whether another screen controls this one (and which this one controls), and say what
// the server answers: { linked, by, itemId, timeMs, state, waiting, gone, controlling: [{ id, label }] }.
// Returns { poll } to ask again at once.
export function watchLinks(onData, intervalMs = 2000) {
  let busy = false;
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const res = await fetch('/api/library/peer-link', { cache: 'no-store' });
      if (res.ok) onData(await res.json());
    } catch { /* the next one will do */ } finally { busy = false; }
  }
  poll();
  setInterval(poll, intervalMs);
  return { poll };
}

// The Link button: pick the screens to control (and let others go). `onBlocked` is asked first: when it returns true the
// click was this screen's own business (unlinking from its controller) and nothing is picked. Returns { render },
// to call with the list of screens this one controls.
export function controlButton(button, { refresh = () => {}, onBlocked = () => false, onRender = () => {} } = {}) {
  let controlling = [];
  let busy = false;
  const render = list => { controlling = list; onRender(list); };
  button.addEventListener('click', async () => {
    if (busy || onBlocked()) return;
    busy = true;
    try {
      const { screens, failed } = await fetchScreens();
      // With one other screen that is only browsing there is nothing to choose between: Link turns control of it on
      // or off. One that is watching something is asked about first, as taking it over would interrupt it.
      const idle = sc => sc.link === 'yours' || (sc.activity !== 'watching' && !sc.state);
      const only = screens.length === 1 && screens[0].link !== 'other' && idle(screens[0]) ? screens[0] : null;
      const choice = only
        ? (only.link === 'yours' ? { add: [], release: [only] } : { add: [only], release: [] })
        : await pickScreens(screens, failed);
      if (!choice) return;
      let failure = '';
      for (const screen of choice.release) await post({ release: true, target: screen.id }).catch(() => {});
      for (const screen of choice.add) {
        const res = await post({ drive: true, target: screen.id }).catch(() => null);
        if (!res?.ok) failure ||= REASONS[(await res?.json().catch(() => null))?.reason] || 'Could not link';
      }
      if (failure) { onRender(controlling, failure); setTimeout(() => onRender(controlling), 3500); }
      refresh();
    } catch { onRender(controlling, 'Could not link'); setTimeout(() => onRender(controlling), 3500); } finally { busy = false; }
  });
  return { render };
}

// This screen stops being controlled.
export const stopBeingControlled = () => post({ on: false });
