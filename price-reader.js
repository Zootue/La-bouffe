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

  // Grey, contrast-stretched copy, at most 1600 px on the long side.
  function prepare(file) {
    return createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bmp) {
      var k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      var x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(bmp, 0, 0, c.width, c.height);
      var im = x.getImageData(0, 0, c.width, c.height), d = im.data, hist = new Uint32Array(256), i;
      for (i = 0; i < d.length; i += 4) { d[i] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8; hist[d[i]]++; }
      var cut = d.length / 4 * 0.02, lo = 0, hi = 255, a = 0, b = 0;
      while (lo < 254 && (a += hist[lo]) < cut) lo++;
      while (hi > lo + 1 && (b += hist[hi]) < cut) hi--;
      for (i = 0; i < d.length; i += 4) { var g = Math.max(0, Math.min(255, (d[i] - lo) * 255 / (hi - lo))); d[i] = d[i + 1] = d[i + 2] = g; }
      x.putImageData(im, 0, 0);
      return c;
    });
  }

  // lines: [{ words: [{ text, h }] }] -> [{ price, per, sure }], biggest print first
  function findPrices(lines) {
    var found = {};
    function add(price, h, per, sure) {
      price = Math.round(price * 100) / 100;
      if (!(price > 0 && price < 1000)) return;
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

  function read(file) {
    return Promise.all([start(), prepare(file)]).then(function (r) {
      var w = r[0], canvas = r[1];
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
    });
  }
  return { read: read, findPrices: findPrices };
})();
