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

async function prep(blob, rotate = 0, filter = 'grayscale(1) contrast(1.35)', max = 1600) {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = document.createElement('canvas');
  c.width = rotate % 180 ? h : w; c.height = rotate % 180 ? w : h;
  const g = c.getContext('2d');
  g.filter = filter;
  g.translate(c.width / 2, c.height / 2); g.rotate((rotate * Math.PI) / 180); g.drawImage(bmp, -w / 2, -h / 2, w, h);
  return c;
}

export async function readText(blob, { needBarcode = true } = {}) {
  const worker = await getWorker();
  const run = async (rot, filter, max) => (await worker.recognize(await prep(blob, rot, filter, max))).data;
  let best = await run(0);
  let text = best.text || '';
  // Glare, texture or a photo of a screen: add a softer second pass and keep both readings.
  if ((best.confidence || 0) < 60) {
    const soft = await run(0, 'grayscale(1) blur(1px) contrast(1.6)');
    text += '\n' + (soft.text || '');
    if ((soft.confidence || 0) > (best.confidence || 0)) best = soft;
  }
  // Very poor read: the photo may be sideways. Only switch if another way round is clearly better.
  if ((best.confidence || 0) < 45) {
    for (const rot of [90, 270]) {
      const d = await run(rot);
      if ((d.confidence || 0) > (best.confidence || 0) + 15) { best = d; text = d.text || ''; break; }
    }
  }
  // No full TSA barcode number yet: small print needs more pixels, so read once more at full size.
  if (needBarcode && !/8004\D{0,3}\d{9}/.test(text)) {
    const big = await run(0, 'grayscale(1) contrast(1.5)', 2800);
    text += '\n' + (big.text || '');
  }
  return text;
}

// ---------- making sense of the text ----------
const KEY = /(?:^|[^A-Z0-9])(?:[S5$]\s*[\/I1l|\\.]?\s*N|SER(?:IAL)?\.?\s*(?:NO|NUM(?:BER)?|#)?\.?)\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9\-\/.]{3,24})/i;
const DATE = /^\d{1,4}[\/.-]\d{1,4}([\/.-]\d{1,4})?$/;

function clean(tok) { return tok.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '').toUpperCase(); }

const digitsOf = (v) => String(v || '').replace(/\D/g, '');

// GS1-style printed numbers such as "(8004) 855057000 001020717", kept exactly as printed.
function gs1Printed(text) {
  const out = [];
  const re = /[(\[{]\s*(\d{2,4})\s*[)\]}]\s*(\d[\d ]{4,40}\d)/g;
  let m;
  while ((m = re.exec(text))) {
    let body = m[2].replace(/\s+/g, ' ').trim();
    if (m[1] === '8004') body = fixTsaPrefix(body);
    out.push(`(${m[1]}) ${body}`);
  }
  return out;
}

// TSA property stickers all start with the GS1 company prefix 855057000 after (8004).
// If the text reader got one or two of those digits wrong, put the known prefix back.
export const TSA_PREFIX = '855057000';
function fixTsaPrefix(body) {
  const parts = body.split(' ');
  if (parts.length > 1 && parts[0] !== TSA_PREFIX && parts[0].length >= 8 && parts[0].length <= 11 && editDistance(parts[0], TSA_PREFIX) <= 2) {
    parts[0] = TSA_PREFIX; return parts.join(' ');
  }
  const d = body.replace(/\D/g, '');
  if (!d.startsWith(TSA_PREFIX) && d.length >= 17 && d.length <= 20 && editDistance(d.slice(0, d.length - 9), TSA_PREFIX) <= 2) {
    return TSA_PREFIX + ' ' + d.slice(-9);
  }
  return body;
}
// Digits OCR often mixes up on small print (5/6, 0/8, 3/8, 1/7) count as half a mistake.
const LOOKALIKE = new Set(['56', '65', '08', '80', '38', '83', '17', '71', '69', '96']);
function subCost(x, y) { return x === y ? 0 : LOOKALIKE.has(x + y) ? 0.5 : 1; }
function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + subCost(a[i - 1], b[j - 1]));
  }
  return dp[a.length][b.length];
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
export function findCodes(text, { serial: haveSerial = '', barcode: haveBarcode = '', rules = [] } = {}) {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const used = new Set([digitsOf(haveBarcode), norm(haveSerial)].filter(Boolean));

  // Barcode numbers: printed GS1 lines first, then long digit runs (groups on one line joined).
  const bc = [];
  for (const g of gs1Printed(text)) { bc.push(digitsOf(g)); bc.push(g); }
  for (const l of lines) {
    const runs = l.match(/\d[\d ]{7,40}\d/g) || [];
    for (const r of runs) { const v = fixTsaPrefix(r.replace(/\s+/g, ' ').trim()); if (digitsOf(v).length >= 12) { bc.push(v); if (v.includes(' ')) bc.push(digitsOf(v)); } }
  }
  const barcodeCands = uniq(bc).filter((v) => v !== haveBarcode).slice(0, 5);
  const bcDigits = new Set(bc.map(digitsOf));
  const partOfBarcode = (v) => { const d = digitsOf(v); if (!/[A-Z]/.test(v) && d.length >= 8 && d.length <= 11 && editDistance(d, TSA_PREFIX) <= 2) return true; return d.length >= 5 && [...bcDigits, digitsOf(haveBarcode)].some((x) => x && x.includes(d)) && !/[A-Z]/.test(v); };

  let serial = '';
  let ruleSerial = '';
  for (const r of rules) { const v = applyRule(r, lines); if (v && !partOfBarcode(v)) { ruleSerial = v; break; } }
  for (const l of lines) {
    const m = l.match(KEY);
    if (m) { const v = clean(m[1]); if (/\d/.test(v) && v.length >= 4 && !used.has(norm(v)) && !partOfBarcode(v)) { serial = v; break; } }
  }
  // Words that mean "this number is NOT the serial".
  const NOT_SERIAL = /\b(MODEL|MOD\.?|P\s*[\/I1]?\s*N|PART|REV|STD|UL|IEC|CSA|CAN|NO\.\s*\d|VAC|VOLT|AMP|HZ|TEL|PHONE|FAX|DRIVE|MA\s+\d{5}|USA|C22)\b/i;
  const cands = [];
  for (const line of lines) {
    const bad = NOT_SERIAL.test(line);
    const nearSn = /(?:^|[^A-Z0-9])[S5$]\s*[\/I1l|\\.]?\s*N\b/i.test(line);
    for (const tok of line.split(/[\s,;:]+/)) {
      const v = clean(tok);
      if (v.length < 5 || v.length > 22 || DATE.test(v)) continue;
      const digits = (v.match(/\d/g) || []).length;
      if (digits < 3 || partOfBarcode(v) || /^P[I1\/]?N\d/.test(v) || /^\d{3}-\d{3}-\d{4}$/.test(v)) continue;
      const score = (/[A-Z]/.test(v) ? 2 : 0) + (v.includes('-') ? 1 : 0) + Math.min(digits, 8) / 4 + (nearSn ? 6 : 0) - (bad ? 5 : 0);
      cands.push({ v, score, bad });
      // IDs like 1340.0046K02-101639-HX: offer each long-number part on its own too.
      const segs = v.split('-');
      if (segs.length >= 2) for (const seg of segs) if (/^\d{5,10}$/.test(seg) && !partOfBarcode(seg)) cands.push({ v: seg, score: score - 0.5 + (/^ID\b/i.test(line) ? 2 : 0), bad });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  // No "S/N" found: use the strongest serial-looking number that isn't next to a model/part/standard label.
  let guess = '';
  if (!serial) { const g = cands.find((c) => !c.bad && /[A-Z]/.test(c.v) && /\d{3}/.test(c.v) && c.v.includes('-')) || cands.find((c) => !c.bad && c.score >= 4); if (g) guess = g.v; }
  let fromRule = false;
  if (!serial && ruleSerial) { serial = ruleSerial; fromRule = true; }
  const best = serial || guess;
  const serialCands = uniq(cands.map((c) => c.v)).filter((v) => norm(v) !== norm(best) && norm(v) !== norm(haveSerial)).slice(0, 5);
  return { serial, fromRule, guess, serialCands, barcode: barcodeCands[0] && gs1Printed(text).length ? barcodeCands[0] : '', barcodeCands };
}
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---------- learning where a maker puts the serial ----------
// A rule says: on the line that starts with ANCHOR (for example "ID"), the serial is part N of the dash-separated code.
const tokenRe = /[A-Z0-9][A-Z0-9.\-\/]{4,40}/gi;
export function learnRule(text, serial) {
  const want = norm(serial); if (!want || want.length < 4) return null;
  for (const line of text.split(/\n+/)) {
    const toks = line.match(tokenRe) || [];
    for (const tok of toks) {
      const segs = tok.toUpperCase().split('-');
      const idx = segs.findIndex((x) => norm(x) === want);
      if (idx === -1 || segs.length < 2) continue;
      const anchor = norm(line.slice(0, line.toUpperCase().indexOf(tok.toUpperCase())).split(/\s+/).filter(Boolean).pop() || '');
      return { anchor, segs: segs.length, idx, shape: segs.map((x) => (/^\d+$/.test(x) ? 'n' + x.length : 'x')).join('|') };
    }
  }
  return null;
}
function applyRule(rule, lines) {
  for (const line of lines) {
    const toks = line.match(tokenRe) || [];
    for (const tok of toks) {
      const segs = tok.toUpperCase().split('-');
      if (segs.length !== rule.segs) continue;
      const before = norm(line.slice(0, line.toUpperCase().indexOf(tok.toUpperCase())).split(/\s+/).filter(Boolean).pop() || '');
      if (rule.anchor && before !== rule.anchor) continue;
      const seg = segs[rule.idx];
      const shape = rule.shape.split('|')[rule.idx];
      if (shape.startsWith('n') ? new RegExp('^\\d{' + Math.max(4, +shape.slice(1) - 1) + ',' + (+shape.slice(1) + 1) + '}$').test(seg) : seg) return seg;
    }
  }
  return '';
}
function uniq(list) { const seen = new Set(); return list.filter((v) => { const k = v.toUpperCase(); if (!v || seen.has(k)) return false; seen.add(k); return true; }); }

// Words on labels that point to an equipment type. Only a suggestion; you confirm it.
const TYPE_WORDS = [
  ['CT', /\b(COMPUTED\s+TOMOGRAPHY|CTIX|CT[\s-]?80|CT[\s-]?\d{2,3}DR|INTELLIGENT\s+CT|\bCT\s+SCANNER)\b/i],
  ['AIT', /\b(PRO\s*VISION|ADVANCED\s+IMAGING|MILLIMETER\s+WAVE|QPS\s*\d{2,4}|R&S\s*QPS|ROHDE|SECURITY\s+SCANNER|BODY\s+SCANNER|AIT)\b/i],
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
