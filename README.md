# Equipment Docs

Phone web app for documenting airport checkpoint equipment (CT, AIT, ETD, WTMD, CAT, …) with photos, organized by
Airport > Terminal > Lane, each item marked Incoming or Outgoing. Builds a Leidos-themed PDF report on the phone and
hands it to the phone's email app (share sheet) to send.

## How it works
- **Offline first.** Everything is stored on the phone (IndexedDB). The app's files are cached by a service worker, so it
  opens and works with no signal.
- **Free reading on the phone.** Serial numbers are read from label photos with Tesseract.js (vendored in
  `vendor/tesseract`, works offline after the first load), and TSA barcodes with the native BarcodeDetector or ZXing.
  Equipment type is guessed from label words or remembered from earlier visits. No key or account needed.
- **Optional AI.** With a Claude API key (Settings), an "Ask AI" button sends photos to Claude (`claude-opus-5-5`), and it
  runs by itself only when the phone couldn't find a serial. The AI only fills empty fields and flags the item "Check AI".
- **Learning.** Serial/barcode → type is remembered on save ("Matched from previous visit"), and type corrections are sent
  to the AI as hints next time.
- **Voice notes.** Uses the browser's speech recognition where available; otherwise the keyboard's mic.
- **Report.** jsPDF, built on the phone: summary by terminal, a section per terminal, a block per lane, incoming then
  outgoing, every photo in a 4-across grid.
- **Backup.** Settings → Save backup file (all data and photos as one JSON file; the API key is never included).

## Files
- `index.html`, `styles.css`, `manifest.webmanifest`, `sw.js` (offline cache; bump `VERSION` on every change)
- `js/app.js` screens and actions · `js/db.js` storage and backup · `js/ai.js` Claude call · `js/pdf.js` report · `js/ocr.js` on-phone text reading
- `vendor/jspdf.umd.min.js` (jsPDF 4.2.1) · `vendor/zxing-library-0.23.0.min.js` · `vendor/tesseract/` (tesseract.js 7.0.0, core 7.0.0, eng best_int) · `vendor/anthropic-sdk-1.14.0.mjs` (@anthropic-ai/sdk 1.14.0, bundled with esbuild)

## Hosting
Any static HTTPS host works (camera, install and offline need HTTPS). No build step and no server code.

## Later
Accounts and shared data for teammates would add a small backend (sync + storage) and move the API key server-side.
