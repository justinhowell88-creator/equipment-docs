// Reads label text on the phone (Tesseract.js, vendored, works offline once loaded).
// Free: no API key, no signal needed after the first load.

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
let workerPromise;
let scriptPromise;

function loadScript() {
  if (window.Tesseract) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = BASE + 'tesseract.min.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load text reader.'));
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript();
      return window.Tesseract.createWorker('eng', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE + 'core',
        langPath: BASE + 'lang',
        gzip: true,
      });
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

// Download the reader's files in the background so they are on the phone before you lose signal.
export function warmUp() { getWorker().catch(() => {}); }

async function prep(blob, rotate = 0) {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas');
  c.width = rotate % 180 ? h : w; c.height = rotate % 180 ? w : h;
  const g = c.getContext('2d');
  g.filter = 'grayscale(1) contrast(1.35)';
  g.translate(c.width / 2, c.height / 2); g.rotate((rotate * Math.PI) / 180); g.drawImage(bmp, -w / 2, -h / 2, w, h);
  return c;
}

export async function readText(blob) {
  const worker = await getWorker();
  const { data } = await worker.recognize(await prep(blob));
  return data.text || '';
}

// ---------- making sense of the text ----------
const KEY = /\b(?:S\s*[\/I1l|]\s*N|SN|SER(?:IAL)?\.?\s*(?:NO|NUM(?:BER)?|#)?\.?)\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9\-\/.]{3,24})/i;
const DATE = /^\d{1,4}[\/.-]\d{1,4}([\/.-]\d{1,4})?$/;

function clean(tok) { return tok.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '').toUpperCase(); }

const digitsOf = (v) => String(v || '').replace(/\D/g, '');

// GS1-style printed numbers such as "(8004) 855057000 001020717", kept exactly as printed.
function gs1Printed(text) {
  const out = [];
  const re = /[(\[{]\s*(\d{2,4})\s*[)\]}]\s*(\d[\d ]{4,40}\d)/g;
  let m;
  while ((m = re.exec(text))) out.push(`(${m[1]}) ${m[2].replace(/\s+/g, ' ').trim()}`);
  return out;
}

/** Turns a decoded barcode into the number as printed on the sticker, e.g. "(8004) 855057000 001020717". */
export function formatBarcode(raw, text = '') {
  let v = String(raw || '').replace(/^\]C1/, '').replace(/[\x1dè]/g, '').trim();
  if (!v) return '';
  const printed = gs1Printed(text).find((p) => digitsOf(p) === digitsOf(v));
  if (printed || /^8004\d{6,}$/.test(v)) return digitsOf(v); // full number, digits only (e.g. 8004855057000001020717)
  return v;
}

/**
 * Pulls likely serial numbers and TSA barcode numbers out of label text.
 * Returns { serial, serialCands, barcode, barcodeCands }.
 */
export function findCodes(text, { serial: haveSerial = '', barcode: haveBarcode = '' } = {}) {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const used = new Set([digitsOf(haveBarcode), norm(haveSerial)].filter(Boolean));

  // Barcode numbers: printed GS1 lines first, then long digit runs (groups on one line joined).
  const bc = [];
  for (const g of gs1Printed(text)) { bc.push(digitsOf(g)); bc.push(g); }
  for (const l of lines) {
    const runs = l.match(/\d[\d ]{7,40}\d/g) || [];
    for (const r of runs) { const v = r.replace(/\s+/g, ' ').trim(); if (digitsOf(v).length >= 12) { bc.push(v); if (v.includes(' ')) bc.push(digitsOf(v)); } }
  }
  const barcodeCands = uniq(bc).filter((v) => v !== haveBarcode).slice(0, 5);
  const bcDigits = new Set(bc.map(digitsOf));
  const partOfBarcode = (v) => { const d = digitsOf(v); return d.length >= 5 && [...bcDigits, digitsOf(haveBarcode)].some((x) => x && x.includes(d)) && !/[A-Z]/.test(v); };

  let serial = '';
  for (const l of lines) {
    const m = l.match(KEY);
    if (m) { const v = clean(m[1]); if (/\d/.test(v) && v.length >= 4 && !used.has(norm(v)) && !partOfBarcode(v)) { serial = v; break; } }
  }
  const cands = [];
  for (const tok of text.split(/[\s,;:]+/)) {
    const v = clean(tok);
    if (v.length < 5 || v.length > 22 || DATE.test(v)) continue;
    const digits = (v.match(/\d/g) || []).length;
    if (digits < 3 || partOfBarcode(v) || /^P[I1\/]?N\d/.test(v)) continue;
    const score = (/[A-Z]/.test(v) ? 2 : 0) + (v.includes('-') ? 1 : 0) + Math.min(digits, 8) / 4;
    cands.push({ v, score });
  }
  cands.sort((a, b) => b.score - a.score);
  const serialCands = uniq(cands.map((c) => c.v)).filter((v) => norm(v) !== norm(serial) && norm(v) !== norm(haveSerial)).slice(0, 5);
  return { serial, serialCands, barcode: barcodeCands[0] && gs1Printed(text).length ? barcodeCands[0] : '', barcodeCands };
}
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function uniq(list) { const seen = new Set(); return list.filter((v) => { const k = v.toUpperCase(); if (!v || seen.has(k)) return false; seen.add(k); return true; }); }

// Words on labels that point to an equipment type. Only a suggestion; you confirm it.
const TYPE_WORDS = [
  ['CT', /\b(COMPUTED\s+TOMOGRAPHY|CTIX|CT[\s-]?80|CT[\s-]?\d{2,3}DR|INTELLIGENT\s+CT|\bCT\s+SCANNER)\b/i],
  ['AIT', /\b(PRO\s*VISION|ADVANCED\s+IMAGING|MILLIMETER\s+WAVE|AIT)\b/i],
  ['ETD', /\b(ITEMISER|IONSCAN|TRACE\s+DETECT|EXPLOSIVES?\s+TRACE|ETD|QS-?B\d{3,4})\b/i],
  ['WTMD', /\b(METOR|PD\s*6500|CEIA|WALK[\s-]*THROUGH|GARRETT|WTMD|METAL\s+DETECTOR)\b/i],
  ['CAT', /\b(CREDENTIAL\s+AUTHENTICATION|CAT[\s-]?2|CAT\s+UNIT)\b/i],
  ['BLS', /\b(BOTTLED\s+LIQUIDS?|LIQUID\s+SCANNER|BLS)\b/i],
  ['AT X-ray', /\b(620\s*DV|HI[\s-]*SCAN|ADVANCED\s+TECHNOLOGY\s+X|AT[\s-]?2)\b/i],
];
export function guessType(text) {
  for (const [type, re] of TYPE_WORDS) if (re.test(text)) return type;
  return '';
}
