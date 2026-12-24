/*
 * La bouffe — Google Apps Script backend.
 *
 * Lives inside the Google Sheet "La bouffe Data" (Extensions › Apps Script).
 * The app (GitHub Pages) sends it POST requests:
 *   { action: 'login', passcode }        -> { token, expires }
 *   { action: 'sync', token, ops: [...] } -> saves the changes, returns all data
 *   { action: 'photos', token, put: [{ id, updated, data }], del: [ids], get: [ids] } -> { photos }
 *   { action: 'signOutAll', token }      -> every device must sign in again
 *
 * ops: [{ t: 'items'|'stores'|'purchases'|'sections'|'settings', id, v: record }]
 *   or [{ t, id, del: true }]. Sending the same op twice is harmless.
 *
 * Sign-in: one passcode, set from the Sheet menu La bouffe › Set passcode.
 * Only a salted hash is kept, in Script Properties (never in this code or the Sheet).
 */

var TOKEN_DAYS = 30;
var MAX_TRIES = 5;
var LOCK_MINUTES = 15;
var HASH_ROUNDS = 2000;

// Tab layout. The first column is the record's id. Columns are found by their header, so
// they can be moved, and extra columns you add are left alone.
var TABS = {
  stores: { name: 'Stores', cols: ['store_id', 'name', 'position'] },
  items: { name: 'List', cols: ['item_id', 'name', 'qty', 'section', 'store_ids', 'stores', 'unit_price', 'in_cart', 'created'] },
  purchases: { name: 'Purchases', cols: ['purchase_id', 'date', 'item', 'section', 'store_id', 'store', 'qty', 'unit_price', 'total', 'created'] },
  sections: { name: 'SectionRules', cols: ['item_key', 'section'] },
  settings: { name: 'Settings', cols: ['key', 'value'] }
};
// Everything not listed here is written as plain text.
var NUMBER_COLS = { position: 1, qty: 1, unit_price: 1, total: 1, created: 1 };

/* ---------------- Sheet menu ---------------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('La bouffe')
    .addItem('Set passcode…', 'setPasscode')
    .addItem('Sign out all devices', 'menuSignOutAll')
    .addToUi();
}

function setPasscode() {
  var ui = SpreadsheetApp.getUi();
  var a = ui.prompt('La bouffe', 'New passcode (at least 6 characters):', ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  var p1 = a.getResponseText();
  if (p1.length < 6) { ui.alert('The passcode must be at least 6 characters. Nothing was changed.'); return; }
  var b = ui.prompt('La bouffe', 'Type the same passcode again:', ui.ButtonSet.OK_CANCEL);
  if (b.getSelectedButton() !== ui.Button.OK) return;
  if (b.getResponseText() !== p1) { ui.alert('The two passcodes did not match. Nothing was changed.'); return; }
  var props = PropertiesService.getScriptProperties();
  var salt = Utilities.getUuid();
  props.setProperty('PASS_SALT', salt);
  props.setProperty('PASS_HASH', slowHash(salt, p1));
  props.deleteProperty('FAILS');
  props.deleteProperty('LOCK_UNTIL');
  clearTokens();
  Object.keys(TABS).forEach(function (t) { new Table(t); }); // creates any missing tab
  ui.alert('Passcode saved. Every device must sign in with the new passcode.');
}

function menuSignOutAll() {
  clearTokens();
  SpreadsheetApp.getUi().alert('All devices are signed out.');
}

/* ---------------- web entry points ---------------- */

function doGet() {
  return ContentService.createTextOutput('La bouffe backend is running.');
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.action === 'login') out = login(String(req.passcode || ''));
    else if (!checkToken(req.token)) out = { ok: false, error: 'signin' };
    else if (req.action === 'sync') out = sync(req.ops || []);
    else if (req.action === 'photos') out = photos(req);
    else if (req.action === 'signOutAll') { clearTokens(); out = { ok: true }; }
    else out = { ok: false, error: 'Unknown action' };
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- sign-in ---------------- */

function sha(s) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8));
}
function slowHash(salt, pass) {
  var h = salt + '|' + pass;
  for (var i = 0; i < HASH_ROUNDS; i++) h = sha(salt + h);
  return h;
}

function login(pass) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var props = PropertiesService.getScriptProperties();
    var now = Date.now();
    var until = Number(props.getProperty('LOCK_UNTIL') || 0);
    if (until > now) return { ok: false, error: 'locked', minutes: Math.ceil((until - now) / 60000) };
    var salt = props.getProperty('PASS_SALT'), want = props.getProperty('PASS_HASH');
    if (!salt || !want) return { ok: false, error: 'nopasscode' };
    if (slowHash(salt, pass) !== want) {
      var fails = Number(props.getProperty('FAILS') || 0) + 1;
      if (fails >= MAX_TRIES) {
        props.setProperty('LOCK_UNTIL', String(now + LOCK_MINUTES * 60000));
        props.deleteProperty('FAILS');
        return { ok: false, error: 'locked', minutes: LOCK_MINUTES };
      }
      props.setProperty('FAILS', String(fails));
      return { ok: false, error: 'wrong', triesLeft: MAX_TRIES - fails };
    }
    props.deleteProperty('FAILS');
    var all = props.getProperties(); // drop expired sign-ins
    Object.keys(all).forEach(function (k) { if (k.indexOf('tok_') === 0 && Number(all[k]) < now) props.deleteProperty(k); });
    var token = Utilities.getUuid() + Utilities.getUuid();
    var expires = now + TOKEN_DAYS * 86400000;
    props.setProperty('tok_' + sha(token), String(expires));
    return { ok: true, token: token, expires: expires };
  } finally {
    lock.releaseLock();
  }
}

function checkToken(token) {
  if (!token) return false;
  var v = PropertiesService.getScriptProperties().getProperty('tok_' + sha(String(token)));
  return !!v && Number(v) > Date.now();
}

function clearTokens() {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  Object.keys(all).forEach(function (k) { if (k.indexOf('tok_') === 0) props.deleteProperty(k); });
}

/* ---------------- tables: only the rows that changed are written ---------------- */

function Table(t) {
  var def = TABS[t], book = SpreadsheetApp.getActiveSpreadsheet();
  this.def = def;
  var sh = book.getSheetByName(def.name);
  if (!sh) {
    sh = book.insertSheet(def.name);
    sh.getRange(1, 1, 1, def.cols.length).setValues([def.cols]);
    sh.setFrozenRows(1);
  }
  this.sh = sh;
  var width = sh.getLastColumn(), last = sh.getLastRow();
  var all = sh.getRange(1, 1, Math.max(1, last), Math.max(1, width)).getValues();
  var head = all[0].map(function (h) { return String(h).trim(); });
  this.at = {};
  var self = this;
  def.cols.forEach(function (c) {
    var i = head.indexOf(c);
    if (i < 0) throw new Error('The "' + def.name + '" tab is missing the column "' + c + '".');
    self.at[c] = i;
  });
  this.key = def.cols[0];
  this.records = [];   // { row, v } in Sheet order
  for (var r = 1; r < all.length; r++) {
    var o = {};
    def.cols.forEach(function (c) { o[c] = all[r][self.at[c]]; });
    if (str(o[this.key]).trim() !== '') this.records.push({ row: r + 1, v: o });
  }
  this.next = Math.max(1, last) + 1;
}

Table.prototype.apply = function (ops) { // ops: { id: record or null }
  var self = this, known = Object.create(null), gone = [], added = [];
  this.records.forEach(function (rec) { (known[str(rec.v[self.key])] = known[str(rec.v[self.key])] || []).push(rec); });
  Object.keys(ops).forEach(function (id) {
    var v = ops[id], recs = known[id];
    if (!v) { (recs || []).forEach(function (rec) { gone.push(rec); }); return; }
    v[self.key] = id;
    if (recs) { recs[0].v = v; self.write(recs[0].row, [v]); }
    else added.push(v);
  });
  if (added.length) {
    var short = this.next + added.length - 1 - this.sh.getMaxRows();
    if (short > 0) this.sh.insertRowsAfter(this.sh.getMaxRows(), short);
    this.write(this.next, added);
    added.forEach(function (v, i) { self.records.push({ row: self.next + i, v: v }); });
    this.next += added.length;
  }
  if (gone.length) {
    gone.sort(function (a, b) { return b.row - a.row; });
    gone.forEach(function (rec) { // bottom up, so the row numbers above stay right
      if (self.sh.getMaxRows() <= 2) self.sh.insertRowsAfter(self.sh.getMaxRows(), 1); // a Sheet cannot lose its last unfrozen row
      self.sh.deleteRow(rec.row);
    });
    this.records = this.records.filter(function (rec) { return gone.indexOf(rec) < 0; });
  }
};

Table.prototype.write = function (row, list) {
  var self = this;
  var cols = this.def.cols.slice().sort(function (a, b) { return self.at[a] - self.at[b]; });
  var i = 0;
  while (i < cols.length) { // one block per run of neighbouring columns
    var j = i;
    while (j + 1 < cols.length && this.at[cols[j + 1]] === this.at[cols[j]] + 1) j++;
    var run = cols.slice(i, j + 1);
    var range = this.sh.getRange(row, this.at[run[0]] + 1, list.length, run.length);
    range.setNumberFormats(list.map(function () { return run.map(function (c) { return !NUMBER_COLS[c] ? '@' : c === 'unit_price' || c === 'total' ? '0.00' : 'General'; }); }));
    range.setValues(list.map(function (v) { return run.map(function (c) { return cell(c, v[c]); }); }));
    i = j + 1;
  }
};

function cell(col, v) {
  if (v == null || v === '') return '';
  if (NUMBER_COLS[col]) return num(v) == null ? '' : num(v);
  v = String(v).slice(0, 500);
  return /^[=+\-@']/.test(v) ? "'" + v : v; // typed text must never run as a formula
}
function fmtDate(d) { return Utilities.formatDate(d, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd'); }
function str(v) { return v instanceof Date ? fmtDate(v) : (v == null ? '' : String(v)); }
function num(v) { if (v === '' || v == null) return null; var x = Number(v); return isFinite(x) ? x : null; }

/* ---------------- app records <-> Sheet rows ---------------- */

var TO_ROW = {
  stores: function (v) { return { name: v.name, position: v.position }; },
  items: function (v, names) {
    var ids = v.storeIds || [];
    return {
      name: v.name, qty: v.qty, section: v.section, store_ids: ids.join(','),
      stores: ids.map(function (id) { return names[id]; }).filter(String).join(', '),
      unit_price: v.price, in_cart: v.inCart ? 'yes' : '', created: v.created
    };
  },
  purchases: function (v) {
    var qty = num(v.qty) || 1, p = num(v.price);
    return {
      date: v.date, item: v.name, section: v.section, store_id: v.storeId, store: v.storeName, qty: qty, unit_price: p,
      total: p == null ? '' : Math.round(Math.round(p * 100) * qty) / 100, created: v.created
    };
  },
  sections: function (v) { return { section: v.section }; },
  settings: function (v) { return { value: v.value }; }
};

var FROM_ROW = {
  stores: function (r) { return { id: str(r.store_id), name: str(r.name), position: num(r.position) || 0 }; },
  items: function (r) {
    return {
      id: str(r.item_id), name: str(r.name), qty: num(r.qty) || 1, section: str(r.section),
      storeIds: str(r.store_ids).split(',').map(function (x) { return x.trim(); }).filter(String),
      price: num(r.unit_price), inCart: str(r.in_cart) === 'yes', created: num(r.created) || 0
    };
  },
  purchases: function (r) {
    return {
      id: str(r.purchase_id), date: str(r.date), name: str(r.item), section: str(r.section), storeId: str(r.store_id), storeName: str(r.store),
      qty: num(r.qty) || 1, price: num(r.unit_price), created: num(r.created) || 0
    };
  },
  sections: function (r) { return { id: str(r.item_key), section: str(r.section) }; },
  settings: function (r) { return { id: str(r.key), value: str(r.value) }; }
};

function sync(ops) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var tables = {}, todo = {};
    Object.keys(TABS).forEach(function (t) { tables[t] = new Table(t); todo[t] = Object.create(null); });
    var names = Object.create(null);
    tables.stores.records.forEach(function (rec) { names[str(rec.v.store_id)] = str(rec.v.name); });
    ops.forEach(function (op) { if (op.t === 'stores' && op.v) names[op.id] = op.v.name; });
    ops.forEach(function (op) {
      if (!TABS[op.t] || !op.id) throw new Error('Unknown change: ' + op.t);
      todo[op.t][String(op.id)] = op.del ? null : TO_ROW[op.t](op.v || {}, names);
    });
    Object.keys(TABS).forEach(function (t) { tables[t].apply(todo[t]); });
    SpreadsheetApp.flush();
    var data = {};
    Object.keys(TABS).forEach(function (t) { data[t] = tables[t].records.map(function (rec) { return FROM_ROW[t](rec.v); }); });
    return { ok: true, data: data, photos: photoIndex(tables.items) };
  } finally {
    lock.releaseLock();
  }
}

/* ---------------- item photos: one small JPEG per item, as text in one cell ---------------- */

var PHOTO_COLS = ['item_id', 'updated', 'photo'];

function PhotoTab() {
  var book = SpreadsheetApp.getActiveSpreadsheet(), sh = book.getSheetByName('Photos');
  if (!sh) {
    sh = book.insertSheet('Photos');
    sh.getRange(1, 1, 1, 3).setValues([PHOTO_COLS]);
    sh.setFrozenRows(1);
  }
  var head = sh.getRange(1, 1, 1, 3).getValues()[0].map(function (h) { return String(h).trim(); });
  if (head.join() !== PHOTO_COLS.join()) throw new Error('The "Photos" tab must start with the columns item_id, updated, photo.');
  this.sh = sh;
  this.read();
}
PhotoTab.prototype.read = function () { // the pictures themselves are only read when a phone asks for them
  var last = this.sh.getLastRow(), rows = last > 1 ? this.sh.getRange(2, 1, last - 1, 2).getValues() : [];
  this.rows = rows.map(function (r, i) { return { row: i + 2, id: str(r[0]).trim(), updated: num(r[1]) || 0 }; }).filter(function (r) { return r.id; });
};
PhotoTab.prototype.find = function (id) { return this.rows.filter(function (r) { return r.id === id; })[0]; };
PhotoTab.prototype.removeWhere = function (test) {
  var self = this, gone = this.rows.filter(test).reverse(); // bottom up
  gone.forEach(function (r) {
    if (self.sh.getMaxRows() <= 2) self.sh.insertRowsAfter(self.sh.getMaxRows(), 1);
    self.sh.deleteRow(r.row);
  });
  if (gone.length) this.read();
};
PhotoTab.prototype.save = function (p) {
  var had = this.find(p.id), row = had ? had.row : this.sh.getLastRow() + 1;
  if (row > this.sh.getMaxRows()) this.sh.insertRowsAfter(this.sh.getMaxRows(), 1);
  var range = this.sh.getRange(row, 1, 1, 3);
  range.setNumberFormats([['@', '0', '@']]);
  range.setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
  range.setValues([[p.id, p.updated, p.data]]);
  if (had) had.updated = p.updated; else this.rows.push({ row: row, id: p.id, updated: p.updated });
};

// Which photos exist, and when each was changed. Photos of items no longer on the list are removed.
function photoIndex(items) {
  var tab = new PhotoTab(), on = Object.create(null), index = {};
  items.records.forEach(function (rec) { on[str(rec.v.item_id)] = true; });
  tab.removeWhere(function (r) { return !on[r.id]; });
  tab.rows.forEach(function (r) { index[r.id] = r.updated; });
  return index;
}

function photos(req) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var tab = new PhotoTab(), put = req.put || [], del = (req.del || []).map(String), on = Object.create(null);
    if (put.length) new Table('items').records.forEach(function (rec) { on[str(rec.v.item_id)] = true; });
    put.forEach(function (p) {
      var data = String(p.data || ''), id = String(p.id || '');
      if (data.length > 49000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+\/]+=*$/.test(data) || !num(p.updated)) throw new Error('A photo could not be saved.');
      if (on[id]) tab.save({ id: id, updated: num(p.updated), data: data }); // skipped if the item was deleted on another phone
    });
    if (del.length) tab.removeWhere(function (r) { return del.indexOf(r.id) >= 0; });
    SpreadsheetApp.flush();
    var out = (req.get || []).slice(0, 10).map(function (id) { return tab.find(String(id)); }).filter(Boolean).map(function (r) {
      return { id: r.id, updated: r.updated, data: String(tab.sh.getRange(r.row, 3).getValue()) };
    });
    return { ok: true, photos: out };
  } finally {
    lock.releaseLock();
  }
}
