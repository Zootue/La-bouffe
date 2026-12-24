/*
 * Item photos, kept on the phone in IndexedDB (localStorage is too small for pictures).
 * A record is { id: item id, updated: ms, data: JPEG data URL, dirty: not yet in the Sheet }
 * or { id, updated, del: true, dirty: true } for a photo whose removal still has to be sent.
 */
var PhotoStore = (function () {
  var MAX = 45000; // characters; a Google Sheet cell holds 50,000
  var opening = null;
  function open() {
    if (!opening) {
      opening = new Promise(function (ok, no) {
        var r = indexedDB.open('laBouffe', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('photos', { keyPath: 'id' }); };
        r.onsuccess = function () { ok(r.result); };
        r.onerror = function () { no(r.error); };
      });
      opening.catch(function () { opening = null; });
    }
    return opening;
  }
  function run(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (ok, no) {
        var tx = db.transaction('photos', mode), r = fn(tx.objectStore('photos'));
        tx.oncomplete = function () { ok(r && r.result); };
        tx.onerror = tx.onabort = function () { no(tx.error); };
      });
    });
  }

  // Small upright JPEG that fits in one Sheet cell. Location and other camera details are not kept.
  function shrink(file) {
    return createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bmp) {
      var tries = [[640, .75], [640, .6], [560, .55], [480, .5], [400, .5], [320, .45], [240, .4]];
      for (var i = 0; i < tries.length; i++) {
        var k = Math.min(1, tries[i][0] / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
        var x = c.getContext('2d');
        x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
        x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, c.width, c.height);
        var url = c.toDataURL('image/jpeg', tries[i][1]);
        if (url.length <= MAX) { bmp.close(); return url; }
      }
      throw new Error('too big');
    });
  }
  function toUrl(data) {
    try {
      var s = atob(data.split(',')[1]), a = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
      return URL.createObjectURL(new Blob([a], { type: 'image/jpeg' }));
    } catch (e) { return ''; }
  }
  return {
    all: function () { return run('readonly', function (s) { return s.getAll(); }); },
    put: function (rec) { return run('readwrite', function (s) { s.put(rec); }); },
    remove: function (id) { return run('readwrite', function (s) { s.delete(id); }); },
    clear: function () { return run('readwrite', function (s) { s.clear(); }); },
    shrink: shrink, toUrl: toUrl
  };
})();
