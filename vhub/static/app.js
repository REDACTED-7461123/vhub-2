'use strict';
const $ = (selector) => document.querySelector(selector);
const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const state = {view:'all', folder:null, query:'', sort:'new', page:1, pages:0, items:[], current:null, next:null, status:null, request:0};
state.tagIDs = new Set();
state.tags = [];
let lastSave = 0, played = false, progressWrites = Promise.resolve();
let toastTimer, searchTimer, conversionTimer, statusBusy = false;
function toast(message) { const toastBox=$('#toast'); ([...document.querySelectorAll('dialog[open]')].at(-1) || document.body).append(toastBox); toastBox.textContent = message; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').hidden = true, 5000); }
async function api(path, method='GET', body, keepalive=false) {
  const headers = method==='GET' ? {} : {'X-VHub-Request':'1'};
  if(body!==undefined)headers['Content-Type']='application/json';
  const response = await fetch(path, {method, headers, body:JSON.stringify(body), keepalive});
  if(response.status===401){location.replace('/login'+location.hash); throw new Error('Please sign in.');}
  let data;
  try { data = await response.json(); } catch { throw new Error('The server did not return a valid response.'); }
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}
function bytes(size) { if (size < 1024) return `${size} B`; const units=['KB','MB','GB','TB']; let i=-1; do {size/=1024;i++;} while(size>=1024&&i<units.length-1); return `${size.toFixed(size>=100?0:1)} ${units[i]}`; }
function duration(value) { const n=Math.floor(value||0); return n>=3600 ? `${Math.floor(n/3600)}:${String(Math.floor(n/60)%60).padStart(2,'0')}:${String(n%60).padStart(2,'0')}` : `${Math.floor(n/60)}:${String(n%60).padStart(2,'0')}`; }
function folderLabel(path) { return path ? path.split('/').at(-1) : 'Unsorted'; }
function progressBar(video) { const p=video.progress; if (!p?.duration) return ''; const percent=Math.min(100,Math.max(0,p.position/p.duration*100)); return `<div class="progress-track"><div class="progress-fill" style="width:${percent.toFixed(1)}%"></div></div>`; }
function card(video) {
  const favorite=video.favorite;
  const quality=video.height>=2160?'4K':video.height>=1080?'1080p':video.height>=720?'720p':'';
  return `<article class="video-card"><button class="video-link" data-play="${video.id}" aria-label="Watch ${escapeHTML(video.title)}"><div class="thumbnail"><img src="/thumb/${video.id}?v=${video.signature}" alt="" loading="lazy" decoding="async">${quality?`<span class="quality">${quality}</span>`:''}<span class="duration">${video.duration?duration(video.duration):'VIDEO'}</span>${progressBar(video)}</div><div class="video-info"><h3>${escapeHTML(video.title)}</h3><div class="video-meta"><span>${escapeHTML(folderLabel(video.folder))}</span><span class="meta-dot"></span><span>${escapeHTML(bytes(video.size))}</span></div></div></button><button class="favorite-button ${favorite?'saved':''}" data-favorite="${video.id}" aria-label="${favorite?'Remove from':'Add to'} favorites" aria-pressed="${favorite}">${favorite?'♥':'♡'}</button><button class="card-tags" data-edit-tags="${video.id}" aria-label="Edit tags for ${escapeHTML(video.title)}">${video.tags.length?video.tags.map(t=>'#'+escapeHTML(t.name)).join(' · '):'+ Add tags'}</button></article>`;
}
function updateNavigation() {
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',state.view===b.dataset.view && state.folder===null));
  document.querySelectorAll('[data-folder]').forEach(b=>b.classList.toggle('active',state.folder===b.dataset.folder));
  document.querySelectorAll('[data-all]').forEach(b=>b.classList.toggle('active',state.folder===null));
  const label=state.folder!==null?folderLabel(state.folder):({all:'All videos',continue:'Continue watching',history:'Watch history',favorites:'Favorites'}[state.view]);
  $('#breadcrumb').textContent=label;
  $('#grid-title').textContent=state.query?'Search results':state.folder!==null?folderLabel(state.folder):({all:'Explore your library',continue:'Your next chapter',history:'Recently watched',favorites:'The ones worth keeping'}[state.view]);
  if(state.view==='all'&&state.folder===null) $('#page-title').innerHTML='A little less online.<br>A lot more to watch.';
  else $('#page-title').textContent=label;
  $('#page-description').textContent=state.folder!==null?`A collection from ${state.folder || 'the root of your video folder'}.`:({all:'Everything you saved, all in one place. Make yourself at home.',continue:'Good stories are worth coming back to. Pick up where you left off.',favorites:'Your own shortlist, ready on every device.',history:'Everything you’ve played, including finished videos.'}[state.view]);
}
async function loadVideos(append=false) {
  const requestID=++state.request;
  updateNavigation();
  if(!append) {state.page=1;$('#video-grid').innerHTML='<div class="loading">Finding something good to watch…</div>';}
  $('#empty-state').hidden=true;$('#load-row').hidden=true;
  const params=new URLSearchParams({q:state.query,sort:state.sort,page:state.page,limit:24});
  if(state.folder!==null)params.set('folder',state.folder);
  params.set('view',state.view);
  if(state.sort==='shuffle')params.set('seed',state.seed);
  for(const id of state.tagIDs)params.append('tag',id);
  try {
    const data=await api(`/api/videos?${params}`);
    if(requestID!==state.request)return;
    state.items=append?[...state.items,...data.items]:data.items;state.pages=data.pages;
    $('#video-grid').innerHTML=state.items.map(card).join('');
    $('#result-count').textContent=`${data.total.toLocaleString()} ${data.total===1?'video':'videos'}`;
    $('#load-row').hidden=state.page>=data.pages;
    $('#empty-state').hidden=state.items.length>0;
    const noMatch=state.query||state.folder!==null||state.tagIDs.size>0;
    $('#empty-title').textContent=noMatch?'Nothing here just yet':state.view==='favorites'?'Keep your favorites close':state.view==='continue'?'A fresh start':'Your next watch starts here';
    $('#empty-description').textContent=noMatch?'Try a different search, collection, or tag selection.':state.view==='favorites'?'Tap the heart on a video to save it here.':['continue','history'].includes(state.view)?'Start watching a video and your progress will appear here.':'Connect your video folder, then scan the library. New videos will appear automatically.';
    $('#empty-scan').hidden=state.view!=='all'||Boolean(noMatch);
  } catch(error) {if(requestID!==state.request)return;$('#video-grid').innerHTML='';$('#empty-state').hidden=false;$('#empty-title').textContent='Can’t reach your library';$('#empty-description').textContent=error.message;$('#empty-scan').hidden=false;}
  loadContinue();
}
async function loadContinue() {
  const visible=state.view==='all'&&state.folder===null&&!state.query&&!state.tagIDs.size;
  const requestID=state.request;
  if(!visible){$('#continue-section').hidden=true;return;}
  try {
    const data=await api('/api/videos?view=continue&limit=3');
    if(requestID!==state.request)return;
    $('#continue-grid').innerHTML=data.items.map(v=>`<button class="continue-card" data-play="${v.id}"><div class="continue-thumb"><img src="/thumb/${v.id}?v=${v.signature}" alt="">${progressBar(v)}</div><div class="continue-copy"><strong>${escapeHTML(v.title)}</strong><p>${Math.max(1,Math.ceil((v.progress.duration-v.progress.position)/60))} min left · Continue →</p></div></button>`).join('');
    $('#continue-section').hidden=data.items.length===0;
  } catch {$('#continue-section').hidden=true;}
}
function chooseView(view,folder=null) {state.view=view;state.folder=folder;state.sort=['history','continue'].includes(view)?'watched':state.sort==='watched'?'new':state.sort;$('#sort').value=state.sort;$('#sort option[value=watched]').hidden=!['history','continue'].includes(view);state.query='';$('#search').value='';loadVideos();}
async function refreshStatus() {
  if(statusBusy)return;
  statusBusy=true;
  try {
    const data=await api('/api/status'), previous=state.status;state.status=data;
    $('#total-videos').textContent=data.count.toLocaleString();$('#nav-count').textContent=data.count.toLocaleString();$('#total-size').textContent=bytes(data.bytes);$('#total-hours').textContent=`${Math.round(data.duration/3600).toLocaleString()} hours`;
    $('#server-detail').textContent=data.scan.error?'Storage needs attention':data.scan.scanning?'Preparing your library':`${data.count.toLocaleString()} videos, ready when you are`;
    const banner=$('#scan-banner');banner.hidden=!data.scan.scanning&&!data.scan.error;banner.classList.toggle('error',Boolean(data.scan.error));
    banner.textContent=data.scan.error||`Scanning · ${data.scan.phase} · ${data.scan.discovered.toLocaleString()} files found${data.scan.processed?` · ${data.scan.processed.toLocaleString()} previews checked`:''}`;
    $('#folder-count').textContent=data.folders.length;
    const foldersChanged=!previous||JSON.stringify(previous.folders)!==JSON.stringify(data.folders);
    if(foldersChanged){
      $('#folder-nav').innerHTML=data.folders.map(f=>`<button class="folder-button" data-folder="${escapeHTML(f.folder)}" title="${escapeHTML(f.folder||'Unsorted')}"><span class="folder-icon">▱</span><span class="folder-name">${escapeHTML(folderLabel(f.folder))}</span><span class="folder-number">${f.count}</span></button>`).join('');
      $('#filter-chips').innerHTML='<button class="chip" data-all>All videos</button>'+data.folders.slice(0,8).map(f=>`<button class="chip" data-folder="${escapeHTML(f.folder)}">${escapeHTML(folderLabel(f.folder))}</button>`).join('');
      updateNavigation();
    }
    $('#cache-usage').textContent=`${bytes(data.cache_bytes)} used of ${bytes(data.cache_limit)}. Originals are never removed.`;
    $('#queue-list').innerHTML=data.jobs.map(j=>`<div class="queue-item">${escapeHTML(j.title)} · ${j.state==='queued'?'Queued':`${Math.round(j.progress)}% converted`}</div>`).join('');
    $('#scan-button').disabled=data.scan.scanning;$('#scan-button').textContent=data.scan.scanning?'Scanning…':'Scan now';
    if(previous && ((previous.scan.scanning&&!data.scan.scanning)||(!previous.count&&data.count))&&!$('#player-dialog').open) loadVideos();
  } catch {$('#server-detail').textContent='Server is unavailable';$('#scan-banner').hidden=false;$('#scan-banner').classList.add('error');$('#scan-banner').textContent='Connection lost. Check that your Ubuntu server is running.';}
  finally {statusBusy=false;}
}
async function toggleFavorite(id) {
  const video=state.current?.id===id?state.current:state.items.find(v=>v.id===id);
  if(!video)return;
  const favorite=!video.favorite;
  try {
    await api(`/api/videos/${id}/favorite`,favorite?'PUT':'DELETE');
    for(const item of [...state.items,state.current])if(item?.id===id)item.favorite=favorite;
    for(const button of document.querySelectorAll(`[data-favorite="${id}"]`)){
      button.classList.toggle('saved',favorite);
      button.textContent=favorite?'♥':'♡';
      button.setAttribute('aria-pressed',String(favorite));
      button.setAttribute('aria-label',favorite?'Remove from favorites':'Add to favorites');
    }
    updatePlayerFavorite();
    if(state.view==='favorites')loadVideos();
  } catch(error){toast(error.message);}
}
function updatePlayerFavorite() {if(state.current)$('#player-favorite').textContent=state.current.favorite?'♥ Saved':'♡ Favorite';}
function saveProgress(force=false) {
  const player=$('#player'), video=state.current;
  if(!video||!played||!Number.isFinite(player.duration)||player.duration<=0)return;
  if(!force&&Date.now()-lastSave<5000)return;
  const position=Math.min(player.currentTime,player.duration);
  const progress={position, duration:player.duration, finished:player.ended||position/player.duration>.97};
  if(video.progress?.position===position && Boolean(video.progress.finished)===progress.finished)return;
  video.progress=progress;lastSave=Date.now();
  progressWrites=progressWrites.then(()=>api(`/api/videos/${video.id}/progress`,'PUT',progress,true)).catch(error=>toast(error.message));
}
function updateConversion(video) {
  const c=video.conversion;
  const ready=c.state==='ready',working=['queued','running'].includes(c.state);
  $('#playback-mode').querySelector('[value="compatible"]').disabled=!ready;
  $('#convert-button').disabled=ready||working;
  $('#convert-button').textContent=ready?'Compatible copy ready':working?'Conversion in progress…':'Create compatible copy';
  $('#convert-status').textContent=c.state==='queued'?'Waiting in queue':c.state==='running'?`${Math.round(c.progress)}% converted`:c.state==='ready'?'Select “Compatible copy” to watch':c.state==='failed'?c.error:'';
}
function setSource(version, position=null) {
  const video=state.current,player=$('#player');if(!video)return;
  const start=position ?? (player.currentTime||video.progress?.position||0);
  played=false;lastSave=0;player.pause();player.replaceChildren();
  player.src=`/media/${video.id}${version==='compatible'?'?version=compatible':''}`;
  player.poster=`/thumb/${video.id}?v=${video.signature}`;
  for(const sub of video.subtitles){const track=document.createElement('track');track.kind='subtitles';track.label=sub.label;track.src=`/subtitles/${video.id}?${new URLSearchParams({file:sub.file})}`;player.append(track);}
  $('#player-notice').hidden=true;
  player.onloadedmetadata=()=>{if(start>5&&start<player.duration-5)player.currentTime=start;};
  player.load();
}
async function openVideo(id) {
  if(state.current?.id===id&&$('#player-dialog').open)return;
  saveProgress(true);$('#player').pause();
  clearInterval(conversionTimer);
  const token=id;state.opening=token;
  try {
    await progressWrites;
    const video=await api(`/api/videos/${id}`);if(state.opening!==token)return;
    state.current=video;
    $('#player-title').textContent=video.title;$('#player-meta').textContent=`${video.folder||'Unsorted'} · ${duration(video.duration)} · ${bytes(video.size)}${video.width?` · ${video.width} × ${video.height}`:''}${video.codec?` · ${video.codec.toUpperCase()}`:''}`;
    $('#playback-mode').value=video.conversion.state==='ready'?'compatible':'original';
    updateConversion(video);updatePlayerFavorite();setSource($('#playback-mode').value,video.progress?.finished?0:(video.progress?.position||0));
    if(!$('#player-dialog').open)$('#player-dialog').showModal();
    history.replaceState(null,'',`#watch=${id}`);
    if(video.error){$('#player-notice').textContent=video.error;$('#player-notice').hidden=false;}
    $('#next-row').hidden=true;state.next=null;
    const collection=await api(`/api/videos/${id}/next`);
    if(state.current?.id!==id)return;
    const next=collection.item;
    if(next){state.next=next;$('#next-title').textContent=next.title;$('#next-row').hidden=false;}
    conversionTimer=setInterval(refreshCurrent,3000);
  } catch(error){toast(error.message);}
}
async function refreshCurrent(){const id=state.current?.id;if(!id||document.hidden)return;try{const data=await api(`/api/videos/${id}`);if(state.current?.id!==id)return;state.current.conversion=data.conversion;updateConversion(data);}catch{}}
async function closePlayer(){saveProgress(true);played=false;$('#player').pause();$('#player').removeAttribute('src');$('#player').replaceChildren();$('#player').load();$('#player').onloadedmetadata=null;state.current=null;state.opening=null;clearInterval(conversionTimer);history.replaceState(null,'',location.pathname+location.search);await progressWrites;loadVideos();}
async function scan(){try{await api('/api/scan','POST');toast('Library scan requested.');setTimeout(refreshStatus,600);}catch(error){toast(error.message);}}

document.addEventListener('click',event=>{
  const target=event.target.closest('button');if(!target)return;
  if(target.dataset.play)openVideo(target.dataset.play);
  if(target.dataset.favorite)toggleFavorite(target.dataset.favorite);
  if(target.dataset.view)chooseView(target.dataset.view);
  if(target.hasAttribute('data-folder'))chooseView('all',target.dataset.folder);
  if(target.hasAttribute('data-all'))chooseView('all');
});
$('#search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{state.query=$('#search').value.trim();loadVideos();},250);});
$('#search-form').addEventListener('submit',event=>{event.preventDefault();clearTimeout(searchTimer);state.query=$('#search').value.trim();loadVideos();});
$('#sort').addEventListener('change',()=>{state.sort=$('#sort').value;loadVideos();});
$('#shuffle').addEventListener('click',()=>{state.seed=Array.from(crypto.getRandomValues(new Uint32Array(2)),n=>n.toString(16).padStart(8,'0')).join(''); state.sort='shuffle';$('#sort').value='shuffle';loadVideos();});
$('#load-more').addEventListener('click',()=>{state.page++;loadVideos(true);});
$('#see-continue').addEventListener('click',()=>chooseView('continue'));
$('#settings-open').addEventListener('click',()=>{$('#settings-dialog').showModal();refreshStatus();});
$('#settings-close').addEventListener('click',()=>$('#settings-dialog').close());
$('#player-close').addEventListener('click',()=>$('#player-dialog').close());
$('#player-dialog').addEventListener('close',closePlayer);
$('#player-favorite').addEventListener('click',()=>{if(state.current)toggleFavorite(state.current.id);});
$('#player').addEventListener('playing',()=>{played=true;saveProgress(true);});
$('#player').addEventListener('timeupdate',()=>saveProgress());
$('#player').addEventListener('pause',()=>saveProgress(true));
$('#player').addEventListener('ended',()=>saveProgress(true));
$('#player').addEventListener('error',()=>{if(state.current){$('#player-notice').textContent='Playback could not start. Check the NAS connection, or create and select a compatible copy for this browser.';$('#player-notice').hidden=false;}});
$('#playback-mode').addEventListener('change',()=>{saveProgress(true);setSource($('#playback-mode').value);});
$('#convert-button').addEventListener('click',async()=>{if(!state.current)return;$('#convert-button').disabled=true;try{await api(`/api/videos/${state.current.id}/convert`,'POST');await refreshCurrent();refreshStatus();}catch(error){toast(error.message);$('#convert-button').disabled=false;}});
$('#play-next').addEventListener('click',()=>{if(state.next)openVideo(state.next.id);});
$('#scan-button').addEventListener('click',scan);$('#empty-scan').addEventListener('click',scan);
$('#clear-cache').addEventListener('click',async()=>{if(!confirm('Delete all compatible copies? Original NAS videos and thumbnails will stay. Active playback of a compatible copy may stop.'))return;try{await api('/api/cache','DELETE');toast('Compatible copies cleared.');refreshStatus();refreshCurrent();}catch(error){toast(error.message);}});
$('#clear-history').addEventListener('click',async()=>{
  if(!confirm('Clear watch history and resume positions on all devices? This cannot be undone.'))return;
  try {await progressWrites;await api('/api/history','DELETE');await loadVideos();toast('Watch history cleared.');}catch(error){toast(error.message);}
});
$('#clear-favorites').addEventListener('click',async()=>{
  if(!confirm('Remove all favorites from the admin account? Watch history and tags will stay.'))return;
  try {await api('/api/favorites','DELETE');await loadVideos();toast('Favorites cleared.');}catch(error){toast(error.message);}
});
$('#logout').addEventListener('click',async()=>{try{await progressWrites;await api('/api/logout','POST');location.replace('/login');}catch(error){toast(error.message);}});
try {$('#legacy-row').hidden=!localStorage.getItem('vhub-v1');}catch{}
$('#import-browser').addEventListener('click',async()=>{
  try{await api('/api/import-browser','POST',JSON.parse(localStorage.getItem('vhub-v1')));localStorage.removeItem('vhub-v1');$('#legacy-row').hidden=true;await loadVideos();toast('Browser data imported.');}catch(error){toast(error.message);}
});
document.addEventListener('keydown',event=>{if(event.key==='/'&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)&&!document.querySelector('dialog[open]')){event.preventDefault();$('#search').focus();}});
document.addEventListener('visibilitychange',()=>{if(document.hidden)saveProgress(true);else refreshStatus();});
window.addEventListener('pagehide',()=>saveProgress(true));
window.addEventListener('hashchange',()=>{const match=location.hash.match(/^#watch=([a-f0-9]{24})$/);if(match)openVideo(match[1]);else if($('#player-dialog').open)$('#player-dialog').close();});
refreshStatus();loadVideos();setInterval(()=>{if(!document.hidden)refreshStatus();},5000);
const initialVideo=location.hash.match(/^#watch=([a-f0-9]{24})$/);if(initialVideo)openVideo(initialVideo[1]);
