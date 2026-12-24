// Keeps the app on the phone so it opens with no signal. Raise VERSION with every release.
var VERSION = 'v4';
var APP = ['./', 'index.html', 'app.css', 'sections.js', 'price-reader.js', 'photos.js', 'app.js', 'config.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'fonts/barlow-condensed-latin-700-normal.woff2', 'fonts/ibm-plex-mono-latin-600-normal.woff2', 'fonts/public-sans-latin-wght-normal.woff2'];
// The price reader is large and rarely changes, so it has its own cache.
var OCR_CACHE = 'la-bouffe-ocr-1';
var OCR = ['ocr/tesseract.min.js', 'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.wasm.js', 'ocr/eng.traineddata.gz'];
var CACHE = 'la-bouffe-' + VERSION;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(APP.map(function (u) { return new Request(u, { cache: 'reload' }); })); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    // Other apps on zootue.github.io have their own caches; only this app's old ones are removed.
    return Promise.all(keys.filter(function (k) { return k.indexOf('la-bouffe-') === 0 && k !== CACHE && k !== OCR_CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }).then(function () {
    caches.open(OCR_CACHE).then(function (c) { OCR.forEach(function (u) { c.match(u).then(function (hit) { if (!hit) c.add(u).catch(function () {}); }); }); });
  }));
});
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // the Google Sheet is never cached
  if (/\/config\.js$/.test(u.pathname)) { // newest first, so a changed Sheet link is picked up
    var net = fetch(e.request, { cache: 'no-cache' }).then(function (r) { if (r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put('config.js', copy); }); } return r; });
    var slow = new Promise(function (ok) { setTimeout(ok, 2500); }).then(function () { return caches.match('config.js'); });
    e.respondWith(Promise.race([net.catch(function () { return caches.match('config.js'); }), slow]).then(function (r) { return r || net; }));
    return;
  }
  var isOcr = /\/ocr\//.test(u.pathname);
  e.respondWith(caches.open(isOcr ? OCR_CACHE : CACHE).then(function (c) {
    return c.match(e.request, { ignoreSearch: true }).then(function (hit) {
      return hit || fetch(e.request).then(function (r) { if (isOcr && r.ok) c.put(e.request, r.clone()); return r; });
    });
  }));
});
