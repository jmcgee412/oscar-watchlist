/* Oscar Watchlist PWA — no backend, no external libraries. */
'use strict';

const STORAGE_KEY = 'oscar-watchlist-2027-v1';
const FILTERS = new Set(['all', 'unwatched', 'watched', 'available']);
const el = id => document.getElementById(id);
const $list = el('movieList');
const $overlay = el('overlay');
const $modal = el('modal');
let toastTimer;
let editCategories = null;
let drag = null;
let pendingBackup = null;
let pendingFilmImport = null;
let pendingBulkImport = null;
let readyBulkShare = null;
let beforeInstall = null;

const ICONS = {
  dots: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v16M16 4v16M4 8h16M4 16h16"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 11 7-11 7V5Z"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a3 3 0 1 0-3-3 3 3 0 0 0 3 3ZM6 15a3 3 0 1 0-3-3 3 3 0 0 0 3 3Zm12 7a3 3 0 1 0-3-3 3 3 0 0 0 3 3ZM8.7 10.7l6.5-4M8.7 13.3l6.5 4"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l12-12-4-4L4 16v4ZM14 6l4 4"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19"/></svg>'
};

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function clone(obj) { return JSON.parse(JSON.stringify(obj)); }
function makeId() { return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function slug(s) { return String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60); }
function normTitle(s) { return String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,''); }
function defaultState() {
  const movies = clone(SEED_MOVIES);
  const categories = clone(DEFAULT_CATEGORIES);
  const all = movies.map(m => m.id);
  const rankings = {all};
  for (const c of categories) rankings[c.id] = all.filter(id => movies.find(m => m.id === id).nominations[c.id] !== undefined);
  return {version:1, movies, categories, rankings, lastBulkAppliedAt:null, preferences:{category:'all', filter:'all', showSynopsis:true}};
}
function normalizeMovie(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.title !== 'string') throw Error('Invalid movie record.');
  const title = raw.title.trim().slice(0,150);
  if (!title || !raw.id.trim()) throw Error('Movie title and ID are required.');
  const noms = {};
  if (raw.nominations && typeof raw.nominations === 'object' && !Array.isArray(raw.nominations)) {
    for (const [id, names] of Object.entries(raw.nominations)) {
      if (!/^[a-z0-9-]{1,80}$/.test(id) || !Array.isArray(names)) continue;
      noms[id] = names.slice(0,10).filter(n => typeof n === 'string').map(n => n.trim().slice(0,120)).filter(Boolean);
    }
  }
  const year = raw.year === null || raw.year === undefined || raw.year === '' ? null : Number(raw.year);
  const rating = raw.rating === null || raw.rating === undefined || raw.rating === '' ? null : Number(raw.rating);
  return {
    id:raw.id.slice(0,120), title,
    year:Number.isInteger(year) && year >= 1880 && year <= 2100 ? year : null,
    rating:Number.isFinite(rating) && rating >= 0 && rating <= 10 ? rating : null,
    available:raw.available === true,
    availabilityDetails:String(raw.availabilityDetails ?? '').slice(0,240),
    watched:raw.watched === true,
    synopsis:String(raw.synopsis ?? '').slice(0,400),
    nominations:noms
  };
}
function restoreState(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1 || !Array.isArray(raw.movies) || !Array.isArray(raw.categories)) throw Error('Unsupported or invalid backup format.');
  if (raw.movies.length > 4000 || raw.categories.length > 100) throw Error('Backup is too large.');
  const categories = raw.categories.map(c => {
    if (!c || typeof c.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(c.id) || typeof c.label !== 'string' || !c.label.trim()) throw Error('Invalid category.');
    return {id:c.id, label:c.label.trim().slice(0,80), people:c.people === true};
  });
  if (new Set(categories.map(c=>c.id)).size !== categories.length) throw Error('Duplicate category IDs.');
  const movies = raw.movies.map(normalizeMovie);
  if (new Set(movies.map(m=>m.id)).size !== movies.length) throw Error('Duplicate movie IDs.');
  for (const movie of movies) for (const id of Object.keys(movie.nominations)) if (!categories.some(c=>c.id===id)) delete movie.nominations[id];
  const preferences = raw.preferences && typeof raw.preferences === 'object' ? raw.preferences : {};
  const state = {version:1,movies,categories,rankings:raw.rankings && typeof raw.rankings==='object'?raw.rankings:{},
    lastBulkAppliedAt:typeof raw.lastBulkAppliedAt==='string' && !Number.isNaN(Date.parse(raw.lastBulkAppliedAt)) ? raw.lastBulkAppliedAt : null,
    preferences:{
    category:preferences.category==='all'||categories.some(c=>c.id===preferences.category)?preferences.category:'all',
    filter:FILTERS.has(preferences.filter)?preferences.filter:'all',
    showSynopsis:preferences.showSynopsis !== false
  }};
  repairRankings(state);
  return state;
}
function repairRankings(s) {
  const byId = new Map(s.movies.map(m=>[m.id,m]));
  const existing = s.rankings || {};
  const expectedAll = s.movies.map(m=>m.id);
  const cleanOrder = (source, expected) => {
    const allowed=new Set(expected), used=new Set(), result=[];
    for (const id of Array.isArray(source)?source:[]) if (typeof id==='string'&&allowed.has(id)&&!used.has(id)){used.add(id);result.push(id);}
    for (const id of expected) if(!used.has(id)){used.add(id);result.push(id);}
    return result;
  };
  const all = cleanOrder(existing.all, expectedAll);
  const rankings = {all};
  for (const c of s.categories) {
    const expected=all.filter(id=>Object.prototype.hasOwnProperty.call(byId.get(id).nominations,c.id));
    rankings[c.id]=cleanOrder(existing[c.id],expected);
  }
  s.rankings=rankings;
}
let startupWarning = '';
let isFirstLaunch = false;
function readState() {
  try { const raw=localStorage.getItem(STORAGE_KEY); if(!raw){isFirstLaunch=true;return defaultState();} return restoreState(JSON.parse(raw)); }
  catch(e) { startupWarning='Stored data could not be read. Import a backup before making changes if you need to recover it.'; return defaultState(); }
}
let state=readState();
function save() {
  try { localStorage.setItem(STORAGE_KEY,JSON.stringify(state)); return true; }
  catch(e){toast('Could not save local data. Check device storage.');return false;}
}
function toast(message) {
  const t=el('toast');t.textContent=message;t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{t.hidden=true;},3500);
}
function findMovie(id){return state.movies.find(m=>m.id===id);}
function currentOrder(){return state.rankings[state.preferences.category]||state.rankings.all;}
function selectedCategory(){return state.categories.find(c=>c.id===state.preferences.category);}
function filteredIds(){return currentOrder().filter(id=>{const m=findMovie(id);if(!m)return false;switch(state.preferences.filter){case 'watched':return m.watched;case 'unwatched':return !m.watched;case 'available':return !m.watched&&m.available;default:return true;}});}
function rankLabel(rank){return String(rank+1).padStart(2,'0');}
function isReorderable(){return state.preferences.filter==='all';}
function renderCategoryOptions() {
  const sel=el('categorySelect');sel.innerHTML='<option value="all">All Movies</option>'+state.categories.map(c=>`<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('');
  sel.value=state.preferences.category;
}
function cardHTML(movie, rank, totalInCategory) {
  const canMove=isReorderable();
  const awards=state.categories.filter(c=>Object.prototype.hasOwnProperty.call(movie.nominations,c.id));
  const awardsMarkup=awards.length?awards.map(c=>`<span class="award-chip"><span>${esc(c.label)}</span>${movie.nominations[c.id].length?`<span class="person-name">${esc(movie.nominations[c.id].join(', '))}</span>`:''}</span>`).join(''):'<span class="uncategorized">No categories selected</span>';
  const status=movie.available?'Available':'Not Available';
  return `<article class="movie-card${movie.watched?' watched':''}" data-id="${esc(movie.id)}" aria-label="Rank ${rank+1}: ${esc(movie.title)}">
    <div class="rank-rail"><span class="rank-number">${rankLabel(rank)}</span>
      <button class="drag-handle" aria-label="Drag to reorder ${esc(movie.title)}" title="Drag to reorder" ${canMove?'':'disabled'}>${ICONS.dots}</button>
      <div class="rank-stepper">
        <button data-action="move-up" data-id="${esc(movie.id)}" title="Move up" aria-label="Move ${esc(movie.title)} up" ${canMove&&rank>0?'':'disabled'}>${ICONS.up}</button>
        <button data-action="move-down" data-id="${esc(movie.id)}" title="Move down" aria-label="Move ${esc(movie.title)} down" ${canMove&&rank<totalInCategory-1?'':'disabled'}>${ICONS.down}</button>
      </div>
    </div>
    <div class="movie-content">
      <div class="movie-heading"><h2 class="movie-title">${esc(movie.title)}${movie.year?`<span class="movie-year">(${movie.year})</span>`:''}</h2><span class="rating"><span class="star">★</span>${movie.rating===null?'IMDb —':`IMDb ${movie.rating.toFixed(1)}`}</span></div>
      <div class="availability"><strong class="${movie.available?'available':'unavailable'}">${status}</strong>${movie.availabilityDetails?`<span class="availability-detail">(${esc(movie.availabilityDetails)})</span>`:''}</div>
      <div class="awards">${awardsMarkup}</div>
      ${state.preferences.showSynopsis&&movie.synopsis?`<p class="synopsis">${esc(movie.synopsis)}</p>`:''}
      <div class="card-actions">
        <label class="watched-check"><input type="checkbox" data-watched="${esc(movie.id)}" ${movie.watched?'checked':''} aria-label="Mark ${esc(movie.title)} watched"><span>${movie.watched?'Watched':'Watched?'}</span></label>
        <button class="action-btn trailer" data-action="trailer" data-id="${esc(movie.id)}" title="Watch trailer">${ICONS.play}Trailer</button>
        <button class="action-btn" data-action="share" data-id="${esc(movie.id)}" title="Share movie">${ICONS.share}Share</button>
        <button class="action-btn icon-only" data-action="edit" data-id="${esc(movie.id)}" aria-label="Edit ${esc(movie.title)}" title="Edit movie">${ICONS.edit}</button>
      </div>
    </div>
  </article>`;
}
function render(){
  const total=state.movies.length, watched=state.movies.filter(m=>m.watched).length;
  el('totalCount').textContent=total;el('remainingCount').textContent=total-watched;el('watchedCount').textContent=watched;
  el('progressFill').style.width=(total?100*watched/total:0)+'%';
  el('categorySelect').value=state.preferences.category;
  el('filters').querySelectorAll('[data-filter]').forEach(b=>{const active=b.dataset.filter===state.preferences.filter;b.classList.toggle('active',active);b.setAttribute('aria-pressed',active?'true':'false');});
  const ids=filteredIds(), order=currentOrder(), cat=selectedCategory();
  const filterText={all:'',unwatched:' · Unwatched',watched:' · Watched',available:' · Available now'}[state.preferences.filter];
  el('listContext').textContent=`${ids.length} ${ids.length===1?'film':'films'} · ${cat?cat.label:'All Movies'}${filterText}`;
  el('orderHint').innerHTML=isReorderable()?'Drag <span aria-hidden="true">⠿</span> to rank':'Rank order preserved';
  $list.innerHTML=ids.length?ids.map(id=>cardHTML(findMovie(id),order.indexOf(id),order.length)).join(''):
    `<div class="empty-state"><div class="empty-icon">✦</div><h2>No films to show</h2><p>Try another category or viewing filter.</p></div>`;
}
function updateAndRender(){repairRankings(state);save();render();}
function moveRank(id, delta){
  if(!isReorderable())return;
  const order=currentOrder(),idx=order.indexOf(id),next=idx+delta;
  if(idx<0||next<0||next>=order.length)return;
  [order[idx],order[next]]=[order[next],order[idx]];save();render();
}
function setWatched(id,flag){const m=findMovie(id);if(!m)return;m.watched=flag;save();render();}

function showModal(contents,focusSelector){
  $modal.innerHTML=contents;$overlay.hidden=false;document.body.style.overflow='hidden';
  requestAnimationFrame(()=>{($modal.querySelector(focusSelector||'button, input, select, textarea')||$modal).focus();});
}
function closeModal(){
  $overlay.hidden=true;$modal.innerHTML='';document.body.style.overflow='';editCategories=null;pendingBackup=null;pendingFilmImport=null;pendingBulkImport=null;readyBulkShare=null;
}
function modalHead(title){return `<div class="modal-header"><h2 id="modalTitle">${title}</h2><button class="form-close" data-modal-close aria-label="Close">${ICONS.close}</button></div>`;}
function categoryRow(c,selected,names=[]){
  return `<div class="category-edit-row${selected?' selected':''}" data-cat-row="${esc(c.id)}"><label class="category-check"><input type="checkbox" data-category-check="${esc(c.id)}" ${selected?'checked':''}><span>${esc(c.label)}</span></label>${c.people?`<input class="form-input nominee-edit" data-nominees="${esc(c.id)}" value="${esc(names.join(', '))}" placeholder="Names, separated by commas" maxlength="500" aria-label="Names for ${esc(c.label)}">`:''}</div>`;
}
function editMovie(id=null) {
  const existing=id?findMovie(id):null;if(id&&!existing)return;
  editCategories=clone(state.categories);
  const m=existing||{title:'',year:null,rating:null,available:false,availabilityDetails:'',synopsis:'',nominations:{}};
  showModal(`${modalHead(existing?'Edit <em>Movie</em>':'Add <em>Movie</em>')}
    <form id="movieForm" novalidate>
      <div class="form-field"><label class="modal-label" for="movieTitle">MOVIE TITLE *</label><input class="form-input" id="movieTitle" name="title" maxlength="150" required value="${esc(m.title)}" placeholder="Movie title"></div>
      <div class="form-grid">
        <div class="form-field"><label class="modal-label" for="movieYear">RELEASE YEAR</label><input class="form-input" id="movieYear" name="year" type="number" min="1880" max="2100" value="${m.year??''}" placeholder="Optional"></div>
        <div class="form-field"><label class="modal-label" for="movieRating">IMDB SCORE</label><input class="form-input" id="movieRating" name="rating" type="number" min="0" max="10" step="0.1" value="${m.rating??''}" placeholder="0.0–10.0"></div>
      </div>
      <div class="form-grid">
        <div class="form-field"><label class="modal-label" for="movieAvailable">AVAILABILITY</label><select class="form-input" id="movieAvailable" name="available"><option value="false" ${!m.available?'selected':''}>Not Available</option><option value="true" ${m.available?'selected':''}>Available</option></select></div>
        <div class="form-field"><label class="modal-label" for="movieDetails">DETAILS</label><input class="form-input" id="movieDetails" name="availabilityDetails" maxlength="240" value="${esc(m.availabilityDetails)}" placeholder="Netflix, Theaters, etc."></div>
      </div>
      <div class="form-field"><label class="modal-label" for="movieSynopsis">ONE-LINE SYNOPSIS (OPTIONAL)</label><textarea class="form-input" id="movieSynopsis" name="synopsis" rows="2" maxlength="400" placeholder="A quick reminder of what the film is about">${esc(m.synopsis)}</textarea><p class="form-help">Can be shown or hidden on cards from Settings.</p></div>
      <div class="form-field"><label class="modal-label">AWARD CATEGORIES & PEOPLE</label><div id="editorCategories" class="category-editor">${editCategories.map(c=>categoryRow(c,Object.prototype.hasOwnProperty.call(m.nominations,c.id),m.nominations[c.id]||[])).join('')}</div>
        <div class="inline-add"><input class="form-input" id="newCategoryName" maxlength="80" placeholder="New category name (optional)" aria-label="New category name"><button class="secondary-btn" type="button" id="newCategoryBtn">+ Category</button></div>
        <label class="form-help category-people-check"><input type="checkbox" id="newCategoryPeople"> This category includes person names</label>
      </div>
      <div class="modal-actions">${existing?`<button class="danger-btn" type="button" id="deleteMovieBtn" data-id="${esc(existing.id)}">Delete</button>`:''}<button type="button" class="secondary-btn" data-modal-close>Cancel</button><button type="submit" class="primary-btn">${existing?'Save Changes':'Add Movie'}</button></div>
    </form>`, '#movieTitle');
  el('movieForm').dataset.editId=id||'';
}
function addCustomCategory(){
  const input=el('newCategoryName'),label=input.value.trim();
  if(!label){input.focus();return;}
  if(editCategories.some(c=>c.label.toLowerCase()===label.toLowerCase())){toast('That category already exists.');return;}
  let id='custom-'+(slug(label)||'category');
  let suffix=2;while(editCategories.some(c=>c.id===id))id='custom-'+slug(label)+'-'+suffix++;
  const c={id,label:label.slice(0,80),people:el('newCategoryPeople')?.checked===true};editCategories.push(c);
  el('editorCategories').insertAdjacentHTML('beforeend',categoryRow(c,true,[]));input.value='';el('newCategoryPeople').checked=false;toast('Category will be added when you save this movie.');
}
function saveMovieForm(form){
  const title=el('movieTitle').value.trim();if(!title){toast('Enter a movie title.');el('movieTitle').focus();return;}
  const yearRaw=el('movieYear').value.trim(),ratingRaw=el('movieRating').value.trim();
  const year=yearRaw?Number(yearRaw):null,rating=ratingRaw?Number(ratingRaw):null;
  if(year!==null&&(!Number.isInteger(year)||year<1880||year>2100)){toast('Enter a valid release year.');return;}
  if(rating!==null&&(!Number.isFinite(rating)||rating<0||rating>10)){toast('IMDb rating must be between 0 and 10.');return;}
  const existingId=form.dataset.editId, existing=existingId?findMovie(existingId):null;
  const duplicate=state.movies.find(m=>m.id!==existingId&&normTitle(m.title)===normTitle(title)&&(m.year===year||m.year===null||year===null));
  if(duplicate){toast('That movie already appears to be on your list.');return;}
  const nominations={};
  for (const c of editCategories){
    const checkbox=$modal.querySelector(`[data-category-check="${c.id}"]`);
    if(!checkbox?.checked)continue;
    const nomineeInput=$modal.querySelector(`[data-nominees="${c.id}"]`);
    nominations[c.id]=c.people&&nomineeInput?nomineeInput.value.split(/[,\n]/).map(x=>x.trim().slice(0,120)).filter(Boolean).slice(0,10):[];
  }
  const movie={id:existing?existing.id:makeId(),title,year,rating,available:el('movieAvailable').value==='true',availabilityDetails:el('movieDetails').value.trim(),watched:existing?existing.watched:false,synopsis:el('movieSynopsis').value.trim(),nominations};
  state.categories=clone(editCategories);
  if(existing){state.movies[state.movies.indexOf(existing)]=movie;}else{state.movies.push(movie);}
  updateAndRender();renderCategoryOptions();closeModal();toast(existing?'Movie updated.':'Movie added to your watchlist.');
}
function deleteMovie(id){
  const m=findMovie(id);if(!m)return;
  if(!confirm(`Delete “${m.title}” from your watchlist? This cannot be undone unless you have a backup.`))return;
  state.movies=state.movies.filter(m=>m.id!==id);updateAndRender();closeModal();toast('Movie deleted.');
}
function trailerUrl(movie){return 'https://www.youtube.com/results?search_query='+encodeURIComponent(`${movie.title} ${movie.year||''} official trailer`.replace(/\s+/g,' ').trim());}
function packShare(movie){
  return {v:1,title:movie.title,year:movie.year,rating:movie.rating,available:movie.available,availabilityDetails:movie.availabilityDetails,synopsis:movie.synopsis,
    categories:Object.entries(movie.nominations).map(([id,names])=>{const cat=state.categories.find(c=>c.id===id);return {id,label:cat?.label||id,people:cat?.people||false,names};})};
}
function encodePayload(payload){const binary=Array.from(new TextEncoder().encode(JSON.stringify(payload)),b=>String.fromCharCode(b)).join('');return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function decodePayload(code){if(code.length>8000)throw Error('Shared link is too large.');const base64=code.replace(/-/g,'+').replace(/_/g,'/');const binary=atob(base64);const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
function shareURL(movie){return window.location.href.split('#')[0]+'#film='+encodePayload(packShare(movie));}
async function copyText(text){
  try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return true;}}catch(e){}
  const box=document.createElement('textarea');box.value=text;box.style.position='fixed';box.style.top='0';box.style.opacity='0';document.body.appendChild(box);box.select();let ok=false;try{ok=document.execCommand('copy');}catch(e){}box.remove();return ok;
}
async function shareMovie(id){
  const movie=findMovie(id);if(!movie)return;const url=shareURL(movie);
  if(navigator.share){try{await navigator.share({title:movie.title,text:`Oscar watchlist suggestion: ${movie.title}`,url});return;}
    catch(e){if(e.name==='AbortError')return;}}
  if(await copyText(url)){toast('Movie link copied. Paste it into a text message.');return;}
  showModal(`${modalHead('Share <em>Movie</em>')}<p class="backup-info">Copy this movie link and send it via text message.</p><textarea class="form-input" readonly rows="5" id="shareFallback">${esc(url)}</textarea><div class="modal-actions"><button class="primary-btn" id="copyShare">Select Link</button></div>`);
}
function validatedShare(raw){
  if(!raw||typeof raw!=='object'||raw.v!==1||typeof raw.title!=='string'||!raw.title.trim()||raw.title.length>150)throw Error('Invalid movie link.');
  const year=raw.year===null||raw.year===undefined?null:Number(raw.year);
  const rating=raw.rating===null||raw.rating===undefined?null:Number(raw.rating);
  if(year!==null&&(!Number.isInteger(year)||year<1880||year>2100))throw Error('Invalid release year in link.');
  if(rating!==null&&(!Number.isFinite(rating)||rating<0||rating>10))throw Error('Invalid IMDb score in link.');
  if(typeof raw.availabilityDetails!=='string'||raw.availabilityDetails.length>240||typeof raw.available!=='boolean')throw Error('Invalid availability in link.');
  // The synopsis field is optional, so older V1 share links remain valid.
  if(raw.synopsis!==undefined&&(typeof raw.synopsis!=='string'||raw.synopsis.length>400))throw Error('Invalid synopsis in link.');
  if(!Array.isArray(raw.categories)||raw.categories.length>100)throw Error('Invalid category data.');
  const categories=raw.categories.map(c=>{
    if(!c||typeof c.id!=='string'||!/^[a-z0-9-]{1,80}$/.test(c.id)||typeof c.label!=='string'||!c.label.trim()||c.label.length>80||!Array.isArray(c.names)||c.names.length>10||c.names.some(n=>typeof n!=='string'||n.length>120))throw Error('Invalid category information.');
    return {id:c.id,label:c.label,people:c.people===true,names:c.names.map(n=>n.trim()).filter(Boolean)};
  });
  if(new Set(categories.map(c=>c.id)).size!==categories.length)throw Error('Duplicate categories in movie link.');
  return {title:raw.title.trim(),year,rating,available:raw.available,availabilityDetails:raw.availabilityDetails,
    synopsis:raw.synopsis, categories};
}
function duplicateMovie(data, destination=state){
  // Match exact release years first. Allow a missing year on either side for
  // older watchlists whose original movies did not have years filled in.
  const sameTitle=destination.movies.filter(m=>normTitle(m.title)===normTitle(data.title));
  const exact=sameTitle.find(m=>m.year===data.year);
  if(exact)return exact;
  const yearMissing=sameTitle.filter(m=>m.year===null||data.year===null);
  return yearMissing.length===1?yearMissing[0]:null;
}
function shareNominations(data){
  const noms={};
  for(const c of data.categories)noms[c.id]=c.names;
  return noms;
}
function nominationSummary(nominations, categories){
  const labels=new Map(categories.map(c=>[c.id,c.label]));
  return Object.entries(nominations).map(([id,names])=>`${labels.get(id)||id}${names.length?' — '+names.join(', '):''}`).join('; ')||'None';
}
function formatSharedAvailability(available,details){
  return `${available?'Available':'Not Available'}${details?' ('+details+')':''}`;
}
function movieImportChanges(existing,data){
  const changes=[];
  const add=(label,before,after)=>{if(before!==after)changes.push({label,before:String(before),after:String(after)});};
  add('Title',existing.title,data.title);
  add('Release year',existing.year??'—',data.year??'—');
  add('IMDb rating',existing.rating===null?'—':existing.rating.toFixed(1),data.rating===null?'—':data.rating.toFixed(1));
  add('Availability',formatSharedAvailability(existing.available,existing.availabilityDetails),formatSharedAvailability(data.available,data.availabilityDetails));
  if(data.synopsis!==undefined)add('Synopsis',existing.synopsis||'—',data.synopsis||'—');
  const incoming=shareNominations(data);
  // Compare category IDs and nominee names, not just their presentation order.
  const normalized=nom=>JSON.stringify(Object.keys(nom).sort().map(id=>[id,nom[id]]));
  if(normalized(existing.nominations)!==normalized(incoming)){
    const allCategories=[...state.categories,...data.categories.filter(c=>!state.categories.some(x=>x.id===c.id))];
    changes.push({label:'Award categories & names',before:nominationSummary(existing.nominations,state.categories),after:nominationSummary(incoming,allCategories)});
  }
  return changes;
}
function openImportPreview(data){
  const existing=duplicateMovie(data);
  const sameTitle=state.movies.filter(m=>normTitle(m.title)===normTitle(data.title));
  if(!existing && sameTitle.length && sameTitle.some(m=>m.year===null||data.year===null)){
    toast('Several movies have this title. Resolve duplicates before importing.');return;
  }
  const categoryNames=data.categories.map(c=>c.label+(c.names.length?' · '+c.names.join(', '):'')).join(' / ');
  const changes=existing?movieImportChanges(existing,data):[];
  pendingFilmImport=data;
  const changesMarkup=changes.length?`<div class="import-changes"><h3>Changes on this phone</h3>${changes.map(ch=>
    `<div class="import-change"><div class="import-change-name">${esc(ch.label)}</div><div class="import-before">Current: ${esc(ch.before)}</div><div class="import-after">Incoming: ${esc(ch.after)}</div></div>`).join('')}</div>`:'';
  showModal(`${modalHead(existing?'Update <em>Movie</em>':'Import <em>Movie</em>')}
    <div class="import-preview"><strong>${esc(data.title)}${data.year?` (${data.year})`:''}</strong>
    <div>IMDb ${data.rating===null?'—':data.rating.toFixed(1)} · ${data.available?'Available':'Not Available'}${data.availabilityDetails?' ('+esc(data.availabilityDetails)+')':''}</div><div>${esc(categoryNames||'No award categories')}</div>${data.synopsis?`<div>${esc(data.synopsis)}</div>`:''}</div>
    ${existing?(changes.length?
      `<div class="notice">This movie is already in your watchlist. Confirm to update its movie information. <strong>Your watched status, ranking positions, and local movie ID are preserved.</strong></div>${changesMarkup}`:
      '<div class="notice">This movie is already up to date. Nothing needs to be changed.</div>'):
      '<p class="backup-info">The movie will be added as Not Watched at the bottom of your rankings. The sender’s personal rankings and watched status are not shared.</p>'}
    <div class="modal-actions"><button class="secondary-btn" data-modal-close>${existing&&!changes.length?'Close':'Cancel'}</button>${!existing||changes.length?`<button class="primary-btn" id="confirmFilmImport">${existing?'Update Movie':'Add to Watchlist'}</button>`:''}</div>`);
}
function importFilm(data){
  const existing=duplicateMovie(data);
  if(existing&&!movieImportChanges(existing,data).length){closeModal();toast('Movie is already up to date.');return;}
  // Add only new category definitions. Existing category settings belong to this phone.
  const nominations=shareNominations(data);
  for(const c of data.categories){
    if(!state.categories.some(cat=>cat.id===c.id))state.categories.push({id:c.id,label:c.label,people:c.people});
  }
  if(existing){
    const updated={...existing,title:data.title,year:data.year,rating:data.rating,available:data.available,
      availabilityDetails:data.availabilityDetails,
      synopsis:data.synopsis===undefined?existing.synopsis:data.synopsis,
      nominations};
    state.movies[state.movies.indexOf(existing)]=updated;
  }else{
    state.movies.push({id:makeId(),title:data.title,year:data.year,rating:data.rating,available:data.available,
      availabilityDetails:data.availabilityDetails,watched:false,synopsis:data.synopsis??'',nominations});
  }
  // Repair only the category membership of rankings. Existing orders stay intact;
  // a newly included movie is appended at the end of that category ranking.
  updateAndRender();renderCategoryOptions();closeModal();toast(existing?'Shared movie information updated.':'Shared movie added.');
}
// Bulk sharing: UTF-8 JSON + gzip + base64url. Single-film V1 links remain unchanged.
const MAX_BULK_FILMS = 150;
const MAX_BULK_LINK_CHARS = 14000;
const MAX_BULK_BYTES = 300000;
function supportsBulkCodec(){return typeof CompressionStream==='function'&&typeof DecompressionStream==='function';}
function utf8Base64Url(bytes){
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function bytesFromBase64Url(code){
  if(!/^[A-Za-z0-9_-]+$/.test(code)||code.length>MAX_BULK_LINK_CHARS)throw Error('Invalid or oversized shared update link.');
  let binary;try{binary=atob(code.replace(/-/g,'+').replace(/_/g,'/'));}catch(e){throw Error('Invalid compressed share link.');}
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
async function gzipEncode(text){
  if(!supportsBulkCodec())throw Error('Compressed sharing requires an updated Chrome or Android browser. Use JSON file sharing instead.');
  const zipped=await new Response(new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  return utf8Base64Url(new Uint8Array(zipped));
}
async function gzipDecode(code){
  if(!supportsBulkCodec())throw Error('This browser cannot open compressed links. Use Chrome on Android, or import the JSON file.');
  const stream=new Blob([bytesFromBase64Url(code)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader=stream.getReader();const chunks=[];let length=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;
      if(length>MAX_BULK_BYTES){await reader.cancel().catch(()=>{});throw Error('Shared update data is too large.');}chunks.push(value);}
  }catch(e){if(e.message?.includes('too large'))throw e;throw Error('Could not decompress this update link.');}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
function validateBulkSnapshot(raw){
  if(!raw||typeof raw!=='object'||raw.v!==2||typeof raw.at!=='string'||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(raw.at)||Number.isNaN(Date.parse(raw.at))||
      !Array.isArray(raw.movies)||raw.movies.length<1||raw.movies.length>MAX_BULK_FILMS)
    throw Error('Invalid shared watchlist snapshot.');
  const movies=raw.movies.map(validatedShare);const seen=[];
  for(const m of movies){
    if(seen.some(prev=>normTitle(prev.title)===normTitle(m.title)&&(prev.year===m.year||prev.year===null||m.year===null)))
      throw Error('This snapshot contains duplicate movie entries.');
    seen.push(m);
  }
  return {v:2,at:raw.at,movies};
}
function buildBulkSnapshot(ids){
  if(!Array.isArray(ids)||ids.length<1||ids.length>MAX_BULK_FILMS||new Set(ids).size!==ids.length)
    throw Error('Select between 1 and '+MAX_BULK_FILMS+' movies to share.');
  const movies=ids.map(id=>findMovie(id));if(movies.some(m=>!m))throw Error('A selected movie was not found.');
  return {v:2,at:new Date().toISOString(),movies:movies.map(packShare)};
}
function bulkDownload(snapshot){
  const json=JSON.stringify(snapshot,null,2),blob=new Blob([json],{type:'application/json'}),url=URL.createObjectURL(blob);
  const link=document.createElement('a');link.href=url;link.download=`oscar-watchlist-updates-${snapshot.at.slice(0,10)}.json`;
  document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
  toast('Movie update JSON file downloaded.');
}
function bulkMovieFile(snapshot){return new File([JSON.stringify(snapshot,null,2)],`oscar-watchlist-updates-${snapshot.at.slice(0,10)}.json`,{type:'application/json'});}
function openBulkShare(){
  const movies=state.rankings.all.map(id=>findMovie(id)).filter(Boolean);
  showModal(`${modalHead('Share <em>Updates</em>')}
    <p class="bulk-intro">Send your latest movie information in one link. Recipients review changes before applying them. Their watched statuses and rankings stay personal.</p>
    <div class="bulk-modes" role="radiogroup" aria-label="What to share">
      <label class="bulk-mode"><input type="radio" name="bulkMode" value="all" checked><span><strong>All movie information</strong><small>${movies.length} movies · Best for bringing another phone up to date</small></span></label>
      <label class="bulk-mode"><input type="radio" name="bulkMode" value="selected"><span><strong>Selected movies</strong><small>Choose only the movies you've updated</small></span></label>
    </div>
    <div id="bulkPicker" hidden>
      <div class="bulk-picker-bar"><strong id="bulkSelectCount">0 selected</strong><div><button class="text-button" id="bulkSelectAll">Select all</button><span> · </span><button class="text-button" id="bulkClearAll">Clear</button></div></div>
      <div class="bulk-picker">${movies.map(m=>`<label class="bulk-pick"><input type="checkbox" data-bulk-movie="${esc(m.id)}"><span>${esc(m.title)}</span>${m.year?`<small>${m.year}</small>`:''}</label>`).join('')}</div>
    </div>
    <p class="backup-info">Only movie metadata is shared. No watched status, personal ranking, or backup data is included.</p>
    <div class="modal-actions"><button class="secondary-btn" data-modal-close>Cancel</button><button class="primary-btn" id="generateBulkShare">Create Share Link</button></div>`);
}
function syncBulkShareSelection(){
  const mode=$modal.querySelector('input[name="bulkMode"]:checked')?.value||'all';
  const picker=el('bulkPicker');if(picker)picker.hidden=mode!=='selected';
  const count=$modal.querySelectorAll('[data-bulk-movie]:checked').length;
  if(el('bulkSelectCount'))el('bulkSelectCount').textContent=`${count} selected`;
  const btn=el('generateBulkShare');if(btn)btn.disabled=mode==='selected'&&!count;
}
async function prepareBulkShare(){
  const mode=$modal.querySelector('input[name="bulkMode"]:checked')?.value||'all';
  const ids=mode==='all'?state.rankings.all.slice():Array.from($modal.querySelectorAll('[data-bulk-movie]:checked'),x=>x.dataset.bulkMovie);
  if(!ids.length){toast('Select at least one movie.');return;}
  const btn=el('generateBulkShare');if(btn){btn.disabled=true;btn.textContent='Preparing…';}
  try{
    const snapshot=buildBulkSnapshot(ids);
    let url=null,linkWarning=null;
    try{
      const code=await gzipEncode(JSON.stringify(snapshot));
      const candidate=location.href.split('#')[0]+'#batch='+code;
      if(candidate.length<=MAX_BULK_LINK_CHARS)url=candidate;
      else linkWarning='The compressed link is too long. Share the JSON file instead.';
    }catch(e){linkWarning=e.message||'Compressed links are unavailable on this browser.';}
    readyBulkShare={url,snapshot,linkWarning};
    showBulkShareReady();
  }catch(e){toast(e.message||'Could not prepare movie updates.');if(btn){btn.disabled=false;btn.textContent='Create Share Link';}}
}
function showBulkShareReady(){
  if(!readyBulkShare)return;
  const {url,snapshot,linkWarning}=readyBulkShare;
  showModal(`${modalHead('Updates <em>Ready</em>')}
    <div class="bulk-summary"><strong>${snapshot.movies.length} movies</strong><span>${url?url.length.toLocaleString()+' URL characters · GZIP-compressed':'JSON file sharing available'}</span></div>
    <p class="backup-info">Send this snapshot to other Oscar Watchlist users. The recipient needs Version 4 or newer. They can review and approve all changes together.</p>
    ${linkWarning?`<div class="notice">${esc(linkWarning)} Use the JSON-file option below.</div>`:''}
    ${url&&url.length>2500?'<div class="notice">Long links can be truncated by some messaging apps. If the link does not open correctly, share the JSON file instead.</div>':''}
    ${url?`<textarea class="form-input bulk-url" id="bulkShareURL" readonly rows="4" aria-label="Compressed watchlist link">${esc(url)}</textarea>`:''}
    <div class="bulk-share-actions">${url?'<button class="primary-btn" id="shareBulkNative">Share Link</button><button class="secondary-btn" id="copyBulkLink">Copy Link</button>':''}<button class="${url?'secondary-btn':'primary-btn'}" id="shareBulkFile">Share JSON File</button></div>
    <div class="modal-actions"><button class="secondary-btn" data-modal-close>Done</button></div>`);
}
async function nativeShareBulk(){
  if(!readyBulkShare)return;
  const {url,snapshot}=readyBulkShare;
  if(navigator.share){try{await navigator.share({title:'Oscar Watchlist Updates',text:`Movie-information update (${snapshot.movies.length} movies)`,url});return;}
    catch(e){if(e.name==='AbortError')return;}}
  if(await copyText(url))toast('Update link copied. Paste it into a text message.');else toast('Select the link to copy it manually.');
}
async function shareBulkFile(){
  if(!readyBulkShare)return;
  const file=bulkMovieFile(readyBulkShare.snapshot);
  if(navigator.share&&navigator.canShare?.({files:[file]})){
    try{await navigator.share({title:'Oscar Watchlist Updates',files:[file]});return;}catch(e){if(e.name==='AbortError')return;}}
  bulkDownload(readyBulkShare.snapshot);
}
function matchingMovieConflict(data, destination=state){
  const sameTitle=destination.movies.filter(m=>normTitle(m.title)===normTitle(data.title));
  return !duplicateMovie(data,destination)&&sameTitle.some(m=>m.year===null||data.year===null);
}
function planBulkImport(snapshot){
  const updates=[], additions=[], unchanged=[], conflicts=[];
  snapshot.movies.forEach((data,index)=>{
    if(matchingMovieConflict(data)){conflicts.push({data,index});return;}
    const current=duplicateMovie(data);
    if(!current){additions.push({data,index});return;}
    const changes=movieImportChanges(current,data);
    if(changes.length)updates.push({data,index,changes});else unchanged.push({data,index});
  });
  return {updates,additions,unchanged,conflicts};
}
function renderBulkCandidate(item,kind){
  return `<div class="bulk-candidate">
    <label class="bulk-candidate-header"><input type="checkbox" data-bulk-apply="${item.index}" checked><span><strong>${esc(item.data.title)}</strong><small>${kind==='update'?`${item.changes.length} field${item.changes.length===1?'':'s'} changed`:'New movie'}</small></span><span class="bulk-type ${kind}">${kind==='update'?'UPDATE':'ADD'}</span></label>
    ${kind==='update'?`<details class="bulk-details"><summary>View changes</summary>${item.changes.map(ch=>`<div class="import-change"><div class="import-change-name">${esc(ch.label)}</div><div class="import-before">Current: ${esc(ch.before)}</div><div class="import-after">Incoming: ${esc(ch.after)}</div></div>`).join('')}</details>`:''}
  </div>`;
}
function updateBulkApplyCount(){
  const count=$modal.querySelectorAll('[data-bulk-apply]:checked').length,button=el('applyBulkChanges');
  if(button){button.disabled=!count;button.textContent=`Apply ${count} ${count===1?'Change':'Changes'}`;}
}
function openBulkImportPreview(snapshot){
  const plan=planBulkImport(snapshot);
  const ageWarning=state.lastBulkAppliedAt&&Date.parse(snapshot.at)<Date.parse(state.lastBulkAppliedAt);
  pendingBulkImport={snapshot,plan};
  const date=new Date(snapshot.at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
  showModal(`${modalHead('Review <em>Updates</em>')}
    <p class="backup-info">Snapshot created ${esc(date)} · ${snapshot.movies.length} movies shared</p>
    <div class="bulk-import-metrics"><div><strong>${plan.updates.length}</strong><span>Updates</span></div><div><strong>${plan.additions.length}</strong><span>New movies</span></div><div><strong>${plan.unchanged.length}</strong><span>Current</span></div></div>
    ${ageWarning?'<div class="notice"><strong>Older snapshot:</strong> This link predates the last bulk update accepted on this phone. Review it carefully—it could reverse newer movie information.</div>':''}
    ${plan.conflicts.length?`<div class="notice"><strong>${plan.conflicts.length} ambiguous match${plan.conflicts.length===1?'':'es'} skipped.</strong> ${esc(plan.conflicts.map(x=>x.data.title).join(', '))}. Review the release years on this phone before syncing these titles.</div>`:''}
    ${plan.updates.length?`<h3 class="bulk-section-title">Updates (${plan.updates.length})</h3><div class="bulk-review-list">${plan.updates.map(x=>renderBulkCandidate(x,'update')).join('')}</div>`:''}
    ${plan.additions.length?`<h3 class="bulk-section-title">New movies (${plan.additions.length})</h3><div class="bulk-review-list">${plan.additions.map(x=>renderBulkCandidate(x,'new')).join('')}</div>`:''}
    ${plan.unchanged.length?`<details class="bulk-unchanged"><summary>${plan.unchanged.length} already up to date</summary><p>${esc(plan.unchanged.map(x=>x.data.title).join(' · '))}</p></details>`:''}
    ${!plan.updates.length&&!plan.additions.length?'<div class="notice">No new movie information needs to be applied.</div>':''}
    <p class="bulk-preserve">✓ Your watched statuses, personal rankings, and other local movies will be preserved. Movies missing from this snapshot will not be deleted.</p>
    <div class="modal-actions"><button class="secondary-btn" data-modal-close>Cancel</button><button class="primary-btn" id="applyBulkChanges" ${!plan.updates.length&&!plan.additions.length?'disabled':''}>Apply ${plan.updates.length+plan.additions.length} Changes</button></div>`);
}
function applySharedInfoToDraft(draft,data){
  const match=duplicateMovie(data,draft);
  const nominations=shareNominations(data);
  for(const c of data.categories){if(!draft.categories.some(x=>x.id===c.id))draft.categories.push({id:c.id,label:c.label,people:c.people});}
  if(match){const ix=draft.movies.indexOf(match);draft.movies[ix]={...match,title:data.title,year:data.year,rating:data.rating,available:data.available,
    availabilityDetails:data.availabilityDetails,synopsis:data.synopsis===undefined?match.synopsis:data.synopsis,nominations};}
  else draft.movies.push({id:makeId(),title:data.title,year:data.year,rating:data.rating,available:data.available,
    availabilityDetails:data.availabilityDetails,watched:false,synopsis:data.synopsis??'',nominations});
}
function applyBulkImport(){
  if(!pendingBulkImport)return;
  const chosen=new Set(Array.from($modal.querySelectorAll('[data-bulk-apply]:checked'),el=>Number(el.dataset.bulkApply)));
  if(!chosen.size){toast('Choose at least one change.');return;}
  const {snapshot,plan}=pendingBulkImport;
  const safe=new Set([...plan.updates,...plan.additions].map(x=>x.index));
  const draft=clone(state);let changes=0;
  for(const index of chosen){
    if(!safe.has(index))continue;
    const data=snapshot.movies[index];if(matchingMovieConflict(data,draft))continue;
    applySharedInfoToDraft(draft,data);changes++;
  }
  if(!changes){toast('No updates were selected.');return;}
  repairRankings(draft);
  if(!draft.lastBulkAppliedAt||Date.parse(snapshot.at)>Date.parse(draft.lastBulkAppliedAt))draft.lastBulkAppliedAt=snapshot.at;
  const previous=state;state=draft;
  if(!save()){state=previous;return;}
  renderCategoryOptions();render();closeModal();toast(`Applied ${changes} movie ${changes===1?'change':'changes'}.`);
}
async function importSharedBatch(code){
  try{const json=await gzipDecode(code);const snapshot=validateBulkSnapshot(JSON.parse(json));openBulkImportPreview(snapshot);}
  catch(e){toast(e.message||'Could not open shared updates.');}
}
async function handleBulkJSONFile(file){
  if(!file)return;
  if(file.size>MAX_BULK_BYTES){toast('Shared snapshot file is too large.');return;}
  try{const snapshot=validateBulkSnapshot(JSON.parse(await file.text()));openBulkImportPreview(snapshot);}
  catch(e){toast(e.message||'Invalid shared snapshot file.');}
}

async function importFromLink(raw){
  try{
    const input=String(raw).trim();let hash='';
    if(input.startsWith('#'))hash=input;
    else {const url=new URL(input,location.href);hash=url.hash;}
    if(hash.startsWith('#film=')){openImportPreview(validatedShare(decodePayload(hash.slice(6))));return;}
    if(hash.startsWith('#batch=')){await importSharedBatch(hash.slice(7));return;}
    throw Error('No shared movie data was found.');
  }catch(e){toast(e.message||'Could not read shared movie link.');}
}
function scanIncomingLink(){
  if(location.hash.startsWith('#film=')||location.hash.startsWith('#batch=')){
    const fragment=location.hash;
    history.replaceState(null,'',location.pathname+location.search);
    importFromLink(fragment);
  }
}
function backupJSON(){
  const exportData={app:'Oscar Watchlist 2027',exportedAt:new Date().toISOString(),state:clone(state)};
  const json=JSON.stringify(exportData,null,2),blob=new Blob([json],{type:'application/json'}),url=URL.createObjectURL(blob);
  const anchor=document.createElement('a');anchor.href=url;anchor.download=`oscar-watchlist-2027-backup-${new Date().toISOString().slice(0,10)}.json`;
  document.body.appendChild(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);toast('JSON backup downloaded.');
}
function openSettings(){
  showModal(`${modalHead('Watchlist <em>Settings</em>')}
    <div class="settings-section"><h3>Card appearance</h3><p>Show a short synopsis on cards when a description has been entered for a movie.</p><label class="setting-toggle"><input id="showSynopsisToggle" type="checkbox" ${state.preferences.showSynopsis?'checked':''}><span>Display movie synopses</span></label></div>
    <div class="settings-section"><h3>Backup & restore</h3><p>Everything is stored only in this device’s browser storage. Export a JSON backup occasionally, especially before changing phones or clearing browser data.</p><div class="settings-buttons"><button class="primary-btn" id="exportBackup">Export JSON</button><button class="secondary-btn" id="importBackupBtn">Import JSON</button></div></div>
    <div class="settings-section"><h3>Import shared movie or snapshot</h3><p>If a shared link opened in a different browser, paste it here. You can also import a shared movie-information JSON file.</p><textarea id="pasteFilmURL" class="form-input" rows="2" placeholder="Paste the shared movie link here" aria-label="Shared movie link"></textarea><div class="settings-buttons" style="margin-top:9px"><button class="secondary-btn" id="importPasteBtn">Preview Shared Data</button><button class="secondary-btn" id="importBulkFileBtn">Import Updates JSON</button></div></div>
    <div class="settings-section"><h3>Install & offline access</h3><p>Open this app using Chrome on Android, then select <strong>Add to Home screen</strong> or <strong>Install app</strong>. Once opened online, its files are cached for offline use. Each phone keeps separate data.</p><div class="settings-buttons" id="installContainer">${beforeInstall?'<button class="secondary-btn" id="installBtn">Install App</button>':''}</div></div>
    <div class="backup-info">Version 4 · Local data only · Manual sharing · No cloud sync</div>`);
}
function handleBackupFile(file){
  if(!file)return;
  if(file.size>4*1024*1024){toast('Backup file is too large.');return;}
  file.text().then(text=>{
    let incoming;
    try {const parsed=JSON.parse(text);incoming=restoreState(parsed.state??parsed);}catch(e){toast(e.message||'Invalid backup.');return;}
    pendingBackup=incoming;
    showModal(`${modalHead('Restore <em>Backup</em>')}<div class="notice"><strong>Replace all data on this phone?</strong> Importing a backup replaces this phone’s current movies, watched statuses, categories, and rankings. Export your current data first if you want to keep it.</div>
      <div class="import-preview"><strong>${incoming.movies.length} movies</strong><div>${incoming.categories.length} categories · ${incoming.movies.filter(m=>m.watched).length} watched</div></div>
      <div class="modal-actions"><button class="secondary-btn" data-modal-close>Cancel</button><button class="danger-btn" id="confirmBackup">Replace Watchlist</button></div>`);
  }).catch(()=>toast('Could not read backup file.'));
}

// Touch-friendly Pointer Events sorting. It is intentionally available only in unfiltered rank mode.
function beginDrag(e){
  const handle=e.target.closest('.drag-handle');if(!handle||!isReorderable()||e.button!==0)return;
  const card=handle.closest('.movie-card');if(!card)return;
  const rect=card.getBoundingClientRect();
  drag={id:card.dataset.id,pointerId:e.pointerId,handle,card,rect,startY:e.clientY,y:e.clientY,started:false,placeholder:null,raf:0};
  try{handle.setPointerCapture(e.pointerId);}catch(err){}
}
function activateDrag(){
  if(!drag||drag.started)return;
  drag.started=true;
  const {card,rect}=drag;
  const p=document.createElement('div');p.className='drag-placeholder';p.style.height=rect.height+'px';
  card.parentElement.insertBefore(p,card);
  drag.placeholder=p;
  Object.assign(card.style,{position:'fixed',left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px',zIndex:'1000',margin:'0'});
  card.classList.add('dragging');
  if(navigator.vibrate)try{navigator.vibrate(15);}catch(err){}
  drag.raf=requestAnimationFrame(autoScrollLoop);
}
function placePlaceholder(){
  if(!drag?.started)return;
  const targetY=drag.y, children=Array.from($list.children).filter(node=>node.classList.contains('movie-card')&&!node.classList.contains('dragging'));
  let before=null;
  for(const node of children){const rect=node.getBoundingClientRect();if(targetY < rect.top+rect.height/2){before=node;break;}}
  if(before)$list.insertBefore(drag.placeholder,before);else $list.appendChild(drag.placeholder);
}
function autoScrollLoop(){
  if(!drag?.started)return;
  const edge=75, y=drag.y,h=window.innerHeight;let speed=0;
  if(y<edge)speed=-Math.min(13,Math.ceil((edge-y)/5));
  else if(y>h-edge)speed=Math.min(13,Math.ceil((y-(h-edge))/5));
  if(speed){window.scrollBy(0,speed);placePlaceholder();}
  drag.raf=requestAnimationFrame(autoScrollLoop);
}
function dragMove(e){
  if(!drag||drag.pointerId!==e.pointerId)return;
  drag.y=e.clientY;
  if(!drag.started){if(Math.abs(e.clientY-drag.startY)<7)return;activateDrag();}
  e.preventDefault();
  drag.card.style.top=(drag.rect.top+e.clientY-drag.startY)+'px';
  placePlaceholder();
}
function dragEnd(e,canceled=false){
  if(!drag||drag.pointerId!==e.pointerId)return;
  const d=drag;drag=null;cancelAnimationFrame(d.raf);
  try{d.handle.releasePointerCapture(e.pointerId);}catch(err){}
  if(!d.started)return;
  if(d.placeholder?.parentElement)d.placeholder.replaceWith(d.card);
  d.card.classList.remove('dragging');
  for(const key of ['position','left','top','width','height','zIndex','margin'])d.card.style[key]='';
  if(canceled){render();return;}
  const ids=Array.from($list.querySelectorAll('.movie-card')).map(x=>x.dataset.id);
  const order=currentOrder();
  if(ids.length===order.length&&ids.every(id=>order.includes(id))){state.rankings[state.preferences.category]=ids;save();}
  render();
}

// App event wiring
el('categorySelect').addEventListener('change',e=>{state.preferences.category=e.target.value;save();render();});
el('filters').addEventListener('click',e=>{const btn=e.target.closest('[data-filter]');if(!btn)return;state.preferences.filter=btn.dataset.filter;save();render();});
el('addMovieBtn').addEventListener('click',()=>editMovie());
el('shareUpdatesBtn').addEventListener('click',openBulkShare);
el('settingsBtn').addEventListener('click',openSettings);
$list.addEventListener('change',e=>{const box=e.target.closest('[data-watched]');if(box)setWatched(box.dataset.watched,box.checked);});
$list.addEventListener('click',e=>{const btn=e.target.closest('[data-action]');if(!btn)return;const id=btn.dataset.id,m=findMovie(id);if(!m)return;
  switch(btn.dataset.action){case'move-up':moveRank(id,-1);break;case'move-down':moveRank(id,1);break;case'edit':editMovie(id);break;case'trailer':window.open(trailerUrl(m),'_blank','noopener,noreferrer');break;case'share':shareMovie(id);break;}
});
$list.addEventListener('pointerdown',beginDrag);
document.addEventListener('pointermove',dragMove,{passive:false});
document.addEventListener('pointerup',e=>dragEnd(e));
document.addEventListener('pointercancel',e=>dragEnd(e,true));
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(drag)dragEnd({pointerId:drag.pointerId},true);if(!$overlay.hidden)closeModal();}});
$overlay.addEventListener('click',e=>{
  if(e.target.closest('[data-close-modal], [data-modal-close]')){closeModal();return;}
  if(e.target.id==='newCategoryBtn'){addCustomCategory();return;}
  if(e.target.id==='deleteMovieBtn'){deleteMovie(e.target.dataset.id);return;}
  if(e.target.id==='exportBackup'){backupJSON();return;}
  if(e.target.id==='importBackupBtn'){el('backupFile').click();return;}
  if(e.target.id==='generateBulkShare'){prepareBulkShare();return;}
  if(e.target.id==='shareBulkNative'){nativeShareBulk();return;}
  if(e.target.id==='copyBulkLink'){if(readyBulkShare)copyText(readyBulkShare.url).then(ok=>toast(ok?'Update link copied.':'Select link to copy manually.'));return;}
  if(e.target.id==='shareBulkFile'){shareBulkFile();return;}
  if(e.target.id==='bulkSelectAll'||e.target.id==='bulkClearAll'){$modal.querySelectorAll('[data-bulk-movie]').forEach(b=>b.checked=e.target.id==='bulkSelectAll');syncBulkShareSelection();return;}
  if(e.target.id==='applyBulkChanges'){applyBulkImport();return;}
  if(e.target.id==='importBulkFileBtn'){el('bulkImportFile').click();return;}
  if(e.target.id==='importPasteBtn'){const input=el('pasteFilmURL');const url=input?.value.trim();if(url)importFromLink(url);else toast('Paste a shared movie URL first.');return;}
  if(e.target.id==='confirmFilmImport'){const data=pendingFilmImport;if(data)importFilm(data);return;}
  if(e.target.id==='confirmBackup'&&pendingBackup){state=pendingBackup;renderCategoryOptions();updateAndRender();closeModal();toast('JSON backup restored.');return;}
  if(e.target.id==='copyShare'){const box=el('shareFallback');box.focus();box.select();return;}
  if(e.target.id==='installBtn'&&beforeInstall){beforeInstall.prompt();beforeInstall.userChoice.then(()=>{beforeInstall=null;});return;}
});
$overlay.addEventListener('change',e=>{
  const cat=e.target.closest('[data-category-check]');if(cat){const row=cat.closest('.category-edit-row');row.classList.toggle('selected',cat.checked);return;}
  if(e.target.matches('[data-bulk-movie], input[name="bulkMode"]')){syncBulkShareSelection();return;}
  if(e.target.matches('[data-bulk-apply]')){updateBulkApplyCount();return;}
  if(e.target.id==='showSynopsisToggle'){state.preferences.showSynopsis=e.target.checked;save();render();}
});
$overlay.addEventListener('submit',e=>{if(e.target.id==='movieForm'){e.preventDefault();saveMovieForm(e.target);}});
el('backupFile').addEventListener('change',e=>{handleBackupFile(e.target.files?.[0]);e.target.value='';});
el('bulkImportFile').addEventListener('change',e=>{handleBulkJSONFile(e.target.files?.[0]);e.target.value='';});
window.addEventListener('hashchange',scanIncomingLink);
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();beforeInstall=e;});
if('serviceWorker'in navigator&&location.protocol!=='file:')window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));

if(isFirstLaunch)save();
renderCategoryOptions();render();scanIncomingLink();if(startupWarning)toast(startupWarning);
