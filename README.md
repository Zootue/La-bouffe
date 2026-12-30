# La bouffe

Grocery list sorted by store section, tagged by store, with prices (typed or read by camera)
and a daily, weekly or monthly cost report.

- **App:** `index.html`, `app.css`, `app.js`; `sections.js` (which words go in which store section, and the section order for each store);
  `price-reader.js` and `ocr/` (reads price tags on the phone; price-tag photos are never uploaded);
  `photos.js` (item photos: shrinks them and keeps them on the phone); `sw.js` (opens with no signal).
- **Data:** the Google Sheet "La bouffe Data", through the Apps Script in `apps-script/Code.gs`.
  The phone keeps a copy and sends changes when it has a connection. No data is stored in this repository.
- **Settings:** `config.js` holds the Apps Script web app address.

## Setting up the backend (one time)

1. Open the Sheet "La bouffe Data" › **Extensions › Apps Script**.
2. Replace everything in `Code.gs` with the contents of `apps-script/Code.gs`, then **Save**.
3. Reload the Sheet. Choose **La bouffe › Set passcode…** and allow access when Google asks.
4. In Apps Script: **Deploy › New deployment** › type **Web app**, *Execute as:* **Me**,
   *Who has access:* **Anyone** › **Deploy**. Copy the Web app URL (ends in `/exec`).
5. Put that URL in `config.js`.

When `Code.gs` changes later: **Deploy › Manage deployments** › edit (pencil) › *Version:* **New version** › **Deploy**.
When app files change: raise `VERSION` in `sw.js`, or phones keep the old copy.

## Sign-in

One passcode. A device stays signed in for 30 days. Five wrong tries lock sign-in for 15 minutes.

## Item order

Drag the two lines at the right of an item to move it within its section. New items go last, and ticked items stay below unticked ones.
The order is kept in the List tab's **created** column (lowest first), so a moved item's number is no longer the time it was added.

## Item photos

Tap an item › **Take photo** or **Choose from phone**. One photo per item. It is shrunk to a small JPEG
without location details, kept on the phone, and saved in the Sheet's **Photos** tab so other signed-in devices see it.
The photo is deleted when its item leaves the list.

## Sheet rules

- Keep the column headers and the id columns as they are. You can add your own columns.
- Change prices in the app rather than in the Sheet: the app works out each total itself.
- If two phones change the same item, the change that reaches the Sheet last is kept.

## Included software

[Tesseract.js](https://github.com/naptha/tesseract.js) and its English data (Apache 2.0, `ocr/LICENSE`).
Fonts: Barlow Condensed, IBM Plex Mono, Public Sans (SIL Open Font License 1.1).
