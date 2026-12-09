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
const KEY = /\b(?:S\s*\/\s*N|SN|SER(?:IAL)?\.?\s*(?:NO|NUM(?:BER)?|#)?\.?)\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9\-\/.]{3,24})/i;
const DATE = /^\d{1,4}[\/.-]\d{1,4}([\/.-]\d{1,4})?$/;

function clean(tok) { return tok.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '').toUpperCase(); }

/** Returns { serial: string (best guess or ''), candidates: string[] } */
export function findSerial(text, exclude = []) {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const ex = new Set(exclude.map((e) => String(e || '').toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean));
  let serial = '';
  for (const l of lines) {
    const m = l.match(KEY);
    if (m) { const v = clean(m[1]); if (/\d/.test(v) && v.length >= 4 && !ex.has(v.replace(/[^A-Z0-9]/g, ''))) { serial = v; break; } }
  }
  const seen = new Set();
  const cands = [];
  for (const tok of text.split(/[\s,;:]+/)) {
    const v = clean(tok);
    if (v.length < 5 || v.length > 22 || DATE.test(v)) continue;
    const digits = (v.match(/\d/g) || []).length;
    if (digits < 3) continue;
    const key = v.replace(/[^A-Z0-9]/g, '');
    if (seen.has(key) || ex.has(key)) continue;
    seen.add(key);
    const score = (/[A-Z]/.test(v) ? 2 : 0) + (v.includes('-') ? 1 : 0) + Math.min(digits, 8) / 4;
    cands.push({ v, score });
  }
  cands.sort((a, b) => b.score - a.score);
  const candidates = cands.map((c) => c.v).filter((v) => v !== serial).slice(0, 5);
  return { serial, candidates };
}

// Words on labels that point to an equipment type. Only a suggestion; you confirm it.
const TYPE_WORDS = [
  ['CT', /\b(COMPUTED\s+TOMOGRAPHY|CTIX|CT[\s-]?80|CT[\s-]?\d{2,3}DR|INTELLIGENT\s+CT|\bCT\s+SCANNER)\b/i],
  ['AIT', /\b(PRO\s*VISION|ADVANCED\s+IMAGING|MILLIMETER\s+WAVE|AIT)\b/i],
  ['ETD', /\b(ITEMISER|IONSCAN|TRACE\s+DETECT|EXPLOSIVES?\s+TRACE|ETD|QS-?B220)\b/i],
  ['WTMD', /\b(METOR|PD\s*6500|CEIA|WALK[\s-]*THROUGH|GARRETT|WTMD|METAL\s+DETECTOR)\b/i],
  ['CAT', /\b(CREDENTIAL\s+AUTHENTICATION|CAT[\s-]?2|CAT\s+UNIT)\b/i],
  ['BLS', /\b(BOTTLED\s+LIQUIDS?|LIQUID\s+SCANNER|BLS)\b/i],
  ['AT X-ray', /\b(620\s*DV|HI[\s-]*SCAN|ADVANCED\s+TECHNOLOGY\s+X|AT[\s-]?2)\b/i],
];
export function guessType(text) {
  for (const [type, re] of TYPE_WORDS) if (re.test(text)) return type;
  return '';
}
