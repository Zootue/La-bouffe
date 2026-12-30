/*
 * La bouffe — grocery list and cost report.
 *
 * Everything is kept on the phone first, so the app works with no signal. Each change also
 * goes into an outbox; when there is a connection the outbox is sent to the Google Sheet
 * (config.js has the address) and the Sheet's data comes back.
 */
(function () {
'use strict';
var API = window.LA_BOUFFE_API || '';
var KEY = { data: 'laBouffe.data', purchases: 'laBouffe.purchases', outbox: 'laBouffe.outbox', token: 'laBouffe.token' };

/* ---------- helpers ---------- */
function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function money(c) { return '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function toPrice(v) { var n = Number(v); return v === '' || v == null || !isFinite(n) || n < 0 ? null : Math.round(n * 100) / 100; }
function toQty(v) { var n = Number(v); return n > 0 ? n : 1; }
function cents(r) { return r.price == null ? null : Math.round(Math.round(r.price * 100) * r.qty); } // line total
function qtyTxt(q) { return String(Math.round(q * 1000) / 1000); }
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function parseYmd(s) { var p = String(s).split('-').map(Number); return p[0] && p[1] && p[2] ? new Date(p[0], p[1] - 1, p[2]) : null; }
function fmt(d, o) { return d.toLocaleDateString('en-US', o); }
function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
function newId(p) { var a = crypto.getRandomValues(new Uint32Array(2)); return p + Date.now().toString(36) + a[0].toString(36) + a[1].toString(36); }
function sum(list, f) { return list.reduce(function (a, x) { return a + f(x); }, 0); }
var toastTimer;
function toast(msg) { var t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 2800); }

/* ---------- data on the phone ---------- */
// Each collection is { id: record }.
function empty() { return { stores: {}, items: {}, sections: {}, settings: {}, purchases: {} }; }
var D = empty(), outbox = {}, seq = 0, storageFull = false;

function readKey(k, fallback) { try { return JSON.parse(localStorage.getItem(k)) || fallback; } catch (e) { return fallback; } }
function writeKey(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); storageFull = false; }
  catch (e) { storageFull = true; }
}
function loadLocal() {
  D = Object.assign(empty(), readKey(KEY.data, {}));
  D.purchases = readKey(KEY.purchases, {});
  outbox = readKey(KEY.outbox, {});
  Object.keys(outbox).forEach(function (k) { seq = Math.max(seq, outbox[k].seq); });
}
function saveLocal(purchasesToo) {
  writeKey(KEY.outbox, outbox);
  writeKey(KEY.data, { stores: D.stores, items: D.items, sections: D.sections, settings: D.settings });
  if (purchasesToo) writeKey(KEY.purchases, D.purchases);
}
// changes: [{ t, id, v }] or [{ t, id, del: true }]
function commit(changes) {
  changes.forEach(function (c) {
    if (c.del && c.t === 'items') dropPhoto(c.id);
    if (c.del) delete D[c.t][c.id]; else D[c.t][c.id] = c.v;
    outbox[c.t + '|' + c.id] = c.del ? { t: c.t, id: c.id, del: true, seq: ++seq } : { t: c.t, id: c.id, v: c.v, seq: ++seq };
  });
  saveLocal(changes.some(function (c) { return c.t === 'purchases'; }));
  renderAll();
  scheduleSync(800);
}
function put(t, v) { commit([{ t: t, id: v.id, v: v }]); }

function list(t) { return Object.keys(D[t]).map(function (k) { return D[t][k]; }); }
function stores() { return list('stores').sort(function (a, b) { return a.position - b.position; }); }
function store(id) { return id && D.stores[id]; }
function weekStart() { return D.settings.week_start && D.settings.week_start.value === '1' ? 1 : 0; }
function sectionFor(name) {
  var r = D.sections[normName(name)];
  return r && SECTIONS.indexOf(r.section) >= 0 ? r.section : autoSection(name);
}
function sectionOf(r) { return SECTIONS.indexOf(r.section) >= 0 ? r.section : 'Other'; }

/* ---------- item photos ---------- */
// One photo per item (photos.js keeps them on the phone). They travel apart from the other data,
// a few at a time, so everyday syncing stays quick. photosOn: does the Sheet's script store photos?
var P = {}, photoUrls = {}, photosOn = null;
function photoUrl(id) {
  var r = P[id]; if (!r || r.del) return '';
  if (!photoUrls[id]) photoUrls[id] = PhotoStore.toUrl(r.data);
  return photoUrls[id];
}
function forgetUrl(id) { if (photoUrls[id]) URL.revokeObjectURL(photoUrls[id]); delete photoUrls[id]; }
function keepPhoto(r) { P[r.id] = r; forgetUrl(r.id); return PhotoStore.put(r).catch(function () { storageFull = true; renderSync(); }); }
function dropPhoto(id) { if (!P[id]) return; delete P[id]; forgetUrl(id); PhotoStore.remove(id).catch(function () {}); }
function setPhoto(id, data) { // data: '' removes the photo
  if (data) keepPhoto({ id: id, updated: Date.now(), data: data, dirty: true });
  else if (P[id]) keepPhoto({ id: id, updated: Date.now(), del: true, dirty: true });
}
function dirtyPhotos() { return Object.keys(P).filter(function (id) { return P[id].dirty; }); }
function unsent() { return Object.keys(outbox).length + dirtyPhotos().length; }
function loadPhotos() {
  return PhotoStore.all().then(function (rows) {
    Object.keys(photoUrls).forEach(forgetUrl);
    P = {}; rows.forEach(function (r) { P[r.id] = r; });
    renderAll();
  }).catch(function () {}); // no photo storage in this browser: photos last until the app is closed
}
var photosReady = loadPhotos();
// index: { item id: updated } for every photo in the Sheet; undefined from a script without photos.
function syncPhotos(index, asked) {
  photosOn = !!index;
  Object.keys(P).forEach(function (id) { if (!D.items[id] || (index && !P[id].dirty && !index[id])) dropPhoto(id); });
  if (!index) return;
  var send = dirtyPhotos(), get = Object.keys(index).filter(function (id) { return D.items[id] && !(P[id] && (P[id].dirty || P[id].updated === index[id])); });
  function next() {
    var some = send.splice(0, 5).map(function (id) { return P[id]; }).filter(Boolean), want = some.length ? [] : get.splice(0, 10);
    if (!some.length && !want.length) return;
    return call({
      action: 'photos', token: asked, get: want, del: some.filter(function (r) { return r.del; }).map(function (r) { return r.id; }),
      put: some.filter(function (r) { return !r.del; }).map(function (r) { return { id: r.id, updated: r.updated, data: r.data }; })
    }).then(function (res) {
      if (token() !== asked) return;
      if (!res.ok) throw new Error(res.error || 'Photos were not saved.');
      some.forEach(function (r) { // unless it was changed again while sending
        if (P[r.id] !== r) return;
        if (r.del) dropPhoto(r.id); else { r.dirty = false; PhotoStore.put(r).catch(function () {}); }
      });
      (res.photos || []).forEach(function (r) { if (D.items[r.id] && !(P[r.id] && P[r.id].dirty)) keepPhoto({ id: r.id, updated: r.updated, data: r.data, dirty: false }); });
      renderAll();
      return next();
    });
  }
  return next();
}

/* ---------- sync with the Google Sheet ---------- */
var syncTimer, busy = false, again = false, trouble = '', wait = 0, lastSync = 0;
function token() { var t = readKey(KEY.token, null); return t && t.expires > Date.now() ? t.token : null; }
function call(body) {
  var stop = new AbortController(), timer = setTimeout(function () { stop.abort(); }, 45000);
  return fetch(API, { method: 'POST', body: JSON.stringify(body), redirect: 'follow', signal: stop.signal })
    .then(function (r) { if (!r.ok) throw new Error('The Google Sheet answered with error ' + r.status + '.'); return r.json(); })
    .catch(function (e) { throw e instanceof SyntaxError ? new Error('The Google Sheet link gave an unexpected answer.') : e instanceof TypeError || e.name === 'AbortError' ? new Error('offline') : e; })
    .finally(function () { clearTimeout(timer); });
}
function scheduleSync(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); renderSync(); }
function sync() {
  clearTimeout(syncTimer);
  if (!API || !token()) { renderSync(); return; }
  if (busy) { again = true; return; }
  busy = true; renderSync();
  var sent = Object.keys(outbox).map(function (k) { return { k: k, op: outbox[k] }; });
  var asked = token();
  call({ action: 'sync', token: asked, ops: sent.map(function (s) { return { t: s.op.t, id: s.op.id, v: s.op.v, del: s.op.del }; }) }).then(function (res) {
    if (token() !== asked) return; // signed out meanwhile
    if (!res.ok) {
      if (res.error === 'signin') { localStorage.removeItem(KEY.token); return; }
      throw new Error(res.error || 'Not saved');
    }
    // Drop what was saved, unless it was changed again while sending.
    sent.forEach(function (s) { if (outbox[s.k] && outbox[s.k].seq === s.op.seq) delete outbox[s.k]; });
    var fresh = empty();
    Object.keys(fresh).forEach(function (t) { (res.data[t] || []).forEach(function (r) { fresh[t][r.id] = r; }); });
    Object.keys(outbox).forEach(function (k) { var o = outbox[k]; if (o.del) delete fresh[o.t][o.id]; else fresh[o.t][o.id] = o.v; });
    D = fresh; trouble = ''; wait = 0; lastSync = Date.now();
    saveLocal(true); renderAll();
    return photosReady.then(function () { if (token() === asked) return syncPhotos(res.photos, asked); });
  }).catch(function (e) {
    trouble = e.message; wait = Math.min(120000, wait ? wait * 2 : 8000);
  }).then(function () {
    busy = false; renderAll();
    if (again) { again = false; scheduleSync(300); }
    else if (trouble) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, wait); }
  });
}
function renderSync() {
  var n = photosOn ? unsent() : Object.keys(outbox).length, el = $('sync'), b = $('banner'), t = '', warn = false, msg = '';
  if (!API) t = 'On this phone only';
  else if (!token()) {
    t = 'Not signed in'; warn = true;
    msg = 'Changes stay on this phone until you <button data-signin>sign in</button>.';
  }
  else if (busy) t = 'Syncing…';
  else if (trouble === 'offline') t = n ? 'Offline · ' + plural(n, 'change') + ' waiting' : 'Offline';
  else if (trouble) { t = 'Not synced'; warn = true; msg = 'Could not save to your Google Sheet: ' + esc(trouble) + ' Your changes are kept on this phone and will be sent again.'; }
  else t = n ? plural(n, 'change') + ' waiting' : lastSync ? 'Synced' : '';
  if (storageFull) { warn = true; msg = 'This phone could not store your latest change. Free some space, and keep the app open until it shows Synced.'; }
  el.textContent = t; el.classList.toggle('warn', warn);
  b.innerHTML = msg; b.hidden = !msg;
}
$('sync').onclick = function () { if (API && !token()) openSignIn(); else sync(); };
window.addEventListener('online', function () { sync(); });
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') sync(); });
window.addEventListener('storage', function (e) { if (!e.key || e.key.indexOf('laBouffe.') === 0) { loadLocal(); renderAll(); loadPhotos(); } });

/* ---------- sign-in ---------- */
function openSignIn() { $('sgPass').value = ''; $('sgMsg').textContent = ''; openSheet('signSheet'); setTimeout(function () { $('sgPass').focus(); }, 30); }
document.addEventListener('click', function (e) { if (e.target.closest('[data-signin]')) openSignIn(); });
onSubmit('signSheet', function () {
  var btn = $('sgBtn'); btn.disabled = true; $('sgMsg').textContent = '';
  call({ action: 'login', passcode: $('sgPass').value }).then(function (res) {
    if (!res.ok) {
      throw new Error(res.error === 'wrong' ? 'Wrong passcode. ' + (res.triesLeft === 1 ? '1 try' : res.triesLeft + ' tries') + ' left before a 15-minute lock.'
        : res.error === 'locked' ? 'Too many wrong tries. Try again in ' + plural(res.minutes, 'minute') + '.'
        : res.error === 'nopasscode' ? 'No passcode is set yet. In the Google Sheet, choose La bouffe › Set passcode.' : res.error || 'Sign-in failed.');
    }
    writeKey(KEY.token, { token: res.token, expires: res.expires });
    trouble = ''; closeSheets(); sync();
  }).catch(function (e) { $('sgMsg').textContent = e.message === 'offline' ? 'Could not reach the Google Sheet. Check your connection.' : e.message; })
    .then(function () { btn.disabled = false; });
});
function renderAccount() {
  var el = $('account'), n = unsent(), waiting = photosOn ? n : Object.keys(outbox).length;
  if (!API) { el.innerHTML = '<div class="fld">Google Sheet</div><div class="mini">Not linked yet. Your list and purchases are kept on this phone only.</div>'; return; }
  if (!token()) { el.innerHTML = '<div class="fld">Google Sheet</div><div class="actions" style="margin-top:8px"><button class="btn primary" data-signin>Sign in</button></div>'; return; }
  el.innerHTML = '<div class="fld">Google Sheet</div><div class="mini">' + (waiting ? plural(waiting, 'change') + ' waiting to be saved.' : photosOn === false && n ? 'Your list is saved.' : 'Everything is saved.') +
    (photosOn === false ? '<br>Photos stay on this phone only until the Sheet\'s script is updated.' : '') + '</div>' +
    '<div class="actions" style="margin-top:10px"><button class="btn" id="outOne">Sign out this phone</button><button class="btn" id="outAll">Sign out all devices</button></div>' +
    '<div class="mini">Signing out clears the list from this phone. It stays in your Google Sheet.</div>';
  $('outOne').onclick = function () { armed(this, n ? 'Lose ' + plural(n, 'unsaved change') + '?' : 'Tap again to sign out', clearPhone); };
  $('outAll').onclick = function () {
    armed(this, n ? 'Lose ' + plural(n, 'unsaved change') + '?' : 'Tap again to sign out all', function () {
      call({ action: 'signOutAll', token: token() }).then(function (r) { if (!r.ok) throw new Error(r.error); clearPhone(); toast('All devices are signed out'); })
        .catch(function () { toast('Could not reach the Google Sheet. Nobody was signed out.'); });
    });
  };
}
function clearPhone() {
  Object.keys(KEY).forEach(function (k) { localStorage.removeItem(KEY[k]); });
  Object.keys(photoUrls).forEach(forgetUrl); P = {}; photosOn = null; PhotoStore.clear().catch(function () {});
  D = empty(); outbox = {}; trouble = ''; lastSync = 0; clearTimeout(syncTimer); renderAll();
}
// First tap asks, second tap acts.
function armed(btn, ask, act) {
  if (btn.dataset.armed) { act(); return; }
  btn.dataset.armed = '1'; btn.textContent = ask;
}
function disarm(btn, label) { delete btn.dataset.armed; btn.textContent = label; }

/* ---------- views ---------- */
var view = 'list', filter = '', period = 'week', anchor = new Date(), nextPrice = null;
document.querySelector('.tabs').onclick = function (e) {
  var b = e.target.closest('[data-view]'); if (!b) return;
  view = b.dataset.view;
  document.querySelectorAll('.tabs button').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); $('view-' + x.dataset.view).hidden = x !== b; });
  renderAll(); window.scrollTo(0, 0);
};
function renderAll() { renderSync(); renderList(); renderCart(); renderReport(); renderStores(); }

/* ---------- list ---------- */
function visible() {
  return list('items').filter(function (it) {
    var tags = it.storeIds.filter(store);
    return !filter || !tags.length || tags.indexOf(filter) >= 0;
  });
}
function renderList() {
  if (view !== 'list') return;
  if (drag) return; // a sync that lands mid-drag waits; dropping the item draws the list again
  if (filter && !store(filter)) filter = '';
  var all = stores(), st = store(filter), items = visible(), html = '';
  $('storeChips').innerHTML = all.length ? [{ id: '', name: 'All stores' }].concat(all).map(function (s) {
    return '<button class="chip" data-filter="' + esc(s.id) + '" aria-pressed="' + (filter === s.id) + '">' + esc(s.name) + '</button>';
  }).join('') : '';
  $('addHint').textContent = st ? 'Showing items tagged ' + st.name + ', plus untagged items. New items get tagged ' + st.name + '.' : all.length ? '' : 'Add the stores you shop on the Stores tab to tag items by store.';
  if (!items.length) {
    $('listBody').innerHTML = list('items').length
      ? '<div class="blank"><h3>Nothing for this store</h3>Switch to All stores, or add an item above.</div>'
      : '<div class="blank"><h3>Your list is empty</h3>Type an item above and press Add. It goes into its store section by itself. Tap an item to change its section, quantity, price or stores, or add a photo. Drag the two lines at the right of an item to move it up or down in its section.</div>';
    return;
  }
  sectionOrder(filter).forEach(function (sec) {
    var g = items.filter(function (i) { return sectionOf(i) === sec; });
    if (!g.length) return;
    g.sort(function (a, b) { return (a.inCart ? 1 : 0) - (b.inCart ? 1 : 0) || a.created - b.created; });
    var ticked = g.filter(function (i) { return i.inCart; }).length;
    var priced = g.filter(function (i) { return i.price != null; });
    html += '<div class="section"><div class="aisle"><h2>' + esc(sec) + '</h2><span class="meta">' + plural(g.length, 'item') + (priced.length ? ' · <span class="mono">' + money(sum(priced, cents)) + '</span>' : '') + '</span></div><div class="rows">';
    g.forEach(function (it) {
      var tags = it.storeIds.map(store).filter(Boolean), id = esc(it.id), many = it.qty !== 1, pic = photoUrl(it.id);
      var labels = tags.length ? tags.map(function (t) { return t.name; }) : all.length ? ['All Stores'] : [];
      html += '<div class="row' + (it.inCart ? ' done' : '') + (pic ? ' pic' : '') + '" data-row="' + id + '">' +
        '<button class="cb" role="checkbox" aria-checked="' + !!it.inCart + '" aria-label="In cart: ' + esc(it.name) + '" data-toggle="' + id + '"><i>' + (it.inCart ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5"><path d="M5 12l5 5 9-10"/></svg>' : '') + '</i></button>' +
        (pic ? '<button class="thumb" data-photo="' + id + '" aria-label="Photo of ' + esc(it.name) + '"><img src="' + pic + '" alt="" decoding="sync"></button>' : '') +
        '<button class="rowmain" data-edit="' + id + '"><div class="nm">' + esc(it.name) + (many ? ' <span>× ' + qtyTxt(it.qty) + '</span>' : '') + '</div>' +
        (labels.length || (many && it.price != null) ? '<div class="sub">' + labels.map(function (t) { return '<span class="stag">' + esc(t) + '</span>'; }).join('') + (many && it.price != null ? '<span>' + money(it.price * 100) + ' each</span>' : '') + '</div>' : '') + '</button>' +
        '<button class="ptag' + (it.price == null ? ' none' : '') + '" data-edit="' + id + '" data-price aria-label="Price for ' + esc(it.name) + '">' + (it.price == null ? '+ price' : money(cents(it))) + '</button>' +
        ((it.inCart ? ticked : g.length - ticked) > 1 ? '<button class="grip" data-move="' + id + '" aria-label="Move ' + esc(it.name) + '. Drag, or use the up and down arrow keys."><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 8h14M5 16h14"/></svg></button>' : '<span></span>') + '</div>';
    });
    html += '</div></div>';
  });
  $('listBody').innerHTML = html;
}
$('storeChips').onclick = function (e) { var b = e.target.closest('[data-filter]'); if (b) { filter = b.dataset.filter; renderList(); renderCart(); } };
$('listBody').onclick = function (e) {
  var t = e.target.closest('[data-toggle]'), ed = e.target.closest('[data-edit]');
  if (t && D.items[t.dataset.toggle]) { var it = D.items[t.dataset.toggle]; put('items', Object.assign({}, it, { inCart: !it.inCart })); }
  else if (e.target.closest('[data-photo]')) openPhoto(e.target.closest('[data-photo]').dataset.photo);
  else if (ed) openItem(ed.dataset.edit, 'price' in ed.dataset);
};

/* ---------- move an item within its section ---------- */
// The order is each item's "created" number, which already syncs with the Sheet: a moved item gets
// a number between its new neighbours. Ticked items stay below unticked ones.
var drag = null;
function bySort(a, b) { return a.created - b.created; }
function peers(row) { // the rows this one can trade places with
  return Array.from(row.parentNode.children).filter(function (x) { return x.classList.contains('done') === row.classList.contains('done'); });
}
function moveItem(id, prev, next) { // prev, next: ids of the items shown above and below the new place
  var it = D.items[id]; if (!it) return;
  // Items hidden by the store filter count too, so they keep their places.
  var all = list('items').filter(function (i) { return i.id !== id && sectionOf(i) === sectionOf(it); }).sort(bySort);
  var ids = all.map(function (i) { return i.id; }), at = next ? ids.indexOf(next) : ids.indexOf(prev) + 1;
  if (at < 0 || (!next && !at)) return; // the neighbour left the list meanwhile
  var lo = at ? all[at - 1].created : null, hi = at < all.length ? all[at].created : null, n;
  if (hi == null) n = Math.max(Date.now(), lo + 1);
  else if (lo == null) n = hi - 60000;
  else n = Math.floor((lo + hi) / 2);
  if (lo == null || hi == null || (n > lo && n < hi)) { put('items', Object.assign({}, it, { created: n })); return; }
  all.splice(at, 0, it); // no room between the two: space the whole section out again
  var end = Math.max.apply(null, all.map(function (i) { return i.created; }));
  commit(all.map(function (i, k) { return { t: 'items', id: i.id, v: Object.assign({}, i, { created: end - (all.length - 1 - k) * 60000 }) }; }));
}
function moveTo(id, others, to) { moveItem(id, others[to - 1], others[to]); }
$('listBody').addEventListener('pointerdown', function (e) {
  var grip = e.target.closest('[data-move]'); if (!grip || drag || e.button || !e.isPrimary) return;
  var row = grip.closest('.row'), rows = peers(row), boxes = rows.map(function (x) { var b = x.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, mid: (b.top + b.bottom) / 2 }; });
  var from = rows.indexOf(row);
  drag = { id: grip.dataset.move, pointer: e.pointerId, row: row, rows: rows, boxes: boxes, from: from, to: from, y0: e.clientY, y: e.clientY, scroll0: window.scrollY, moved: false,
    ceil: document.querySelector('header.top').getBoundingClientRect().bottom, floor: $('cartbar').getBoundingClientRect().top };
  try { grip.setPointerCapture(e.pointerId); } catch (x) {}
  row.classList.add('drag'); row.parentNode.classList.add('sorting');
  drag.frame = requestAnimationFrame(dragScroll);
});
function dragDraw() {
  var d = drag, me = d.boxes[d.from], dy = d.y - d.y0 + window.scrollY - d.scroll0;
  if (Math.abs(dy) > 4) d.moved = true;
  dy = Math.max(d.boxes[0].top - me.top, Math.min(d.boxes[d.boxes.length - 1].bottom - me.bottom, dy)); // never leaves its section
  var tall = me.bottom - me.top; d.to = d.from;
  d.rows.forEach(function (x, i) {
    if (i === d.from) { x.style.transform = 'translateY(' + dy + 'px)'; return; }
    var up = i > d.from && me.bottom + dy > d.boxes[i].mid, down = i < d.from && me.top + dy < d.boxes[i].mid;
    if (up) d.to++; if (down) d.to--;
    x.style.transform = up ? 'translateY(' + -tall + 'px)' : down ? 'translateY(' + tall + 'px)' : '';
  });
}
function dragScroll() { // scrolls while the item is held near the top or bottom of the screen
  if (!drag) return;
  var first = drag.boxes[0].top + drag.scroll0 - window.scrollY, last = drag.boxes[drag.boxes.length - 1].bottom + drag.scroll0 - window.scrollY;
  var step = drag.y < drag.ceil + 50 && first < drag.ceil + 10 ? -8 : drag.y > drag.floor - 50 && last > drag.floor - 10 ? 8 : 0;
  if (step && drag.moved) { window.scrollBy(0, step); dragDraw(); }
  drag.frame = requestAnimationFrame(dragScroll);
}
function dragEnd(e, keep) {
  if (!drag || drag.done || e.pointerId !== drag.pointer) return;
  var d = drag; d.done = true; cancelAnimationFrame(d.frame);
  // Redraw once the touch has finished, so the handle isn't removed while the finger is still on it.
  setTimeout(function () {
    drag = null;
    if (keep && d.to !== d.from) moveTo(d.id, d.rows.map(function (x) { return x.dataset.row; }).filter(function (x) { return x !== d.id; }), d.to);
    else if (keep && !d.moved) toast('Drag up or down to move this item');
    renderList();
  }, 0);
}
window.addEventListener('pointermove', function (e) { if (drag && !drag.done && e.pointerId === drag.pointer) { drag.y = e.clientY; dragDraw(); } });
window.addEventListener('pointerup', function (e) { dragEnd(e, true); });
window.addEventListener('pointercancel', function (e) { dragEnd(e, false); });
$('listBody').addEventListener('keydown', function (e) {
  var grip = e.target.closest('[data-move]'), by = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (!grip || !by || drag) return;
  e.preventDefault();
  var row = grip.closest('.row'), id = grip.dataset.move, ids = peers(row).map(function (x) { return x.dataset.row; }), to = ids.indexOf(id) + by;
  if (to < 0 || to >= ids.length) return;
  moveTo(id, ids.filter(function (x) { return x !== id; }), to);
  var again = Array.from(document.querySelectorAll('[data-move]')).filter(function (x) { return x.dataset.move === id; })[0]; if (again) again.focus();
});

function renderCart() {
  var bar = $('cartbar'), inCart = visible().filter(function (i) { return i.inCart; });
  bar.hidden = view !== 'list' || !list('items').length;
  var none = inCart.filter(function (i) { return i.price == null; }).length;
  $('cartSum').innerHTML = inCart.length
    ? 'In cart: ' + plural(inCart.length, 'item') + ' · <b class="mono">' + money(sum(inCart, cents)) + '</b>' + (none ? '<br><span class="w">' + none + ' without a price</span>' : '')
    : 'Tick items as they go in your cart.';
  $('finishBtn').disabled = !inCart.length;
}

/* ---------- add an item ---------- */
var SIZE = /^(lbs?|pounds?|oz|ounces?|packs?|pk|ct|count|gal|gallons?|dozen|liters?|litres?|l|ml|g|kg|qt|quarts?|pt|pints?|inch|in)\b/i;
function parseEntry(raw) { // "2 avocados" or "avocados x2"; "12 pack soda" stays a name
  var s = raw.trim(), m;
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*x?\s+(\D.*)$/i)) && +m[1] > 0 && !SIZE.test(m[2])) return { name: m[2].trim(), qty: +m[1] };
  if ((m = s.match(/^(.+?)\s+x\s*(\d+(?:\.\d+)?)$/i)) && +m[2] > 0) return { name: m[1], qty: +m[2] };
  return { name: s, qty: 1 };
}
$('addForm').onsubmit = function (e) {
  e.preventDefault();
  var p = parseEntry($('addName').value); if (!p.name) return;
  var it = { id: newId('i'), name: p.name, qty: p.qty, section: sectionFor(p.name), storeIds: filter ? [filter] : [], price: nextPrice, inCart: false, created: Date.now() };
  $('addName').value = ''; clearScan();
  put('items', it);
  toast('Added to ' + it.section);
  $('addName').focus();
};

/* ---------- camera prices ---------- */
var camBox = null, camRun = 0;
$('addCam').onclick = function () { shoot($('addScan')); };
$('isCam').onclick = function () { shoot($('isScan')); };
function shoot(box) { camBox = box; $('camInput').value = ''; $('camInput').click(); }
function clearScan() { camRun++; nextPrice = null; $('addScan').innerHTML = ''; $('isScan').innerHTML = ''; }
$('camInput').onchange = function () {
  var f = this.files && this.files[0], box = camBox; if (!f) return;
  clearScan();
  var run = camRun, src = URL.createObjectURL(f);
  function show(html) { if (run === camRun) box.innerHTML = '<div class="scan"><div class="shot"><img src="' + src + '" alt="Your photo"><div>' + html + '</div></div></div>'; }
  var dismiss = '<button type="button" class="btn ghost" data-scan="x">Dismiss</button>';
  show('Reading the photo…');
  PriceReader.read(f).then(function (found) {
    if (!found.length) { show('No price found. Get closer so the price tag fills most of the photo, and hold steady, or type the price.<div class="picks">' + dismiss + '</div>'); return; }
    show('Tap the price that matches the tag:<div class="picks">' + found.map(function (p) {
      var note = p.per === 'lb' ? 'per lb' : p.per === 'oz' ? 'unit price?' : p.per || (p.sure ? '' : 'double-check');
      return '<button type="button" class="pick" data-scan="' + p.price.toFixed(2) + '">$' + p.price.toFixed(2) + (note ? '<small>' + esc(note) + '</small>' : '') + '</button>';
    }).join('') + dismiss + '</div>');
  }).catch(function (e) {
    show((e && e.message === 'offline' ? 'The price reader has not been downloaded yet. Connect once, then it works offline.' : 'That photo could not be read. Try again, or type the price.') + '<div class="picks">' + dismiss + '</div>');
  });
};
document.addEventListener('click', function (e) {
  var b = e.target.closest('[data-scan]'); if (!b) return;
  var v = b.dataset.scan, adding = !!b.closest('#addScan');
  clearScan();
  if (v === 'x') return;
  if (adding) {
    nextPrice = Number(v);
    $('addScan').innerHTML = '<div class="scan">The next item you add will be priced <b class="mono">$' + v + '</b>. <button type="button" class="btn ghost" data-scan="x">Clear</button></div>';
    $('addName').focus();
  } else $('isPrice').value = v;
});

/* ---------- pop-up sheets ---------- */
var SHEETS = ['itemSheet', 'photoSheet', 'tripSheet', 'purSheet', 'signSheet'], editing = null;
function openSheet(id) { closeSheets(); $(id).hidden = false; }
function closeSheets() { SHEETS.forEach(function (s) { $(s).hidden = true; }); $('isScan').innerHTML = ''; photoRun++; }
function onSubmit(id, fn) { $(id).querySelector('form').onsubmit = function (e) { e.preventDefault(); fn(); }; }
document.addEventListener('click', function (e) { if (e.target.matches('[data-close]') || e.target.classList.contains('scrim')) closeSheets(); });
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheets(); });
function sectionOptions(sel) { return SECTIONS.map(function (c) { return '<option' + (c === sel ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join(''); }
function storeOptions(sel, none) { return '<option value="">' + esc(none || 'No store') + '</option>' + stores().map(function (s) { return '<option value="' + esc(s.id) + '"' + (s.id === sel ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join(''); }

/* an item's photo: chosen in the Edit item sheet, kept when the sheet is saved */
var newPhoto = null, photoRun = 0; // newPhoto: null = unchanged, '' = remove, else the new picture
function openPhoto(id) {
  if (!D.items[id] || !photoUrl(id)) return;
  editing = id; $('phTitle').textContent = D.items[id].name; $('phImg').src = photoUrl(id); $('phImg').alt = 'Photo of ' + D.items[id].name;
  openSheet('photoSheet');
}
$('phEdit').onclick = function () { openItem(editing); };
function renderPhoto(note) {
  var src = newPhoto === null ? photoUrl(editing) : newPhoto;
  $('isPhoto').hidden = $('isPhotoDel').hidden = !src;
  if (src) $('isPhoto').src = src; else $('isPhoto').removeAttribute('src');
  $('isPhotoNote').textContent = note || '';
}
$('isPhotoCam').onclick = function () { $('photoCam').value = ''; $('photoCam').click(); };
$('isPhotoPick').onclick = function () { $('photoPick').value = ''; $('photoPick').click(); };
$('isPhotoDel').onclick = function () { newPhoto = ''; renderPhoto(); };
$('photoCam').onchange = $('photoPick').onchange = function () {
  var f = this.files && this.files[0]; if (!f) return;
  var run = ++photoRun; $('isSave').disabled = true; $('isPhotoNote').textContent = 'Preparing the photo…';
  PhotoStore.shrink(f).then(function (data) { if (run === photoRun) { newPhoto = data; renderPhoto(); } })
    .catch(function () { if (run === photoRun) renderPhoto('That photo could not be opened. Try another one.'); })
    .then(function () { if (run === photoRun) $('isSave').disabled = false; });
};

/* edit an item */
var picked = [];
function openItem(id, price) {
  var it = D.items[id]; if (!it) return;
  clearScan(); editing = id; disarm($('isDel'), 'Delete');
  $('isName').value = it.name; $('isQty').value = qtyTxt(it.qty); $('isPrice').value = it.price == null ? '' : it.price.toFixed(2);
  $('isCat').innerHTML = sectionOptions(sectionOf(it));
  picked = it.storeIds.filter(store); renderPicked(); sectionNote();
  newPhoto = null; $('isSave').disabled = false; renderPhoto();
  openSheet('itemSheet');
  if (price) setTimeout(function () { $('isPrice').focus(); }, 30);
}
function renderPicked() {
  var all = stores();
  $('isStores').innerHTML = all.map(function (s) { return '<button type="button" class="chip" data-sid="' + esc(s.id) + '" aria-pressed="' + (picked.indexOf(s.id) >= 0) + '">' + esc(s.name) + '</button>'; }).join('');
  $('isStoresNote').textContent = !all.length ? 'Add stores on the Stores tab to tag this item.' : picked.length ? '' : 'No store selected: marked All Stores and shown under every store.';
}
$('isStores').onclick = function (e) {
  var b = e.target.closest('[data-sid]'); if (!b) return;
  var i = picked.indexOf(b.dataset.sid); if (i >= 0) picked.splice(i, 1); else picked.push(b.dataset.sid);
  renderPicked();
};
function sectionNote() {
  var name = $('isName').value.trim(), sec = $('isCat').value;
  $('isCatNote').textContent = sec === autoSection(name) ? 'Sorted automatically.' : 'Set by you. New "' + name + '" items will also go to ' + sec + '.';
}
$('isCat').onchange = $('isName').oninput = sectionNote;
onSubmit('itemSheet', function () {
  var it = D.items[editing], name = $('isName').value.trim(), sec = $('isCat').value, key = normName(name);
  if (!it) { closeSheets(); toast('That item is no longer on the list'); return; }
  if (!name) { $('isName').focus(); return; }
  var changes = [{ t: 'items', id: it.id, v: Object.assign({}, it, { name: name, qty: toQty($('isQty').value), price: toPrice($('isPrice').value), section: sec, storeIds: picked.slice() }) }];
  var rule = D.sections[key];
  if (key && sec !== autoSection(name)) { if (!rule || rule.section !== sec) changes.push({ t: 'sections', id: key, v: { id: key, section: sec } }); }
  else if (rule) changes.push({ t: 'sections', id: key, del: true });
  if (newPhoto !== null) setPhoto(it.id, newPhoto);
  closeSheets(); commit(changes);
});
$('isDel').onclick = function () { armed(this, 'Tap again to delete', function () { closeSheets(); commit([{ t: 'items', id: editing, del: true }]); }); };

/* finish a trip */
var trip = [];
$('finishBtn').onclick = function () {
  trip = visible().filter(function (i) { return i.inCart; }); if (!trip.length) return;
  var tags = {}; trip.forEach(function (i) { i.storeIds.filter(store).forEach(function (s) { tags[s] = 1; }); }); tags = Object.keys(tags);
  // Ask for the store when it isn't clear, so a trip is never saved as "No store" by accident.
  var known = filter || (tags.length === 1 ? tags[0] : '');
  $('tsStore').innerHTML = storeOptions(known, 'Choose a store…') + '<option value="none"' + (stores().length ? '' : ' selected') + '>No store</option>';
  $('tsDate').value = ymd(new Date()); $('tsKeep').checked = false;
  var none = trip.filter(function (i) { return i.price == null; }).length;
  $('tsList').innerHTML = '<table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Total</th></tr></thead><tbody>' +
    trip.map(function (i) { return '<tr><td>' + esc(i.name) + '</td><td class="n">' + qtyTxt(i.qty) + '</td><td class="n">' + (i.price == null ? '—' : money(cents(i))) + '</td></tr>'; }).join('') +
    '<tr><td><b>Total</b></td><td></td><td class="n">' + money(sum(trip, cents)) + '</td></tr></tbody></table>' +
    (none ? '<div class="warnline">' + plural(none, 'item') + ' without a price will be recorded but left out of the total. You can add the price later from the report.</div>' : '');
  openSheet('tripSheet');
};
onSubmit('tripSheet', function () {
  var s = store($('tsStore').value), date = $('tsDate').value, keep = $('tsKeep').checked, changes = [], n = 0;
  trip.forEach(function (it) {
    if (!D.items[it.id]) return; // already finished on another phone
    n++;
    var p = { id: newId('p'), date: date, name: it.name, section: sectionOf(it), storeId: s ? s.id : '', storeName: s ? s.name : '', qty: it.qty, price: it.price, created: Date.now() + n };
    changes.push({ t: 'purchases', id: p.id, v: p });
    changes.push(keep ? { t: 'items', id: it.id, v: Object.assign({}, it, { inCart: false }) } : { t: 'items', id: it.id, del: true });
  });
  closeSheets(); if (n) commit(changes);
  toast(n ? 'Recorded ' + plural(n, 'purchase') : 'Those items were already recorded');
});

/* ---------- cost report ---------- */
var BARS = 6;
function startOf(d) {
  if (period === 'month') return new Date(d.getFullYear(), d.getMonth(), 1);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (period === 'week' ? (d.getDay() - weekStart() + 7) % 7 : 0));
}
function shift(d, n) { return period === 'month' ? new Date(d.getFullYear(), d.getMonth() + n, 1) : new Date(d.getFullYear(), d.getMonth(), d.getDate() + n * (period === 'week' ? 7 : 1)); }
function label(d) {
  if (period === 'day') return fmt(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  if (period === 'month') return fmt(d, { month: 'long', year: 'numeric' });
  var last = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 6), o = { month: 'short', day: 'numeric' };
  return fmt(d, d.getFullYear() === last.getFullYear() ? o : Object.assign({ year: 'numeric' }, o)) + ' – ' + fmt(last, Object.assign({ year: 'numeric' }, o));
}
function between(from) { var a = ymd(from), b = ymd(shift(from, 1)); return list('purchases').filter(function (p) { return p.date >= a && p.date < b; }); }
function storeName(p) { return store(p.storeId) ? store(p.storeId).name : p.storeName || 'No store'; }
function groupBy(rows, f) {
  var m = new Map();
  rows.forEach(function (p) { var k = f(p), g = m.get(k) || { k: k, n: 0, c: 0, u: 0 }; g.n++; if (p.price == null) g.u++; else g.c += cents(p); m.set(k, g); });
  return Array.from(m.values()).sort(function (a, b) { return b.c - a.c; });
}
function renderReport() {
  if (view !== 'report') return;
  document.querySelectorAll('#periodSeg button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.period === period)); });
  var start = startOf(anchor), rows = between(start).sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : b.created - a.created; });
  $('pLabel').textContent = label(start);
  $('nextP').disabled = start >= startOf(new Date());
  var total = sum(rows, cents), none = rows.filter(function (p) { return p.price == null; }).length;
  var bars = []; for (var i = 1 - BARS; i <= 0; i++) { var s = shift(start, i); bars.push({ s: s, c: sum(between(s), cents) }); }
  var name = period === 'day' ? 'days' : period + 's';
  var chart = '<h3 class="sh">Last ' + BARS + ' ' + name + '</h3><div class="chart">' + drawBars(bars) + '</div>';
  var head = '<div class="total"><span class="cap">Spent</span><span class="big">' + money(total) + '</span></div>';
  if (!rows.length) {
    $('reportBody').innerHTML = '<div class="receipt">' + head + '<div class="facts">No purchases recorded for this ' + period + '.</div>' + chart + '</div>' +
      (list('purchases').length ? '' : '<div class="blank">Tick items as they go in your cart, then tap <b>Finish trip</b> on your list. They show up here.</div>');
    return;
  }
  var trips = new Set(rows.map(function (p) { return p.date + '|' + storeName(p); })).size, byStore = groupBy(rows, storeName), bySec = groupBy(rows, sectionOf);
  function table(g, title) {
    return '<h3 class="sh">By ' + title.toLowerCase() + '</h3><table><thead><tr><th>' + title + '</th><th class="n">Items</th><th class="n">Spent</th><th class="n">Share</th></tr></thead><tbody>' + g.map(function (r) {
      var pc = total ? 100 * r.c / total : 0;
      return '<tr><td>' + esc(r.k) + (r.u ? '<small class="w">' + r.u + ' without a price</small>' : '') + '<div class="bar"><i style="width:' + pc.toFixed(1) + '%"></i></div></td><td class="n">' + r.n + '</td><td class="n">' + money(r.c) + '</td><td class="n">' + Math.round(pc) + '%</td></tr>';
    }).join('') + '</tbody></table>';
  }
  var day = '', lines = rows.map(function (p) {
    var h = p.date === day ? '' : '<tr><td colspan="2" class="dayhead">' + esc(parseYmd(p.date) ? fmt(parseYmd(p.date), { weekday: 'short', month: 'short', day: 'numeric' }) : p.date) + '</td></tr>'; day = p.date;
    return h + '<tr class="line" tabindex="0" data-pid="' + esc(p.id) + '"><td>' + esc(p.name) + '<small>' + esc(storeName(p)) + ' · ' + esc(sectionOf(p)) + (p.qty !== 1 ? ' · ' + qtyTxt(p.qty) + (p.price == null ? '' : ' × ' + money(p.price * 100)) : '') + '</small></td><td class="n' + (p.price == null ? ' w">no price' : '">' + money(cents(p))) + '</td></tr>';
  }).join('');
  $('reportBody').innerHTML = '<div class="receipt">' + head + '<div class="facts"><span>' + plural(rows.length, 'item') + '</span><span>' + plural(trips, 'trip') + '</span></div>' +
    (none ? '<div class="warnline">' + plural(none, 'item') + ' without a price ' + (none === 1 ? 'is' : 'are') + ' not in this total. Tap a line marked "no price" to add it.</div>' : '') +
    chart + table(byStore, 'Store') + table(bySec, 'Section') + '<h3 class="sh">Purchases</h3><table><tbody>' + lines + '</tbody></table>' +
    '<div class="actions"><button class="btn" id="copyRep">Copy summary</button><button class="btn" id="csvRep">Save as CSV</button></div></div>';
  $('copyRep').onclick = function () {
    var t = ['Grocery spending, ' + label(start), 'Total: ' + money(total) + ' (' + plural(rows.length, 'item') + ')'];
    if (none) t.push(plural(none, 'item') + ' without a price not included');
    t.push('', 'By store:'); byStore.forEach(function (r) { t.push('  ' + r.k + ': ' + money(r.c)); });
    t.push('', 'By section:'); bySec.forEach(function (r) { t.push('  ' + r.k + ': ' + money(r.c)); });
    navigator.clipboard.writeText(t.join('\n')).then(function () { toast('Summary copied'); }, function () { toast('Copying is blocked in this browser'); });
  };
  $('csvRep').onclick = function () {
    function q(v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }
    var out = [['Date', 'Item', 'Section', 'Store', 'Quantity', 'Unit price', 'Total']].concat(rows.slice().reverse().map(function (p) {
      return [p.date, p.name, sectionOf(p), storeName(p), qtyTxt(p.qty), p.price == null ? '' : p.price.toFixed(2), p.price == null ? '' : (cents(p) / 100).toFixed(2)];
    }));
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + out.map(function (r) { return r.map(q).join(','); }).join('\r\n')], { type: 'text/csv' }));
    a.download = 'la-bouffe-' + period + '-' + ymd(start) + '.csv'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
  };
}
function drawBars(bars) {
  var W = 360, H = 150, top = 22, bot = 24, bw = (W - 16) / BARS, max = Math.max.apply(null, bars.map(function (b) { return b.c; })) || 1;
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Spending over the last ' + BARS + ' periods"><line x1="8" x2="' + (W - 8) + '" y1="' + (H - bot) + '" y2="' + (H - bot) + '" stroke="var(--line)"/>' + bars.map(function (b, i) {
    var h = (H - top - bot) * b.c / max, x = 8 + i * bw + bw * .18, w = bw * .64, y = H - bot - h, cur = i === BARS - 1, mid = (x + w / 2).toFixed(1);
    return '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2" fill="var(' + (cur ? '--accent' : '--check') + ')" opacity="' + (cur ? 1 : .55) + '"/>' +
      '<text x="' + mid + '" y="' + (y - 6).toFixed(1) + '" text-anchor="middle">$' + Math.round(b.c / 100).toLocaleString('en-US') + '</text>' +
      '<text x="' + mid + '" y="' + (H - 8) + '" text-anchor="middle" font-weight="' + (cur ? 700 : 400) + '">' + (period === 'month' ? fmt(b.s, { month: 'short' }) : (b.s.getMonth() + 1) + '/' + b.s.getDate()) + '</text>';
  }).join('') + '</svg>';
}
$('periodSeg').onclick = function (e) { var b = e.target.closest('[data-period]'); if (b) { period = b.dataset.period; anchor = new Date(); renderReport(); } };
$('prevP').onclick = function () { anchor = shift(startOf(anchor), -1); renderReport(); };
$('nextP').onclick = function () { anchor = shift(startOf(anchor), 1); renderReport(); };
$('reportBody').onclick = function (e) { var r = e.target.closest('[data-pid]'); if (r) openPurchase(r.dataset.pid); };
$('reportBody').onkeydown = function (e) { var r = e.key === 'Enter' && e.target.closest('[data-pid]'); if (r) { e.preventDefault(); openPurchase(r.dataset.pid); } };

/* edit a purchase */
function openPurchase(id) {
  var p = D.purchases[id]; if (!p) return;
  editing = id; disarm($('psDel'), 'Delete');
  $('psName').value = p.name; $('psQty').value = qtyTxt(p.qty); $('psPrice').value = p.price == null ? '' : p.price.toFixed(2);
  $('psStore').innerHTML = storeOptions(p.storeId, p.storeName && !store(p.storeId) ? p.storeName + ' (removed)' : 'No store');
  $('psDate').value = p.date; $('psCat').innerHTML = sectionOptions(sectionOf(p));
  openSheet('purSheet');
}
onSubmit('purSheet', function () {
  var p = D.purchases[editing], name = $('psName').value.trim(), s = store($('psStore').value);
  if (!p) { closeSheets(); return; }
  if (!name) { $('psName').focus(); return; }
  var removed = p.storeName && !store(p.storeId);
  closeSheets();
  put('purchases', Object.assign({}, p, {
    name: name, qty: toQty($('psQty').value), price: toPrice($('psPrice').value), date: $('psDate').value, section: $('psCat').value,
    storeId: s ? s.id : removed ? p.storeId : '', storeName: s ? s.name : removed ? p.storeName : ''
  }));
});
$('psDel').onclick = function () { armed(this, 'Tap again to delete', function () { closeSheets(); commit([{ t: 'purchases', id: editing, del: true }]); }); };

/* ---------- stores ---------- */
function renderStores() {
  if (view !== 'stores') return;
  $('weekStart').value = String(weekStart());
  renderAccount();
  if ($('storesBody').contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // do not disturb typing
  var all = stores();
  $('storesBody').innerHTML = !all.length ? '<div class="blank"><h3>No stores yet</h3>Add each store you shop, then tag items with where you buy them.</div>' :
    '<div class="card">' + all.map(function (s) {
      var n = list('items').filter(function (i) { return i.storeIds.indexOf(s.id) >= 0; }).length;
      return '<div class="srow"><input value="' + esc(s.name) + '" data-rename="' + esc(s.id) + '" aria-label="Store name"><span class="cnt">' + plural(n, 'item') + '</span><button class="btn danger" data-remove="' + esc(s.id) + '">Remove</button></div>';
    }).join('') + '</div><div class="hint">Removing a store untags it from list items. Past purchases keep its name.</div>';
}
$('storeForm').onsubmit = function (e) {
  e.preventDefault();
  var name = $('storeName').value.trim(), all = stores(); if (!name) return;
  if (all.some(function (s) { return s.name.toLowerCase() === name.toLowerCase(); })) { toast('That store is already there'); return; }
  $('storeName').value = '';
  put('stores', { id: newId('s'), name: name, position: all.length ? all[all.length - 1].position + 1 : 1 });
};
$('storesBody').onchange = function (e) {
  var s = store(e.target.dataset.rename), v = e.target.value.trim(); if (!s) return;
  if (!v || v === s.name) { e.target.value = s.name; return; }
  // Items are sent too, so the store names shown in the Sheet's List tab stay right.
  commit([{ t: 'stores', id: s.id, v: Object.assign({}, s, { name: v }) }].concat(list('items').filter(function (i) { return i.storeIds.indexOf(s.id) >= 0; }).map(function (i) { return { t: 'items', id: i.id, v: i }; })));
  toast('Store renamed');
};
$('storesBody').onclick = function (e) {
  var b = e.target.closest('[data-remove]'); if (!b) return;
  armed(b, 'Tap again', function () {
    var id = b.dataset.remove;
    commit([{ t: 'stores', id: id, del: true }].concat(list('items').filter(function (i) { return i.storeIds.indexOf(id) >= 0; }).map(function (i) {
      return { t: 'items', id: i.id, v: Object.assign({}, i, { storeIds: i.storeIds.filter(function (x) { return x !== id; }) }) };
    })));
  });
};
$('weekStart').onchange = function () { put('settings', { id: 'week_start', value: this.value }); };

/* ---------- start ---------- */
loadLocal(); renderAll(); sync();
if (API && !token() && !list('items').length && !list('purchases').length) openSignIn();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
