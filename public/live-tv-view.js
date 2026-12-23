import { registerTab } from '/tab-registry.js';
import { readRecentChannels } from '/live-recent.js';
import { hydrateIcons } from '/icons.js';

const style = document.createElement('style');
style.textContent = `
.liveTV button,.liveTV select,.liveTV input {font:inherit;color:#eee;background:#222;border:1px solid #555;border-radius:8px;padding:12px;min-height:48px}
.liveTV button {cursor:pointer}.liveTV button:disabled {opacity:.4;cursor:default}
.liveTools {display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:12px 0}.liveTools select {max-width:100%}
.liveRecentCarousel {margin-bottom:20px}
.liveRecent {display:flex;gap:14px;overflow-x:auto;scrollbar-width:none;scroll-snap-type:x mandatory}
.liveRecent::-webkit-scrollbar {display:none}
.liveRecent button {width:220px;min-width:220px;max-width:220px;flex-shrink:0;text-align:left;scroll-snap-align:start}
.liveTV .liveRecentCarousel .carouselBtn {width:34px;height:34px;min-height:34px;padding:0;border-radius:50%;font-size:14px;background:rgba(20,20,20,.75)}
.liveTV img {width:42px;height:32px;object-fit:contain;vertical-align:middle;margin-right:10px}
.liveTV img.logoLoading {visibility:hidden}
.liveGuide {overflow:auto;max-height:65vh;border:1px solid #333;border-radius:10px}
.liveGuideInner {min-width:700px}.liveGuideHead,.liveGuideRow {display:grid;grid-template-columns:180px 1fr}
.liveGuideRow {height:82px;overflow-anchor:none}.liveChannel {height:82px;overflow:hidden;line-height:20px!important}.liveGuideHead {height:52px;box-sizing:border-box;position:sticky;top:0;background:#191919;z-index:3;border-bottom:1px solid #555}
.liveGuideHead>strong {padding:14px}.liveTimes {display:grid;grid-template-columns:repeat(4,1fr);padding:14px 0}
.liveChannel {position:sticky;left:0;z-index:2;background:#191919!important;border-radius:0!important;border:0!important;border-bottom:1px solid #333!important;text-align:left;font-weight:600!important}
.liveSchedule {position:relative;min-height:82px;border-bottom:1px solid #333;background:repeating-linear-gradient(90deg,transparent 0,transparent calc(25% - 1px),#333 calc(25% - 1px),#333 25%)}
.liveProgram {position:absolute;top:5px;bottom:5px;overflow:hidden;text-align:left;border-color:#3a3a3a!important;border-radius:5px!important;padding:8px!important}
.liveProgram.current {background:#173b59!important;border-color:#247bb5!important}.liveProgram small {display:block;color:#bbb;margin-top:5px;white-space:nowrap}
.liveNoGuide {display:block;padding:26px 14px;color:#999}.liveTV dialog {background:#191919;color:#eee;border:1px solid #555;border-radius:12px;max-width:520px;width:90%}.liveTV dialog::backdrop {background:#000a}
.liveTV h2 {font-size:16px}.liveStatus {color:#aaa;margin:10px 0}.liveTV :focus-visible {outline:2px solid #62b1ff;outline-offset:2px}
`;
document.head.appendChild(style);
const view = document.createElement('section');
view.className = 'liveTV'; view.hidden = true;
view.innerHTML = `<h2 class="recentTitle" hidden>Recently watched</h2>
<div class="carousel liveRecentCarousel" hidden>
<button class="carouselBtn prev" type="button" aria-label="Previous recently watched channels" aria-controls="liveRecentChannels" hidden><span data-icon="chevron-left"></span></button>
<div class="liveRecent" id="liveRecentChannels"></div>
<button class="carouselBtn next" type="button" aria-label="Next recently watched channels" aria-controls="liveRecentChannels" hidden><span data-icon="chevron-right"></span></button>
</div>
<div class="liveTools"><input type="search" placeholder="Search channels…" aria-label="Search channels"><button class="retry" hidden>Retry loading</button></div>
<div class="liveTools"><button class="earlier"><span data-icon="arrow-left"></span> Earlier</button><button class="now">Now</button><button class="later">Later <span data-icon="arrow-right"></span></button><span class="liveDate"></span></div>
<p class="liveStatus" role="status"></p><div class="liveGuide"><div class="liveGuideInner"></div></div>
<p class="channelCount liveStatus"></p>
<dialog><h2></h2><p class="programTime"></p><p class="description"></p><div class="liveTools"><button class="watch">Watch live</button><button class="close">Close</button></div></dialog>`;
hydrateIcons(view);
document.getElementById('pluginTabRoot').appendChild(view);
const $ = selector => view.querySelector(selector);
let channels = [], scope = null, initialized = false, loading = false, generation = 0;
const ROW_HEIGHT = 82, HEADER_HEIGHT = 52, BUFFER = 4, WINDOW = 7200000;
let lastRange = '', pendingRows = [], activeWorkers = 0, scrollFrame = 0;
let windowStart = Math.floor(Date.now() / 1800000) * 1800000;
const guides = new Map();
const failedLogos = new Set();
let filterKey=null, filteredChannels=[];
const time = value => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
async function fetchJson(url) { const response = await fetch(url); if (!response.ok) throw Error('Request failed'); return response.json(); }
function button(text, action) { const el = document.createElement('button'); el.type = 'button'; el.textContent = text; el.onclick = action; return el; }
function play(channel) {
  const src = `/api/library/live/stream?channelId=${encodeURIComponent(channel.id)}`;
  location.href = `/canvas2?${new URLSearchParams({ live:'1', src, name:channel.name || '', tab:'live', channelId:String(channel.id) })}`;
}
function channelButton(channel) {
  const el = button(channel.number ? `${channel.number} ${channel.name}` : channel.name, () => play(channel));
  const logo = channel.logo;
  if (logo && logo.startsWith('/api/library/thumb?') && !failedLogos.has(logo)) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.className = 'logoLoading';
    img.onload = () => img.classList.remove('logoLoading');
    img.onerror = () => {
      failedLogos.add(logo);
      img.remove();
    };
    img.src = logo;
    el.prepend(img);
  }
  return el;
}
const recentRow = $('.liveRecent');
const recentPrev = $('.liveRecentCarousel .prev');
const recentNext = $('.liveRecentCarousel .next');
function updateRecentArrows() {
  const maxScroll = recentRow.scrollWidth - recentRow.clientWidth;
  recentPrev.hidden = recentRow.scrollLeft <= 4;
  recentNext.hidden = maxScroll <= 4 || recentRow.scrollLeft >= maxScroll - 4;
}
recentPrev.addEventListener('click', () => recentRow.scrollBy({left:-recentRow.clientWidth,behavior:'smooth'}));
recentNext.addEventListener('click', () => recentRow.scrollBy({left:recentRow.clientWidth,behavior:'smooth'}));
recentRow.addEventListener('scroll', updateRecentArrows, {passive:true});
window.addEventListener('resize', updateRecentArrows);
function renderRecents() {
  const ids = readRecentChannels(scope); const recent = ids.map(id => channels.find(ch => ch.id === id)).filter(Boolean);
  recentRow.replaceChildren(...recent.map(channelButton));
  $('.recentTitle').hidden = $('.liveRecentCarousel').hidden = !recent.length;
  recentRow.scrollLeft = 0;
  updateRecentArrows();
}
function showProgram(channel, program) {
  const dialog = $('dialog'); dialog.querySelector('h2').textContent = program.title || 'Untitled program';
  $('.programTime').textContent = `${channel.name} · ${new Date(program.start).toLocaleDateString()} · ${time(program.start)}–${time(program.end)}`;
  $('.description').textContent = program.description || 'No description available.';
  $('.watch').hidden = !(program.start <= Date.now() && program.end > Date.now());
  $('.watch').onclick = () => play(channel); dialog.showModal();
}
$('.close').onclick = () => $('dialog').close();
function drawSchedule(el, channel, programs, failed = false) {
  el.replaceChildren();
  const visible = programs.filter(p => p.end > windowStart && p.start < windowStart + WINDOW);
  if (!visible.length) { const text = document.createElement('span'); text.className = 'liveNoGuide'; text.textContent = failed ? 'Guide unavailable · tap channel to watch' : 'No listings for this time · tap channel to watch'; el.append(text); return; }
  for (const program of visible) {
    const start = Math.max(program.start, windowStart), end = Math.min(program.end, windowStart + WINDOW);
    const block = button(program.title || 'Untitled program', () => showProgram(channel, program)); block.className = 'liveProgram';
    block.classList.toggle('current', program.start <= Date.now() && program.end > Date.now());
    block.style.left = `${(start - windowStart) / WINDOW * 100}%`; block.style.width = `${(end - start) / WINDOW * 100}%`;
    block.title = `${program.title} · ${time(program.start)}–${time(program.end)}`;
    const label = document.createElement('small'); label.textContent = `${time(program.start)}–${time(program.end)}`; block.append(label); el.append(block);
  }
}
// One in-flight batch; a scroll replaces queued work with the latest viewport.
async function loadVisibleGuides() {
  if(activeWorkers || !pendingRows.length || view.hidden)return;
  activeWorkers=1;
  const rows=pendingRows.splice(0,48),start=windowStart,end=start+WINDOW;
  try {
    const ids=rows.map(row=>String(row.channel.id));
    let channels;
    try{channels=(await fetchJson(`/api/library/live/guide?${new URLSearchParams({ids:ids.join(','),start:String(start),end:String(end)})}`)).channels;}
    catch{channels={};}
    for(const {channel,schedule,version} of rows) {
      const id=String(channel.id),result=channels?.[id];
      const programs={items:result?.programs || [],failed:!result || !!result.unavailable,expires:Date.now()+(result&&!result.unavailable?300000:30000),start,end};
      if(guides.size>=500)guides.delete(guides.keys().next().value);
      guides.set(id,programs);
      if(version===generation)drawSchedule(schedule,channel,programs.items,programs.failed);
    }
  }finally{activeWorkers=0;loadVisibleGuides();}
}
function render(force = true) {
  if (!initialized) return; // nothing to show until the channels have loaded
  const query=$('input').value.trim().toLowerCase();
  const key=JSON.stringify([query]);
  if(key!==filterKey){filterKey=key;filteredChannels=channels.filter(ch=>!query || `${ch.number} ${ch.name}`.toLowerCase().includes(query));}
  const filtered=filteredChannels;
  const scroller=$('.liveGuide');
  const start=Math.max(0,Math.min(filtered.length,Math.floor(Math.max(0,scroller.scrollTop-HEADER_HEIGHT)/ROW_HEIGHT)-BUFFER));
  const end=Math.min(filtered.length,start+Math.ceil((scroller.clientHeight || 520)/ROW_HEIGHT)+BUFFER*2);
  const range=`${start}:${end}`;
  if (!force && range===lastRange) return;
  lastRange=range; const current=++generation;
  $('.channelCount').textContent=`${filtered.length} channels · Scroll to browse`;
  $('.liveDate').textContent=new Date(windowStart).toLocaleDateString([], {weekday:'short',month:'short',day:'numeric'});
  $('.liveStatus').textContent=query ? (filtered.length ? 'Matching channels' : 'No matching channels.') : (!filtered.length ? 'No channels.' : 'Tap a channel to watch, or a program for details.');
  const inner=$('.liveGuideInner'); const fragment=document.createDocumentFragment();
  const head=document.createElement('div');head.className='liveGuideHead';
  const title=document.createElement('strong');title.textContent='Channel';title.style.cssText='position:sticky;left:0;background:#191919';
  const times=document.createElement('div');times.className='liveTimes';
  for(let i=0;i<4;i++){const tick=document.createElement('span');tick.textContent=time(windowStart+i*1800000);times.append(tick);}
  head.append(title,times);fragment.append(head);
  const spacer=height=>{const el=document.createElement('div');el.style.height=`${height}px`;el.setAttribute('aria-hidden','true');el.style.overflowAnchor='none';return el;};
  fragment.append(spacer(start*ROW_HEIGHT));
  pendingRows=[];
  for(const channel of filtered.slice(start,end)) {
    const row=document.createElement('div');row.className='liveGuideRow';
    const name=channelButton(channel);name.className='liveChannel';
    const schedule=document.createElement('div');schedule.className='liveSchedule';
    const cached=guides.get(String(channel.id));
    if(cached && cached.expires>Date.now() && cached.start<=windowStart && cached.end>=windowStart+WINDOW) drawSchedule(schedule,channel,cached.items,cached.failed);
    else {const label=document.createElement('span');label.className='liveNoGuide';label.textContent='Loading guide…';schedule.append(label);pendingRows.push({channel,schedule,version:current});}
    row.append(name,schedule);fragment.append(row);
  }
  fragment.append(spacer((filtered.length-end)*ROW_HEIGHT));
  inner.replaceChildren(fragment);
  loadVisibleGuides();
}
function resetList() { $('.liveGuide').scrollTop=0;render(); }
$('.liveGuide').style.overflowAnchor='none';
$('.liveGuide').addEventListener('scroll',()=>{
  if(scrollFrame) return;
  scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;render(false);});
},{passive:true});
let resizeFrame=0;
window.addEventListener('resize',()=>{cancelAnimationFrame(resizeFrame);resizeFrame=requestAnimationFrame(()=>{if(initialized&&!view.hidden)render();});});
let searchTimer; $('input').oninput = () => { clearTimeout(searchTimer); searchTimer=setTimeout(() => {resetList();},200); };
$('.earlier').onclick = () => {windowStart-=WINDOW;render();}; $('.later').onclick = () => {windowStart+=WINDOW;render();};
$('.now').onclick = () => {windowStart=Math.floor(Date.now()/1800000)*1800000;guides.clear();render();};
async function onOpen() {
  view.hidden=false;
  if (loading) return;
  if (initialized) {renderRecents();render();return;}
  loading=true; $('.liveStatus').textContent='Loading channels…'; $('.retry').hidden=true;
  try {
    const [all,me] = await Promise.all([fetchJson('/api/library/live/channels'),fetchJson('/api/auth/me').catch(() => null)]);
    channels=all.channels || [];filterKey=null;scope=me?.playbackScope || null;
    initialized=true; renderRecents();render();
  } catch { $('.liveStatus').textContent='Could not load Live TV. Try again.'; $('.retry').hidden=false; }
  finally {loading=false;}
}
$('.retry').onclick=onOpen;
setInterval(() => {if (!view.hidden && initialized) render();},60000);
registerTab({id:'live',label:'Live TV',onOpen,async onSearch(query){await onOpen();if(!initialized)return;$('input').value=query;clearTimeout(searchTimer);resetList();},onClose(){view.hidden=true;generation++;pendingRows=[];clearTimeout(searchTimer);cancelAnimationFrame(scrollFrame);scrollFrame=0;}});
