/*
 * Reads prices from a photo, on the phone (Tesseract, files in ocr/). The photo is never
 * uploaded. It returns every price it can see; the shopper picks the right one.
 */
var PriceReader = (function () {
  var worker = null;
  function url(f) { return new URL('ocr/' + f, document.baseURI).href; }
  function script(src) {
    return new Promise(function (ok, no) {
      var s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = function () { s.remove(); no(new Error('offline')); };
      document.head.appendChild(s);
    });
  }
  function start() {
    if (!worker) {
      worker = (window.Tesseract ? Promise.resolve() : script(url('tesseract.min.js'))).then(function () {
        return Tesseract.createWorker('eng', 1, {
          workerPath: url('worker.min.js'), corePath: url('tesseract-core-simd-lstm.wasm.js'), langPath: url('').replace(/\/$/, ''),
          workerBlobURL: false, cacheMethod: 'none'
        });
      });
      worker.catch(function () { worker = null; });
    }
    return worker;
  }

  /*
   * Shelf tags such as Walmart's print big dollars and small raised cents with no dot ($11 87).
   * Plain text reading misses that, so the digits are found by their shape and position first.
   */
  // Dark marks on a lighter surround: { x, y, w, h, n, id } boxes, plus the map of which mark owns each pixel.
  function marks(g, W, H, win) {
    var S = new Float64Array((W + 1) * (H + 1)), x, y, i, row;
    for (y = 0; y < H; y++) for (row = 0, x = 0; x < W; x++) { row += g[y * W + x]; S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row; }
    var dark = new Uint8Array(W * H), r = win >> 1;
    for (y = 0; y < H; y++) {
      var y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      for (x = 0; x < W; x++) {
        var x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
        var mean = (S[y1 * (W + 1) + x1] - S[y0 * (W + 1) + x1] - S[y1 * (W + 1) + x0] + S[y0 * (W + 1) + x0]) / ((y1 - y0) * (x1 - x0));
        if (g[y * W + x] < mean * 0.84 - 3) dark[y * W + x] = 1;
      }
    }
    var ids = new Int32Array(W * H), stack = new Int32Array(W * H), list = [], id = 0;
    for (i = 0; i < W * H; i++) {
      if (!dark[i] || ids[i]) continue;
      var top = 0, a = W, b = 0, c = H, d = 0, n = 0; ids[i] = ++id; stack[top++] = i;
      while (top) {
        var p = stack[--top], px = p % W, py = (p - px) / W; n++;
        if (px < a) a = px; if (px > b) b = px; if (py < c) c = py; if (py > d) d = py;
        if (px && dark[p - 1] && !ids[p - 1]) { ids[p - 1] = id; stack[top++] = p - 1; }
        if (px < W - 1 && dark[p + 1] && !ids[p + 1]) { ids[p + 1] = id; stack[top++] = p + 1; }
        if (py && dark[p - W] && !ids[p - W]) { ids[p - W] = id; stack[top++] = p - W; }
        if (py < H - 1 && dark[p + W] && !ids[p + W]) { ids[p + W] = id; stack[top++] = p + W; }
      }
      list.push({ id: id, x: a, y: c, w: b - a + 1, h: d - c + 1, n: n });
    }
    return { ids: ids, list: list };
  }
  // Marks laid out like a price: 1 to 3 tall digits, then 2 shorter ones level with their tops.
  function layouts(list, H) {
    var big = Math.max(12, H * 0.02), out = [];
    var ok = list.filter(function (m) { var a = m.w / m.h, fill = m.n / (m.w * m.h); return m.h >= big * 0.4 && m.h < H * 0.85 && a > 0.12 && a < 1.7 && fill > 0.2; });
    function beside(m, dir, reach) { // nearest mark on one side that shares m's height range
      var best = null, gap = 1e9;
      ok.forEach(function (o) {
        var d = dir > 0 ? o.x - (m.x + m.w) : m.x - (o.x + o.w), over = Math.min(m.y + m.h, o.y + o.h) - Math.max(m.y, o.y);
        if (o === m || o.h < m.h * 0.25 || d < -0.2 * m.h || d > reach * m.h || d >= gap || over < 0.5 * Math.min(m.h, o.h)) return;
        best = o; gap = d;
      });
      return best;
    }
    function mid(m) { return m.y + m.h / 2; }
    ok.forEach(function (D) { // D: the last dollar digit
      if (D.h < big || D.w / D.h > 1.3) return;
      var c1 = beside(D, 1, 0.35), k = c1 ? c1.h / D.h : 0;
      if (!(k > 0.28 && k < 0.8 && Math.abs(c1.y - D.y) < 0.22 * D.h)) return;
      var cents = [c1];
      if (c1.w / c1.h < 0.85) {
        var c2 = beside(c1, 1, 0.4);
        if (!c2 || c2.h / c1.h < 0.78 || c2.h / c1.h > 1.28 || Math.abs(mid(c2) - mid(c1)) > 0.28 * c1.h || c2.w / c2.h > 0.85) return;
        cents.push(c2);
      }
      var dollars = [D], m = D, o;
      while ((o = beside(m, -1, 0.35)) && o.h > 0.7 * D.h) {
        // A tall mark that does not line up: give up here, so $15.98 is never offered as $5.98.
        if (dollars.length > 3 || o.h > 1.25 * D.h || Math.abs(mid(o) - mid(m)) > 0.25 * D.h) return;
        dollars.unshift(m = o);
      }
      var A = dollars.length > 1 ? dollars : cents, p = A[0], q = A[A.length - 1];
      var all = dollars.concat(cents), x0 = dollars[0].x, x1 = cents[cents.length - 1].x + cents[cents.length - 1].w;
      out.push({ dollars: dollars, cents: cents, h: D.h, x: (x0 + x1) / 2, y: mid(D), w: x1 - x0,
        tilt: p === q ? 0 : Math.atan2(mid(q) - mid(p), q.x + q.w / 2 - p.x - p.w / 2) });
    });
    return out;
  }
  // Digit shapes 0-9 in three typefaces: width as % of height, then a 12 x 20 dot pattern in hex.
  var SHAPES = [
    ['541f03fc7fef9ff0ff0ff0ff0ff0ff0ff0ff0ff0ff0ff0ff1ff9f7fe3fc1f0', '560f03fc7fe79e70ef0ff0ff0ff0ff0ff0ff0ff0ff0ff0f70e79e3fc3fc0f0', '680f03fc30c606606e07c07c03c03c03c03c03c03c07e0760660630c3fc0f0'],
    ['351fffffffffff07f07f07f07f07f07f07f07f07f07f07f07f07f07f07f07f', '560f01f07f0ff0ef08f00f00f00f00f00f00f00f00f00f00f00f0fffffffff', '640e01e03e0660460060060060060060060060060060060060060060ffffff'],
    ['561f03fc7feffef1ff1ff1f01e03e03e07c0f81f01f03e07c0fc0fffffffff', '571f83fc7fe79ef0f70f00f00e01e03c07c0f81f03e03c0780f00fffffffff', '661f83fc70e606e0700700700600e01c0380700e01c0380300600e00ffffff'],
    ['54fffffffff03f03e07c0f81f81fc0fe01f00f00f70ff8ff8ffff7fe3fc1f8', '580f83fc7fe79e70f20f00e00e07c0f80fc03e00f007e07f0f78f7fe3fc1f8', '671f83fc70e606e0600600600601c0f80fc00e007003003e03e0770e3fc1f8'],
    ['650e01e01e01e03c03c03c078079e79ef9effffffffffff01e01e01e01e01e', '6503c03c07c07c0fc0dc1dc19c39c31c71c61ce1cfffffffff01c01c01c01c', '7401c01c03c03c06c0cc0cc18c18c30c30c60c60ce1cfff01c00c00c00c00c'],
    ['54ffffffffff80f00f00f00f38ffcffeffff9f00f00ff0ff9ffff7fe3fc1f8', '597fe7fe7fe7007007007007fc7fe7fe70f00f00700700ff0f79e7fe3fc1f0', '687fe7fe6006006006006006f07fc71e606007003003003c07e0670e3fc1f0'],
    ['541f07fc7feffef9ff1ff00f30ffcffef9ff9ff1ff0ff1ff9ffff7fe3fc1f8', '560f81fc3fe79e70e700f00e38efcffef9ff0ff07f07f0770f78e3fe3fc0f8', '660f81fc38e706600600e00c78dfcf0ee07e07e03e03e0360770638e3fc0f8'],
    ['56ffffffffff1ff1f01e03e03e03c07c07c0780f80f80f00f01f01e01e03e0', '56fffffffff00f00e01e01c03c0380780700f00e00e01e01e01c01c01c01c0', '67ffffff00700600e00c0180180300300700600600e00c00c00c00c01c01c0'],
    ['531f83fc7fefbff9ff0ff1ff9f7fe3fc7fe79ef9ff0ff0ff9ffff7fe3fc1f0', '581f83fc7fe70e70ef0e70e78e3fc1f83fc70ef0fe07e07f0ff0f7fe3fc1f8', '671f83fc70e606e07e0760660639c1f839c606e07c03c03c07e0770e3fc1f8'],
    ['541f87fc7feffff9ff8ff0ff8ff9ff9f7ff3ff0cf00ff8ff9f7ff7fe3fe1f8', '571f03fc7fe79ef0ef0fe0ff0ff0ff1f7ff3ff1e700f00e70e71e7fc3f81f0', '661f03fc71c606e06c07c07c07e07e0770f3fb1f300700600660e71c3f81f0']
  ].map(function (row) { return row.map(function (t) {
    var v = []; t.slice(2).split('').forEach(function (h) { var n = parseInt(h, 16); v.push(n & 8 ? 1 : -1, n & 4 ? 1 : -1, n & 2 ? 1 : -1, n & 1 ? 1 : -1); });
    return { a: +t.slice(0, 2) / 100, v: v };
  }); });
  // 1 or 7? The right edge of a 7 runs inward toward the bottom; a 1 stays straight.
  function oneOrSeven(m, W, o) {
    function edge(a, b) {
      var v = [], y, x;
      for (y = Math.floor(o.h * a); y < o.h * b; y++) for (x = o.w - 1; x >= 0; x--) if (m.ids[(o.y + y) * W + o.x + x] === o.id) { v.push(x); break; }
      return v.sort(function (p, q) { return p - q; })[v.length >> 1] || 0;
    }
    return (edge(0.03, 0.16) - edge(0.84, 0.97)) / o.w > 0.2 ? '7' : '1';
  }
  // Second opinion on one mark, by shape alone (the text reader mixes up narrow 1s and 7s). '' = not clearly a digit.
  function digit(m, W, o) {
    var best = [];
    [0, 0.08, -0.08, 0.16, -0.16].forEach(function (lean) {
      var pts = [], x0 = 1e9, x1 = -1e9, x, y;
      for (y = 0; y < o.h; y++) for (x = 0; x < o.w; x++) if (m.ids[(o.y + y) * W + o.x + x] === o.id) { var q = x + lean * (y - o.h / 2); pts.push(q, y); if (q < x0) x0 = q; if (q > x1) x1 = q; }
      var w = x1 - x0 + 1, sum = new Float32Array(240), cell = w * o.h / 240, i;
      for (i = 0; i < pts.length; i += 2) sum[Math.min(19, Math.floor(pts[i + 1] * 20 / o.h)) * 12 + Math.min(11, Math.floor((pts[i] - x0) * 12 / w))]++;
      for (i = 0; i < 240; i++) sum[i] = Math.min(1, sum[i] / cell) * 2 - 1;
      SHAPES.forEach(function (row, d) { row.forEach(function (t) {
        var s = 0; for (i = 0; i < 240; i++) s += sum[i] * t.v[i];
        s = s / 240 - 0.35 * Math.abs(Math.log(w / o.h / t.a)) - Math.abs(lean) * 0.4;
        if (best[d] === undefined || s > best[d]) best[d] = s;
      }); });
    });
    var top = best.indexOf(Math.max.apply(null, best)), rest = Math.max.apply(null, best.filter(function (s, d) { return d !== top && !(top === 1 && d === 7) && !(top === 7 && d === 1); }));
    if (best[top] < 0.45 || best[top] - rest < 0.04) return '';
    return top === 1 || top === 7 ? oneOrSeven(m, W, o) : String(top);
  }
  // A grey picture of the photo, turned by `turn` about photo point (cx, cy), which lands in the middle.
  function view(bmp, cx, cy, turn, k, W, H) {
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#808080'; x.fillRect(0, 0, W, H); x.imageSmoothingQuality = 'high';
    x.translate(W / 2, H / 2); x.rotate(turn); x.scale(k, k); x.drawImage(bmp, -cx, -cy);
    var d = x.getImageData(0, 0, W, H).data, g = new Uint8Array(W * H);
    for (var i = 0; i < g.length; i++) g[i] = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8;
    return g;
  }
  // The price redrawn as ordinary text on white: all digits one height, with a dot before the cents.
  function redraw(g, W, m, L) {
    var T = 64, pad = 28, gap = 9, x = pad, spots = [];
    L.dollars.concat(L.cents).forEach(function (o, i) {
      if (i === L.dollars.length) x += 22;
      var w = Math.max(4, Math.round(o.w * T / o.h)); spots.push({ o: o, x: x, w: w }); x += w + gap;
    });
    var c = document.createElement('canvas'); c.width = x - gap + pad; c.height = T + 2 * pad;
    var cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height); cx.imageSmoothingQuality = 'high';
    spots.forEach(function (s) {
      var o = s.o, t = document.createElement('canvas'); t.width = o.w; t.height = o.h;
      var tx = t.getContext('2d'), im = tx.createImageData(o.w, o.h);
      for (var y = 0; y < o.h; y++) for (var q = 0; q < o.w; q++) {
        var j = (y * o.w + q) * 4;
        im.data[j] = im.data[j + 1] = im.data[j + 2] = m.ids[(o.y + y) * W + o.x + q] === o.id ? 0 : 255; im.data[j + 3] = 255;
      }
      tx.putImageData(im, 0, 0); cx.drawImage(t, s.x, pad, s.w, T);
    });
    var dot = spots[L.dollars.length].x - 22; cx.fillStyle = '#000'; cx.fillRect(dot, pad + T - 11, 11, 11);
    return c;
  }
  function raisedCents(w, bmp, debug) {
    var W0 = bmp.width, H0 = bmp.height, k = 1200 / Math.max(W0, H0), W = Math.round(W0 * k), H = Math.round(H0 * k), spots = [];
    [0, 12, -12, 24, -24].forEach(function (deg) {
      var turn = deg * Math.PI / 180, g = view(bmp, W0 / 2, H0 / 2, turn, k, W, H);
      [6, 14].forEach(function (div) {
        layouts(marks(g, W, H, Math.round(1200 / div)).list, H).forEach(function (L) {
          var dx = (L.x - W / 2) / k, dy = (L.y - H / 2) / k, cs = Math.cos(turn), sn = Math.sin(turn);
          var s = { x: W0 / 2 + dx * cs + dy * sn, y: H0 / 2 - dx * sn + dy * cs, h: L.h / k, w: L.w / k, turn: turn - L.tilt, tilt: Math.abs(L.tilt), n: 1 };
          var same = spots.filter(function (o) { return Math.hypot(o.x - s.x, o.y - s.y) < Math.max(o.h, s.h) * 0.8 && s.h / o.h > 0.7 && s.h / o.h < 1.4; })[0];
          if (!same) spots.push(s); else { same.n++; if (s.w > same.w * 1.15 || (s.w > same.w * 0.87 && s.tilt < same.tilt)) { s.n = same.n; spots[spots.indexOf(same)] = s; } }
        });
      });
    });
    spots.sort(function (a, b) { return b.h * Math.min(b.n, 3) - a.h * Math.min(a.n, 3); });
    spots = spots.slice(0, 5);
    var found = [], chain = w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789.$' });
    spots.forEach(function (s) {
      chain = chain.then(function () {
        var D = 120, VW = Math.round(Math.min(1100, s.w / s.h * D + 420)), VH = 340, votes = {}, turn = s.turn, tries = [], ch = Promise.resolve();
        function vote(p, n) { votes[p] = (votes[p] || 0) + n; }
        [2.6, 1.7, 4, 1.3, 3.2].forEach(function (f, i) {
          var g = view(bmp, s.x, s.y, turn, D / s.h, VW, VH), m = marks(g, VW, VH, Math.round(D * f));
          var L = layouts(m.list, VH).filter(function (l) { return l.h > D * 0.7 && l.h < D * 1.4 && Math.abs(l.x - VW / 2) < D; }).sort(function (a, b) { return b.w - a.w; })[0];
          if (!L) return;
          tries.push({ L: L, m: m, c: redraw(g, VW, m, L) });
          var by = L.dollars.concat(L.cents).map(function (o) { return digit(m, VW, o); }), n = L.dollars.length;
          if (debug) debug('shape ' + by.join('|'), 0, tries[tries.length - 1].c, s);
          if (L.cents.length === 2 && n < 4 && by.every(Boolean)) vote(by.slice(0, n).join('') + '.' + by.slice(n).join(''), 130);
          if (!i) turn -= L.tilt;
        });
        tries.forEach(function (t) {
          ch = ch.then(function () { return w.recognize(t.c, {}, { text: true, blocks: false }); }).then(function (r) {
            var x = r.data.text.replace(/\s/g, ''), n = t.L.dollars.length, hit = /^(\$?)(\d{1,3})\.(\d\d)$/.exec(x);
            if (debug) debug(x, r.data.confidence, t.c, s);
            if (!hit || hit[1].length + hit[2].length !== n) return;
            var marks7 = t.L.dollars.concat(t.L.cents), at = hit[1].length;
            if (t.L.cents.length === 2) x = (hit[2] + hit[3]).replace(/./g, function (ch, i) { return ch === '1' || ch === '7' ? oneOrSeven(t.m, VW, marks7[at + i]) : ch; });
            else x = hit[2] + hit[3];
            vote(x.slice(0, -2) + '.' + x.slice(-2), Math.max(1, r.data.confidence));
          });
        });
        return ch.then(function () {
          var total = Object.keys(votes).reduce(function (n, p) { return n + votes[p]; }, 0);
          var v = Object.keys(votes).sort(function (a, b) { return votes[b] - votes[a]; });
          v.filter(function (p) { return votes[p] > total * 0.3; }).slice(0, 2).forEach(function (p, i) { if (+p > 0) found.push({ price: +p, per: null, sure: votes[p] >= 200 && votes[p] > total * 0.65, score: s.h * (i ? 0.5 : 1) }); });
        });
      });
    });
    return chain.then(function () { return w.setParameters({ tessedit_char_whitelist: '' }); }).then(function () {
      found.sort(function (a, b) { return b.score - a.score; });
      return found.filter(function (p, i) { return p.score >= found[0].score * 0.45 && found.findIndex(function (q) { return q.price === p.price; }) === i; });
    });
  }


  // Grey, contrast-stretched copy, at most 1600 px on the long side.
  function prepare(bmp, part) { // part: how much of the photo, from the middle
    var bw = bmp.width * part, bh = bmp.height * part, k = Math.min(1, 1600 / Math.max(bw, bh));
    var c = document.createElement('canvas');
    c.width = Math.round(bw * k); c.height = Math.round(bh * k);
    var x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(bmp, (bmp.width - bw) / 2, (bmp.height - bh) / 2, bw, bh, 0, 0, c.width, c.height);
    var im = x.getImageData(0, 0, c.width, c.height), d = im.data, hist = new Uint32Array(256), i;
    for (i = 0; i < d.length; i += 4) { d[i] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; hist[d[i]]++; }
    var cut = d.length / 4 * 0.02, lo = 0, hi = 255, a = 0, b = 0;
    while (lo < 254 && (a += hist[lo]) < cut) lo++;
    while (hi > lo + 1 && (b += hist[hi]) < cut) hi--;
    for (i = 0; i < d.length; i += 4) { var g = Math.max(0, Math.min(255, (d[i] - lo) * 255 / (hi - lo))); d[i] = d[i + 1] = d[i + 2] = g; }
    x.putImageData(im, 0, 0);
    return c;
  }

  // lines: [{ words: [{ text, h }] }] -> [{ price, per, sure }], biggest print first
  function findPrices(lines) {
    var found = {};
    function add(price, h, per, sure) {
      price = Math.round(price * 100) / 100;
      if (!(price > 0 && price < 1000) || h < 9) return; // under 9 dots tall is noise
      var k = price.toFixed(2), score = h * (sure ? 1 : 0.6) * (per === 'oz' ? 0.3 : 1);
      if (!found[k] || found[k].score < score) found[k] = { price: price, per: per, sure: sure, score: score };
    }
    lines.forEach(function (line) {
      var text = '', heights = [];
      line.words.forEach(function (w) {
        if (text) { text += ' '; heights.push(0); }
        for (var i = 0; i < w.text.length; i++) heights.push(w.h);
        text += w.text;
      });
      function tall(m) { return Math.max.apply(null, heights.slice(m.index, m.index + m[0].length)); }
      function unit(m) {
        var after = text.slice(m.index + m[0].length, m.index + m[0].length + 14).toLowerCase();
        if (/^\s*(\/|per|a|p\/)?\s*\.?(lb|1b|ib|pound)/.test(after)) return 'lb';
        if (/^\s*(\/|per|p\/)\s*\.?(fl|oz|0z|ounce|ct|count|qt|pt|ea\/|100|sq|sheet)/.test(after)) return 'oz';
        return null;
      }
      var m, re, used = text;
      function each(r, fn) { re = r; while ((m = re.exec(used))) { fn(m); } used = used.replace(r, function (s) { return s.replace(/[^\s]/g, '_'); }); }
      each(/(\d)\s*(?:for|\/)\s*\$\s*(\d{1,3})(?:\s*[.,]\s*(\d{2}))?(?!\d)/gi, function (m) { // 2 for $5
        if (+m[1] > 1) add((+m[2] + (+(m[3] || 0)) / 100) / +m[1], tall(m), 'each, ' + m[1] + ' for $' + m[2] + (m[3] ? '.' + m[3] : ''), true);
      });
      each(/(?:^|[^\d.,])(\d{1,3})\s?[.,·]\s?(\d{2})(?![\d%])/g, function (m) { add(+m[1] + m[2] / 100, tall(m), unit(m), true); });
      each(/(?:^|[^\d.])(\d{1,2})\s?[¢]/g, function (m) { add(m[1] / 100, tall(m), unit(m), true); });
      // Shelf tags often print small raised cents with no dot: "$3 48" or "$348".
      each(/\$\s?(\d{1,2})\s(\d{2})(?!\d)/g, function (m) { add(+m[1] + m[2] / 100, tall(m), unit(m), false); });
      each(/(?:^|[\s$S])(\d{1,2})(\d{2})(?![\d_])/g, function (m) { if (m[0].trim().replace(/\D/g, '').length > 2) add(+m[1] + m[2] / 100, tall(m) * (/\$/.test(m[0]) ? 1 : 0.7), unit(m), false); });
    });
    var list = Object.keys(found).map(function (k) { return found[k]; }).sort(function (a, b) { return b.score - a.score; });
    return list.filter(function (p) { return p.score >= list[0].score * 0.12; }).slice(0, 5);
  }

  // Everything else: text with a dot, "2 for $5", cents, prices per pound.
  function plainText(w, canvas) {
    function pass(mode) {
      return w.setParameters({ tessedit_pageseg_mode: mode }).then(function () { return w.recognize(canvas, {}, { blocks: true, text: false }); }).then(function (res) {
        var lines = [];
        (res.data.blocks || []).forEach(function (b) { b.paragraphs.forEach(function (p) { p.lines.forEach(function (l) {
          lines.push({ words: l.words.map(function (x) { return { text: x.text, h: x.bbox.y1 - x.bbox.y0 }; }) });
        }); }); });
        return lines;
      });
    }
    return pass('11').then(function (lines) { // 11 = scattered text; 6 = one block, tried only if needed
      var p = findPrices(lines);
      return p.some(function (x) { return x.sure; }) ? p : pass('6').then(function (more) { return findPrices(lines.concat(more)); });
    });
  }

  function read(file, debug) {
    return Promise.all([start(), createImageBitmap(file, { imageOrientation: 'from-image' })]).then(function (r) {
      var w = r[0], bmp = r[1];
      var done = raisedCents(w, bmp, debug).then(function (tag) {
        if (tag.some(function (p) { return p.sure; })) return tag.slice(0, 5);
        return plainText(w, prepare(bmp, 1)).then(function (text) {
          return text.length || tag.length ? text : plainText(w, prepare(bmp, 0.6)); // nothing: look closer at the middle
        }).then(function (text) {
          var all = tag.concat(text);
          return all.filter(function (p, i) { return all.findIndex(function (q) { return q.price === p.price; }) === i; }).slice(0, 5);
        });
      });
      function free() { bmp.close(); }
      done.then(free, free);
      return done;
    });
  }
  return { read: read, findPrices: findPrices };
})();
