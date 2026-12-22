// The browse page's side of Link. The Link button picks a screen to control, which then shows what this one plays;
// and when another screen controls this one, this page becomes a waiting page until that screen plays something,
// then opens it. Nobody has to touch the controlled screen.
import { startPresence, controlButton, watchLinks, stopBeingControlled } from '/link-picker.js';
import { canvasSupport } from '/engine/playback-mode.js';

const IDLE = 'Control another screen: it shows what this one plays';

let opening = false;
// The screen that controls this one is playing: open it here, where it is.
function openPeer(peer) {
  if (opening) return;
  opening = true;
  const params = new URLSearchParams({ key: String(peer.itemId), resume: String(Math.max(0, Math.floor((peer.timeMs || 0) / 1000))) });
  if (peer.state === 'paused') params.set('paused', '1');
  // The Canvas player can be placed exactly, which is what following another screen needs (it needs HTTPS).
  if (!canvasSupport()) params.set('playback', 'canvas');
  location.href = `/canvas2?${params}`;
}

// Arriving by the browser's Back (or a swipe) means leaving the player: that lets go of the link, rather than
// having the page open the video again at once.
function cameBackWatcher() {
  let letGo = performance.getEntriesByType?.('navigation')?.[0]?.type === 'back_forward';
  window.addEventListener('pageshow', ev => {
    if (!ev.persisted) return;
    letGo = true;
    opening = false; // a page restored from the cache is not on its way anywhere
  });
  return {
    // True once, when this page was arrived at by going back and a link is still on (which it then lets go of).
    take: linked => { const was = letGo && linked; letGo = false; if (was) stopBeingControlled().catch(() => {}); return was; },
  };
}

// A page with no Link button of its own (the details page, on the way from browse to the player) still says it is
// open, so the controller keeps its screens, and goes where it is told if it is controlled.
export function setupLinkWatch() {
  startPresence();
  const back = cameBackWatcher();
  watchLinks(data => {
    if (back.take(data.linked) || !data.linked) return;
    if (data.itemId) openPeer(data);
    else location.replace('/browse'); // nothing playing yet: the waiting page is there
  });
}

export function setupLinkButton(button) {
  startPresence();
  const label = button.querySelector('.label');
  let overlay = null;
  let overlayText = null;
  let headerWasHidden = false;

  function showWaiting(by, gone) {
    if (!overlay) {
      const style = (el, css) => { el.style.cssText = css; return el; };
      overlay = style(document.createElement('div'), 'position:fixed;left:0;right:0;bottom:0;top:0;z-index:2147483001;background:#111;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center;font-family:-apple-system,system-ui,sans-serif');
      overlay.setAttribute('role', 'status');
      const head = style(document.createElement('div'), 'font-size:26px;font-weight:600');
      overlayText = style(document.createElement('div'), 'font-size:16px;color:#aaa;max-width:420px');
      overlay.append(head, overlayText);
      overlay.head = head;
    }
    overlay.head.textContent = `Linked to ${by?.label || 'another screen'}`;
    overlayText.textContent = gone ? 'It is choosing something else. This screen will play it too. Tap Link to let go.' : 'Waiting for it to play something. This screen will play it too. Tap Link to let go.';
    // Below the page header, so the Link button there stays in reach: tapping it lets go. A show's own page hides the
    // header (and with it the button): it is brought back for as long as this is up.
    const header = document.querySelector('.pageHeader');
    if (header && header.style.display === 'none') { header.style.display = ''; headerWasHidden = true; }
    overlay.style.top = `${Math.max(0, Math.round(header?.getBoundingClientRect().bottom ?? 0))}px`;
    if (!overlay.isConnected) document.body.append(overlay);
  }
  function hideWaiting() {
    overlay?.remove();
    overlay = null;
    const header = document.querySelector('.pageHeader');
    if (headerWasHidden && header) header.style.display = 'none';
    headerWasHidden = false;
  }

  // Another screen controls this one: the button says so, and tapping it lets go.
  let controlledBy = null;
  const control = controlButton(button, {
    refresh: () => links.poll(),
    onBlocked: () => {
      if (!controlledBy) return false;
      controlledBy = null;
      hideWaiting();
      stopBeingControlled().catch(() => {}).finally(() => links.poll());
      return true;
    },
    onRender: (list, note) => {
      const on = Boolean(controlledBy) || list.length > 0;
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      const text = note || (controlledBy ? 'Linked' : list.length === 0 ? 'Link' : list.length === 1 ? `Controlling ${list[0].label}` : `Controlling ${list.length} screens`);
      if (label) label.textContent = text;
      button.title = controlledBy ? `Controlled by ${controlledBy.label}. Tap to unlink`
        : list.length ? `Controlling ${list.map(s => s.label).join(', ')}. Tap to change` : IDLE;
      button.setAttribute('aria-label', button.title);
    },
  });
  const back = cameBackWatcher();
  const links = watchLinks(data => {
    if (back.take(data.linked)) { hideWaiting(); return; }
    controlledBy = data.linked ? (data.by || { label: 'another screen' }) : null;
    control.render(data.controlling || []);
    if (!data.linked) { hideWaiting(); return; }
    if (data.itemId) { openPeer(data); return; }
    showWaiting(data.by, data.gone);
  });
}
