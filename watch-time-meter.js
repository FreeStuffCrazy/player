import { inSession } from './screen-id.js';

// Server-clock accounting shared by live streams and Plex. Heartbeats report only
// playback state; media positions and seeks never determine time charged.
// getStreamLimit returns a positive per-account cap; anything else means unlimited.
// recordUsage(accountKey, seconds, { kind }) says whether the time was 'music' or 'video'.
// A new playback sends its first heartbeat only once the player has loaded,
// which on a slow device (or a resume deep into a file) can take longer than
// leaseMs. Until that first heartbeat it has startupMs before it can expire.
const FORGET_MS=60*60000;
export function createWatchTimeMeter({recordUsage,getQuotaStatus,getStreamLimit=()=>null,now=Date.now,leaseMs=25000,startupMs=90000,maximum=1000}) {
  const viewers=new Map();
  const liveUntil = entry => Math.max(entry.seenAt + leaseMs, entry.startupUntil || 0);
  const over = entry => entry.exhausted || entry.expired;
  function otherActiveStreams(viewer, accountKey) {
    return [...viewers].filter(([owner, entry]) =>
      owner !== viewer && entry.accountKey === accountKey && entry.state !== 'stopped'
      && !entry.exhausted && !entry.expired && now() <= liveUntil(entry)).length;
  }
  async function streamLimitFor(accountKey) {
    const limit = await getStreamLimit(accountKey);
    return Number.isInteger(limit) && limit > 0 ? limit : Infinity;
  }
  async function atStreamLimit(viewer, accountKey) {
    if (!accountKey) return false;
    const limit = await streamLimitFor(accountKey);
    return otherActiveStreams(viewer, accountKey) >= limit;
  }
  async function settle(entry) {
    const end=Math.min(now(),entry.seenAt+leaseMs);
    const seconds=entry.state==='playing'?Math.max(0,end-entry.chargedAt)/1000:0;
    entry.chargedAt=now();
    if(seconds>0)await recordUsage(entry.accountKey,seconds,{kind:entry.kind});
    const quota=await getQuotaStatus(entry.accountKey);
    if(quota && quota.remainingSeconds<=0 && !entry.exhausted) {
      entry.exhausted=true;entry.state='stopped';
      await entry.onExhausted?.(quota);
    }
    if(!entry.exhausted && !entry.expired && now()>liveUntil(entry)) {
      entry.expired=true;entry.state='paused';await entry.onExpired?.();
    }
    return quota;
  }
  // kind says what is being watched: 'music', or 'video' (movies, shows and live TV, the default).
  async function begin({viewer,accountKey,playbackId,kind='video',onExhausted,onExpired}) {
    if(!viewer || !accountKey)return;
    let old=viewers.get(viewer);
    if(old)await settle(old);
    // Count and claim with no await in between, so racing starts can't both fit.
    const limit=await streamLimitFor(accountKey);
    old=viewers.get(viewer);
    if (otherActiveStreams(viewer, accountKey) >= limit) {
      const error = new Error('Account stream limit reached');
      error.code = 'ACCOUNT_STREAM_LIMIT';
      throw error;
    }
    if(old?.playbackId===playbackId){old.onExhausted=onExhausted;old.onExpired=onExpired;old.kind=kind;old.expired=false;old.seenAt=now();old.chargedAt=now();old.startupUntil=now()+startupMs;old.state='paused';return;}
    if(viewers.size>=maximum && !old) {
      const stale=[...viewers].find(([,entry])=>liveUntil(entry)<now());
      if(stale)viewers.delete(stale[0]);else throw Error('Watch-time tracking capacity reached');
    }
    // Safari can send a heartbeat while /api/start is still pending.
    // Only IDs that actually owned playback can have been replaced.
    const previousIds = old ? [...old.previousIds, old.playbackId].slice(-16) : [];
    viewers.set(viewer,{accountKey,playbackId,kind,previousIds,onExhausted,onExpired,expired:false,state:'paused',chargedAt:now(),seenAt:now(),startupUntil:now()+startupMs,exhausted:false});
    return { replaced: !!old };
  }
  // What a playback turned out to be, once it has started (the media server says whether an item is music).
  function setKind(viewer,playbackId,kind) {
    const entry=viewers.get(viewer);
    if(entry && entry.playbackId===playbackId)entry.kind=kind;
  }
  // leaving: the page is going away, so nothing more is to come from this playback.
  async function heartbeat(viewer,playbackId,state,{leaving=false}={}) {
    const entry=viewers.get(viewer);
    if(!entry || entry.playbackId!==playbackId)return {stale:true,replaced:entry?.previousIds.includes(playbackId) ?? false};
    if (entry.state === 'stopped' && !entry.exhausted) {
      // Played to the end and started again from there: the same playback goes on. (It says "paused" first, while
      // it buffers. Not one whose page was left: a that arrives late must not start the clock again.)
      // Leaving is noted even so: the page stopped at its end, and then was closed.
      if (state === 'stopped' && leaving) entry.left = true;
      if (state === 'stopped' || entry.left || entry.expired) return { stale: true };
      const limit = await streamLimitFor(entry.accountKey);
      if (viewers.get(viewer) !== entry) return { stale: true, replaced: true };
      if (otherActiveStreams(viewer, entry.accountKey) >= limit) return { stale: true, replaced: true };
      entry.state = 'paused'; entry.seenAt = now(); entry.chargedAt = now();
    }
    const quota=await settle(entry);
    // From the first heartbeat on, the ordinary lease applies.
    if(!entry.exhausted && !entry.expired) {entry.state=state;if(state==='stopped' && leaving)entry.left=true;entry.seenAt=now();entry.chargedAt=now();entry.startupUntil=0;}
    return {quota,exhausted:entry.exhausted,expired:entry.expired};
  }
  async function tick() {
    // One that has ended costs nothing more to follow, and after a while is not worth remembering.
    for(const [viewer,entry] of viewers)if(over(entry) && now()-entry.seenAt>=FORGET_MS)viewers.delete(viewer);
    await Promise.all([...viewers.values()].filter(entry=>!over(entry)).map(entry=>settle(entry)));
  }
  async function stop(viewer) {
    const entry=viewers.get(viewer);if(!entry)return;
    await settle(entry);viewers.delete(viewer);
  }
  // Every screen of a session, e.g. when it signs out.
  async function stopSession(sessionId) {
    for(const viewer of [...viewers.keys()])if(inSession(viewer,sessionId))await stop(viewer);
  }
  async function close() {await tick();viewers.clear();}
  // Streams playing right now (not paused, expired or out of time), one entry
  // per viewer; only the account key is given.
  function activeStreams() {
    return [...viewers.values()]
      .filter(entry=>entry.state==='playing' && !entry.exhausted && !entry.expired && now()<=liveUntil(entry))
      .map(entry=>({accountKey:entry.accountKey}));
  }
  return {begin,setKind,heartbeat,tick,stop,stopSession,close,atStreamLimit,activeStreams};
}
