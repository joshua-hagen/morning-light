'use strict';
/* Morning Light, web version. Talks to the same Apps Script as the iPhone app.
   Saved on this phone: the library link and key, who it's for, the week's plan, photos and anything
   waiting to send. Written answers are never saved here: they go only to the Journal shortcut. */

const SHORTCUT = 'Morning Light Journal';
const PLAN_DAYS = 7;
const PHOTOS = 'ml-photos';
const $ = id => document.getElementById(id);

// ---- Saved on this phone ------------------------------------------------
const store = {
  get(k, fallback) { try { const v = localStorage.getItem('ml.' + k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { localStorage.setItem('ml.' + k, JSON.stringify(v)); },
  clear() { Object.keys(localStorage).filter(k => k.startsWith('ml.')).forEach(k => localStorage.removeItem(k)); }
};

let entry = null;      // what's on screen
let working = false;
let shownPhoto = null; // photo id on screen
let photoURL = null;

const pad = n => String(n).padStart(2, '0');
const dayString = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => dayString(new Date());
const pretty = s => { const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }); };

// ---- Personal link: page#s=<script URL>&k=<key>&w=<name> -----------------
// It sits after the #, which browsers never send to the site that hosts this page.
const isScriptURL = s => /^https:\/\/script\.google\.com\/[\w\-./]+\/exec$/.test(s);

function readLink(text) {
  const at = text.indexOf('#');
  if (at < 0) return null;
  const p = new URLSearchParams(text.slice(at + 1));
  const s = p.get('s') || '', k = p.get('k') || '';
  return isScriptURL(s) && k ? { script: s, key: k, who: p.get('w') || '' } : null;
}
function personalLink(who) {
  return location.href.split('#')[0] + '#' + new URLSearchParams({ s: store.get('script'), k: store.get('key'), w: who });
}
function reminderLink(who) {
  return store.get('script') + '?' + new URLSearchParams({ key: store.get('key'), action: 'plan', who, days: 1 });
}

// ---- Library ------------------------------------------------------------
class LibraryError extends Error {}   // the library answered, and said no

async function call(request) {
  let res, data;
  try { res = await request(); data = await res.json(); }
  catch { throw new Error("Couldn't reach your library. Check your connection and try again."); }
  if (data.error === 'unauthorized') throw new LibraryError("The library didn't accept the key.");
  if (data.error) throw new LibraryError(data.error);
  return data;
}
const get = params => call(() => fetch(store.get('script') + '?' + new URLSearchParams({ key: store.get('key'), ...params }), { cache: 'no-store' }));
// A plain-text body keeps this a "simple" request; Apps Script can't answer a preflight.
const post = body => call(() => fetch(store.get('script'), { method: 'POST', body: JSON.stringify({ key: store.get('key'), ...body }) }));

async function flush() {
  for (const m of store.get('marks', [])) {
    try { await get({ action: 'answer', ...m }); } catch (e) { if (!(e instanceof LibraryError)) return; }
    store.set('marks', store.get('marks', []).filter(x => !(x.id === m.id && x.date === m.date && x.who === m.who)));
  }
  for (const s of store.get('outbox', [])) {
    try { await post({ action: 'add', ...s.spark }); } catch { return; }
    store.set('outbox', store.get('outbox', []).filter(x => x.at !== s.at));
  }
}

// ---- Screens ------------------------------------------------------------
function show(name) { ['setup', 'pick', 'today'].forEach(id => { $(id).hidden = id !== name; }); }
function banner(text) { $('banner').textContent = text || ''; $('banner').hidden = !text; }

function setWorking(on) {
  working = on;
  ['skip', 'another', 'retry', 'yes'].forEach(id => { $(id).disabled = on; });
  $('save').disabled = on || !$('answer').value.trim();
}

function render(next) {
  const changed = !entry || !next || entry.id !== next.id || entry.date !== next.date;
  entry = next;
  $('card').hidden = !entry;
  $('empty').hidden = !!entry;
  if (!entry) { setPhoto(''); return; }
  if (changed) $('answer').value = '';
  $('date').textContent = pretty(entry.date);
  $('spark').textContent = '“' + entry.spark + '”';
  // Longer quotes step down in size so they stay low, over the shaded part of the photo.
  const n = entry.spark.length;
  $('spark').className = n > 200 ? 'longer' : n > 110 ? 'long' : '';
  $('source').textContent = entry.source;
  $('question').textContent = entry.question;
  $('question').hidden = !entry.question;   // a spark may have no question
  $('answer').setAttribute('aria-labelledby', entry.question ? 'question' : 'spark');
  $('shared').hidden = !entry.sharedBy;
  $('shared').textContent = entry.sharedBy === store.get('who') ? 'Shared by you' : '♥ Shared by ' + entry.sharedBy;
  const p = store.get('pending');
  const asking = !!p && p.id === entry.id && p.date === entry.date;
  const done = entry.status === 'answered';
  $('confirm').hidden = done || !asking;
  $('done').hidden = !done;
  $('write').hidden = done || asking;
  setWorking(working);
  setPhoto(entry.photo);
}

async function footColor(url) {
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); c.width = c.height = 8;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, img.naturalHeight * 0.84, img.naturalWidth, img.naturalHeight * 0.1, 0, 0, 8, 8);
  const d = g.getImageData(0, 0, 8, 8).data, sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k];
  const v = sum.map(x => Math.round(x / 64 * 0.22));   // the shade is about 78% black there
  return 'rgb(' + v.join(',') + ')';
}
async function photoBlob(id) {
  const cache = 'caches' in window ? await caches.open(PHOTOS) : null;
  const key = new URL('photo/' + id, location.href.split('#')[0]).href;
  const hit = cache && await cache.match(key);
  if (hit) return hit.blob();
  const r = await get({ action: 'photo', photo: id, size: 1600 });
  const bytes = Uint8Array.from(atob(r.data), c => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: r.mime });
  if (cache) await cache.put(key, new Response(blob)).catch(() => {});
  return blob;
}
async function prunePhotos(entries) {
  if (!('caches' in window)) return;
  const cache = await caches.open(PHOTOS), keep = new Set(entries.map(e => e.photo));
  for (const k of await cache.keys()) if (!keep.has(k.url.split('/').pop())) await cache.delete(k);
}
async function setPhoto(id) {
  if (id === shownPhoto) return;
  shownPhoto = id;
  let url = null;
  if (id) {
    try { url = URL.createObjectURL(await photoBlob(id)); } catch { if (shownPhoto === id) shownPhoto = null; return; }
    if (shownPhoto !== id) { URL.revokeObjectURL(url); return; }
  }
  if (photoURL) URL.revokeObjectURL(photoURL);
  photoURL = url;
  document.body.classList.toggle('has-photo', !!url);   // stronger shading under the text
  $('photo').style.backgroundImage = url ? 'url("' + url + '")' : '';
  // After the keyboard closes, iOS can leave the page short of the screen's bottom edge until you
  // scroll, showing the page's background colour there. Match it to the shaded foot of the photo.
  document.documentElement.style.backgroundColor = '';
  if (url) footColor(url).then(c => { if (photoURL === url) document.documentElement.style.backgroundColor = c; }).catch(() => {});
}

// ---- The day's prompt ---------------------------------------------------
function saved() {
  const e = store.get('plan', []).find(x => x.date === today());
  if (e && store.get('marks', []).some(m => m.id === e.id && m.date === e.date)) e.status = 'answered';
  return e || null;
}
function keep(e) { store.set('plan', store.get('plan', []).filter(x => x.date !== e.date).concat(e)); }
// Never swap the card while someone is part way through an answer.
function busyWriting() { return !!entry && entry.status !== 'answered' && (!!$('answer').value.trim() || !$('confirm').hidden); }

let refreshing = null;
function refresh() { return refreshing || (refreshing = doRefresh().finally(() => { refreshing = null; })); }
async function doRefresh() {
  const who = store.get('who');
  if (!busyWriting()) render(saved());
  if (!entry) { $('emptyText').textContent = 'Getting today’s spark…'; $('retry').hidden = true; }
  try {
    await flush();
    const r = await get({ action: 'plan', who, from: today(), days: PLAN_DAYS });
    if (who !== store.get('who')) return;
    store.set('plan', r.entries);
    store.set('synced', Date.now());
    banner('');
    if (!busyWriting() && !working) render(saved());
    // Have the week's photos ready for a morning without a connection.
    prunePhotos(r.entries).then(async () => { for (const e of r.entries) if (e.photo) await photoBlob(e.photo); }).catch(() => {});
  } catch (e) {
    $('emptyText').textContent = e.message;
    $('retry').hidden = false;
    if (entry) banner(e instanceof LibraryError ? e.message : "Couldn't reach your library, so this is the prompt saved on your phone.");
  }
}

async function swap(action) {
  if (working || !entry) return;
  setWorking(true);
  try {
    const r = await get({ action, who: store.get('who'), id: entry.id, date: entry.date });
    keep(r.entry); store.set('pending', null); banner('');
    render(r.entry);
    scrollTo(0, 0);
  } catch (e) { banner(e.message); }
  setWorking(false);
}

// ---- Save to Journal ----------------------------------------------------
function entryText(e, answer) {
  const lines = ['Morning Light · ' + pretty(e.date), '', '“' + e.spark + '”'];
  if (e.source) lines.push('— ' + e.source);
  if (e.question) lines.push('', e.question);
  lines.push('', answer);
  if (e.sharedBy) lines.push('', e.sharedBy === store.get('who') ? 'Shared by me' : 'Shared by ' + e.sharedBy);
  return lines.join('\n');
}
function shortcutURL(e, answer) {
  let input = entryText(e, answer);
  if (store.get('sendPhoto', false)) {
    const photo = e.photo ? store.get('script') + '?' + new URLSearchParams({ key: store.get('key'), action: 'photo', photo: e.photo, size: 1600 }) : '';
    input = JSON.stringify({ text: input, photo });
  }
  return 'shortcuts://run-shortcut?name=' + encodeURIComponent(SHORTCUT) + '&input=text&text=' + encodeURIComponent(input);
}
const openURL = url => (window.ML_OPEN || (u => { location.href = u; }))(url);

function saveToJournal() {
  const answer = $('answer').value.trim();
  if (!answer || !entry) return;
  // Shortcuts can't report back to a web page, so the page asks before marking the day done.
  store.set('pending', { id: entry.id, date: entry.date });
  openURL(shortcutURL(entry, answer));   // straight from the tap, or iOS blocks it
  render(entry);
}
async function confirmSaved() {
  if (!entry || working) return;
  const mark = { who: store.get('who'), id: entry.id, date: entry.date };
  store.set('marks', store.get('marks', []).concat(mark));
  store.set('pending', null);
  $('answer').value = '';
  entry.status = 'answered';
  keep(entry); render(entry);
  await flush();
}
function notSaved() {
  store.set('pending', null);
  render(entry);
  $('answer').focus();
}

// ---- Add a spark --------------------------------------------------------
async function smallJPEG(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally { URL.revokeObjectURL(url); }
}
function addMessage(t) { $('addMessage').textContent = t; $('addMessage').hidden = !t; }
function openAdd() { $('addForm').reset(); addMessage(''); $('add').showModal(); }

async function addSpark(ev) {
  ev.preventDefault();
  const spark = { who: store.get('who'), spark: $('aSpark').value.trim(), source: $('aSource').value.trim(),
    question: $('aQuestion').value.trim(), imageUrl: $('aLink').value.trim() };
  if (!spark.spark) { addMessage('Write the spark first.'); return; }
  $('addSend').disabled = true;
  addMessage('Adding…');
  try {
    const file = $('aPhoto').files[0];
    if (file) {
      try { spark.photo = await smallJPEG(file); }
      catch { addMessage("That photo couldn't be read. Choose another, or clear it and add the spark without one."); return; }
    }
    if (!navigator.onLine) {
      // Only held when the phone is known to be offline, so a spark is never added twice.
      try { store.set('outbox', store.get('outbox', []).concat({ at: Date.now(), spark })); }
      catch { addMessage("You're offline and this photo is too big to keep. Try again when you're connected."); return; }
      $('add').close(); banner("You're offline. Your spark will be sent next time Morning Light opens.");
      return;
    }
    const r = await post({ action: 'add', ...spark });
    $('add').close();
    banner(r.photo === 'failed' ? 'Spark added. ' + r.note : 'Spark added.');
  } catch (e) { addMessage(e.message); }
  finally { $('addSend').disabled = false; }
}

// ---- Settings and setup -------------------------------------------------
function openSettings() {
  const names = store.get('names', []);
  $('sWho').replaceChildren(...names.map(n => new Option(n, n, false, n === store.get('who'))));
  $('sPhoto').checked = store.get('sendPhoto', false);
  const buttons = names.map(n => [n + '’s personal link', personalLink(n)]);
  buttons.push(['Morning reminder link for ' + store.get('who'), reminderLink(store.get('who'))]);
  $('links').replaceChildren(...buttons.map(([label, link]) => {
    const b = document.createElement('button');
    b.textContent = 'Copy ' + label;
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(link); $('copied').textContent = 'Copied.'; }
      catch { prompt('Copy this link:', link); }
    };
    return b;
  }));
  $('copied').textContent = '';
  const at = store.get('synced');
  $('synced').textContent = at ? 'Last synced ' + new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  $('settings').showModal();
}
function choose(name) {
  store.set('who', name); store.set('plan', []); store.set('pending', null);
  // Keep the address in step, so Add to Home Screen saves the right person.
  history.replaceState(null, '', personalLink(name));
  $('answer').value = ''; render(null); show('today');
  return refresh();
}
async function connect(link) {
  store.set('script', link.script); store.set('key', link.key);
  const r = await get({ action: 'ping' });
  store.set('names', r.names);
  const who = r.names.find(n => n.toLowerCase() === link.who.toLowerCase());
  if (who) return choose(who);
  $('names').replaceChildren(...r.names.map(n => {
    const b = document.createElement('button'); b.className = 'glass'; b.textContent = n; b.onclick = () => choose(n); return b;
  }));
  show('pick');
}
async function submitSetup(ev) {
  ev.preventDefault();
  const text = $('setupLink').value.trim(), key = $('setupKey').value.trim();
  const link = readLink(text) || (isScriptURL(text) && key ? { script: text, key, who: '' } : null);
  const err = t => { $('setupError').textContent = t; $('setupError').hidden = !t; };
  if (!link) return err('Paste the whole personal link, or the web app URL ending in /exec together with the key.');
  err('');
  try { await connect(link); } catch (e) { store.clear(); err(e.message); }
}
async function disconnect() {
  if (!confirm('Disconnect this phone? Your shared library isn’t affected.')) return;
  store.clear();
  if ('caches' in window) await caches.delete(PHOTOS);
  history.replaceState(null, '', location.pathname);
  location.reload();
}

async function start() {
  const link = readLink(location.href);
  const same = link && link.script === store.get('script') && link.key === store.get('key') && store.get('who');
  if (link && !same) {
    show('today'); render(null); $('emptyText').textContent = 'Connecting…'; $('retry').hidden = true;
    try { await connect(link); } catch (e) {
      store.clear(); show('setup'); $('setupLink').value = location.href;
      $('setupError').textContent = e.message; $('setupError').hidden = false;
    }
  } else if (store.get('who')) { show('today'); await refresh(); }
  else show('setup');
}

$('setupForm').onsubmit = submitSetup;
$('addForm').onsubmit = addSpark;
$('answer').oninput = () => setWorking(working);
$('save').onclick = saveToJournal;
$('yes').onclick = confirmSaved;
$('no').onclick = notSaved;
$('skip').onclick = () => swap('skip');
$('another').onclick = () => swap('another');
$('retry').onclick = refresh;
$('openAdd').onclick = openAdd;
$('openSettings').onclick = openSettings;
$('refresh').onclick = () => { $('settings').close(); refresh(); };
$('disconnect').onclick = disconnect;
$('sWho').onchange = e => choose(e.target.value);
$('sPhoto').onchange = e => store.set('sendPhoto', e.target.checked);
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
// Reopened later, perhaps on a new day.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && store.get('who') && (!entry || entry.date !== today() || Date.now() - store.get('synced', 0) > 3600000)) refresh();
});
addEventListener('online', () => { if (store.get('who')) refresh(); });
if ('serviceWorker' in navigator && !window.ML_OPEN) navigator.serviceWorker.register('sw.js').catch(() => {});
start();
