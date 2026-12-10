import { db, uid, getSetting, setSetting, askPersistent, exportBackup, importBackup } from './db.js';
import { TYPES, readEquipment, friendlyError } from './ai.js';
import { buildReport } from './pdf.js';
import { AIRPORTS } from './airports.js';
import { readText, findCodes, formatBarcode, guessType, warmUp, learnRule } from './ocr.js';

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fmtDate = (ts) => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const DAMAGE = 'Damage';
const CAPTIONS = ['Front', 'Data plate / serial', 'TSA barcode', 'Rear / side', 'Detail', 'Detail', 'Detail', 'Detail'];
const MIN_PHOTOS = 3;
const icon = {
  back: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  chev: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8B93A1" stroke-width="2.2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>',
  cam: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  mic: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  gear: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  machine: '<svg aria-hidden="true" width="40" height="32" viewBox="0 0 40 32" fill="none" stroke="#5B6B85" stroke-width="2"><rect x="2" y="6" width="36" height="20" rx="3"/><rect x="12" y="10" width="16" height="12" rx="6"/><path d="M2 28h36"/></svg>',
};

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// Small in-app dialog (the browser's confirm/prompt are unreliable in installed apps).
function dialog({ title, body = '', input = null, buttons }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <h2>${esc(title)}</h2>${body ? `<p>${body}</p>` : ''}
      ${input ? `<input id="dlg-in" class="in" value="${esc(input.value || '')}" placeholder="${esc(input.placeholder || '')}" autocomplete="off">` : ''}
      <div class="sheet-btns">${buttons.map((b, i) => `<button class="btn ${b.kind || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div></div>`;
    document.body.appendChild(wrap);
    const inp = wrap.querySelector('#dlg-in'); if (inp) setTimeout(() => inp.focus(), 50);
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b && e.target !== wrap) return;
      const btn = b ? buttons[+b.dataset.i] : { value: null };
      const val = inp ? inp.value.trim() : true;
      wrap.remove();
      resolve(btn.value === undefined ? val : (btn.value === 'input' ? val : btn.value));
    });
  });
}

// ---------- photos ----------
async function compress(file, maxSide = 1600, q = 0.82) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', q));
}
// Reads barcodes on the phone itself (no signal or AI needed).
async function detectBarcode(blob) {
  try {
    if ('BarcodeDetector' in window) {
      const det = new window.BarcodeDetector();
      const codes = await det.detect(await createImageBitmap(blob));
      const c = codes.find((x) => x.rawValue && x.format !== 'qr_code') || codes[0];
      if (c && c.rawValue) return c.rawValue;
    }
  } catch (e) { /* fall through to ZXing */ }
  return zxingDecode(blob);
}
async function zxingDecode(blob) {
  const Z = window.ZXing; if (!Z) return '';
  const bmp = await createImageBitmap(blob);
  const hints = new Map();
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.CODE_93,
    Z.BarcodeFormat.ITF, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.CODABAR, Z.BarcodeFormat.DATA_MATRIX, Z.BarcodeFormat.QR_CODE, Z.BarcodeFormat.PDF_417]);
  const reader = new Z.MultiFormatReader(); reader.setHints(hints);
  for (const side of [1600, 1000, 2400]) {
    for (const rot of [0, 90]) {
      const s = Math.min(1, side / Math.max(bmp.width, bmp.height));
      const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
      const c = document.createElement('canvas');
      c.width = rot ? h : w; c.height = rot ? w : h;
      const g = c.getContext('2d');
      if (rot) { g.translate(h, 0); g.rotate(Math.PI / 2); }
      g.drawImage(bmp, 0, 0, w, h);
      try {
        const src = new Z.HTMLCanvasElementLuminanceSource(c);
        const res = reader.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(src)));
        if (res && res.getText()) return res.getText();
      } catch (e) { /* not found at this size */ }
    }
  }
  return '';
}
const urls = new Map();
function photoURL(p) { if (!urls.has(p.id)) urls.set(p.id, URL.createObjectURL(p.blob)); return urls.get(p.id); }

// ---------- state ----------
const S = { stack: [{ name: 'home' }], editLanes: false, draft: null, aiBusy: false, report: null };
const route = () => S.stack[S.stack.length - 1];
function go(name, params = {}) { S.stack.push({ name, ...params }); history.pushState({ d: S.stack.length }, ''); render(true); }
function back() { if (S.stack.length > 1) history.back(); }
window.addEventListener('popstate', () => { if (S.stack.length > 1) { S.stack.pop(); if (route().name !== 'item') S.draft = null; render(true); } });

// ---------- data queries ----------
const lanesOf = async (terminalId) => (await db.byIndex('lanes', 'terminalId', terminalId)).sort((a, b) => a.order - b.order);
const terminalsOf = async (airportId) => (await db.byIndex('terminals', 'airportId', airportId)).sort((a, b) => a.order - b.order);
const itemsOf = async (laneId) => (await db.byIndex('items', 'laneId', laneId)).sort((a, b) => a.createdAt - b.createdAt);
// Deleting removes everything underneath (items and their photos) from this phone.
async function delLane(id) { for (const it of await itemsOf(id)) { for (const p of await photosOf(it.id)) await db.del('photos', p.id); await db.del('items', it.id); } await db.del('lanes', id); }
async function delTerminal(id) { for (const l of await lanesOf(id)) await delLane(l.id); await db.del('terminals', id); }
async function countUnder(lanes) { let n = 0; for (const l of lanes) n += (await itemsOf(l.id)).length; return n; }
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const photosOf = async (itemId) => (await db.byIndex('photos', 'itemId', itemId)).sort((a, b) => a.order - b.order);
async function pendingAI() { return (await db.all('items')).filter((i) => i.aiStatus === 'pending').length; }
function dirSummary(items) {
  const f = (d) => items.filter((i) => i.dir === d).map((i) => i.type || '?').join(', ');
  const a = f('in'), b = f('out');
  return [a && 'In: ' + a, b && 'Out: ' + b].filter(Boolean).join(' · ');
}

// ---------- header ----------
async function header(title, crumb) {
  const p = await pendingAI();
  const online = navigator.onLine;
  const pill = online
    ? (p ? `<span class="dot"></span>AI reading ${p}` : '<span class="dot"></span>Online')
    : `<span class="dot"></span>Offline${p ? ' · ' + p + ' waiting' : ''}`;
  $('#hd').innerHTML = `${S.stack.length > 1 ? `<button class="iconbtn" data-a="back" aria-label="Back">${icon.back}</button>` : ''}
    <div class="hd-t"><div class="crumb">${esc(crumb || '')}</div><div class="ttl">${esc(title)}</div></div>
    <button class="pill ${online ? (p ? 'busy' : 'on') : 'off'}" data-a="pill">${pill}</button>
    ${route().name === 'home' ? `<button class="iconbtn" data-a="settings" aria-label="Settings">${icon.gear}</button>` : ''}`;
}

// ---------- screens ----------
async function vHome() {
  const airports = (await db.all('airports')).sort((a, b) => a.code.localeCompare(b.code));
  await header('Equipment Docs', 'Airports');
  return `<div class="pad">
    ${airports.length ? airports.map((a) => `<button class="row" data-a="airport" data-id="${a.id}">
      <div class="badge">${esc(a.code)}</div><div class="grow"><div class="b">${esc(a.name)}</div></div>${icon.chev}</button>`).join('')
    : '<div class="empty">Add the first airport to get started.</div>'}
    <form class="card stack" data-f="addAirport">
      <div class="lbl">Add airport</div>
      <div class="two"><input class="in" name="code" placeholder="Code (DFW)" maxlength="5" required autocapitalize="characters">
      <input class="in" name="name" placeholder="Airport name" required></div>
      <button class="btn">Add airport</button>
    </form></div>`;
}

async function vAirport() {
  const r = route();
  const ap = await db.get('airports', r.id);
  const terms = await terminalsOf(ap.id);
  if (!r.terminalId || !terms.find((t) => t.id === r.terminalId)) r.terminalId = terms[0] && terms[0].id;
  const term = terms.find((t) => t.id === r.terminalId);
  await header(ap.name, ap.code);
  let lanesHtml = '';
  if (term) {
    const lanes = await lanesOf(term.id);
    const active = lanes.filter((l) => !l.retired), retired = lanes.filter((l) => l.retired);
    const rows = await Promise.all(active.map(async (l, idx) => {
      const its = await itemsOf(l.id);
      const p = its.filter((i) => i.aiStatus === 'pending').length;
      if (S.editLanes) {
        return `<div class="card editrow"><input class="in" data-lane-name="${l.id}" value="${esc(l.name)}" aria-label="Lane name">
          <input class="in sm" data-lane-cp="${l.id}" value="${esc(l.checkpoint || '')}" placeholder="Checkpoint (optional)" aria-label="Checkpoint">
          <div class="editbtns"><button class="mini" data-a="laneUp" data-id="${l.id}" ${idx ? '' : 'disabled'} aria-label="Move up">↑</button>
          <button class="mini" data-a="laneDown" data-id="${l.id}" ${idx < active.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button>
          <button class="mini warn" data-a="laneRemove" data-id="${l.id}">${its.length ? 'Retire' : 'Delete'}</button></div></div>`;
      }
      return `<button class="row" data-a="lane" data-id="${l.id}"><div class="grow"><div class="b">${esc(l.name)}</div>
        <div class="sub">${its.length ? esc(dirSummary(its)) : 'Not started'}${l.checkpoint ? ' · ' + esc(l.checkpoint) : ''}</div></div>
        ${p ? `<span class="tag wait">${p} for AI</span>` : ''}${icon.chev}</button>`;
    }));
    lanesHtml = `<div class="between"><div class="lbl">Lanes in Terminal ${esc(term.name)}</div>
        <button class="link" data-a="toggleEdit">${S.editLanes ? 'Done' : 'Edit lanes'}</button></div>
      ${rows.join('') || '<div class="empty">No lanes yet.</div>'}
      <button class="btn ghost" data-a="addLane">+ Add lane</button>
      ${retired.length ? `<details class="card"><summary>Retired lanes (${retired.length})</summary>${retired.map((l) => `<div class="between pad-s"><span>${esc(l.name)}</span><span><button class="link" data-a="laneRestore" data-id="${l.id}">Restore</button> · <button class="link" data-a="laneDelete" data-id="${l.id}">Delete</button></span></div>`).join('')}</details>` : ''}
      ${S.editLanes ? `<button class="btn danger" data-a="termDelete" data-id="${term.id}">Delete Terminal ${esc(term.name)}</button>` : ''}`;
  }
  return `<div class="pad">
    <div class="stack-s"><div class="lbl">Terminal</div><div class="chips">
      ${terms.map((t) => `<button class="chip${t.id === r.terminalId ? ' sel' : ''}" data-a="term" data-id="${t.id}">${esc(t.name)}</button>`).join('')}
      <button class="chip add" data-a="addTerm">+ Terminal</button></div></div>
    ${term ? lanesHtml : '<div class="empty">Add a terminal (for example A, B or D).</div>'}
    <button class="btn ghost" data-a="report">Build report</button>
    <button class="btn danger" data-a="airportDelete">Delete airport</button></div>`;
}

async function vLane() {
  const r = route();
  const lane = await db.get('lanes', r.id);
  const term = await db.get('terminals', lane.terminalId);
  const ap = await db.get('airports', term.airportId);
  r.dir = r.dir || 'in';
  const its = await itemsOf(lane.id);
  const sel = its.filter((i) => i.dir === r.dir);
  const cards = await Promise.all(sel.map(async (i) => {
    const ph = await photosOf(i.id);
    const status = i.aiStatus === 'pending' ? '<span class="tag wait">AI waiting</span>'
      : i.needsReview ? '<span class="tag review">Check AI</span>'
      : ph.filter((x) => x.caption !== DAMAGE).length < MIN_PHOTOS ? `<span class="tag wait">${ph.filter((x) => x.caption !== DAMAGE).length}/${MIN_PHOTOS} photos</span>` : '';
    return `<button class="card item" data-a="editItem" data-id="${i.id}"><div class="thumb">${ph[0] ? `<img alt="" src="${photoURL(ph[0])}">` : icon.machine}</div>
      <div class="grow"><div class="flex"><span class="type">${esc(i.type || '?')}</span>${i.damaged ? '<span class="tag bad">Damaged</span>' : ''}<span class="sub xs">${ph.length} photos · ${fmtDate(i.createdAt)}</span></div>
      <div class="b sm mt">S/N ${esc(i.serial || '-')}</div><div class="sub xs">Barcode ${esc(i.barcode || '-')}</div></div>${status}</button>`;
  }));
  const seg = (d) => `<button class="segb${r.dir === d ? ' on' : ''}" data-a="dir" data-d="${d}" aria-pressed="${r.dir === d}">${d === 'in' ? 'Incoming' : 'Outgoing'} <span class="cnt">${its.filter((i) => i.dir === d).length}</span></button>`;
  await header(lane.name, `${ap.code} / Terminal ${term.name}`);
  const word = r.dir === 'in' ? 'incoming' : 'outgoing';
  return `<div class="pad pb"><div class="seg" role="group" aria-label="Incoming or outgoing">${seg('in')}${seg('out')}</div>
    ${cards.join('') || `<div class="empty">No ${word} equipment in this lane yet.</div>`}</div>
    <div class="fab"><button class="btn" data-a="newItem">${icon.cam}Add ${word} equipment</button></div>`;
}

async function vItem() {
  const d = S.draft;
  if (!d) return '';
  const lane = await db.get('lanes', d.laneId);
  const term = await db.get('terminals', lane.terminalId);
  const ap = await db.get('airports', term.airportId);
  const allLanes = (await lanesOf(term.id)).filter((l) => !l.retired || l.id === d.laneId);
  const apiKey = await getSetting('apiKey');
  await header(d.isNew ? 'New equipment' : 'Edit equipment', `${ap.code} / T${term.name} / ${lane.name}`);
  const ai = d.ai;
  let aiBox = '';
  if (d.ocrBusy) aiBox = '<div class="note info"><span class="spin"></span> Reading the label text…</div>';
  else if (d.ocrError && !d.serial) aiBox = `<div class="note warn">${esc(d.ocrError)}</div>`;
  if (aiBox) { /* shown */ }
  else if (S.aiBusy) aiBox = '<div class="note info"><span class="spin"></span> Reading type, serial and TSA barcode…</div>';
  else if (d.aiError) aiBox = `<div class="note warn">${esc(d.aiError)}</div>`;
  else if (ai) aiBox = `<div class="note info">AI suggests <b>${esc(ai.type === 'Other' && ai.type_other ? ai.type_other : ai.type)}</b> (${esc(ai.confidence)} confidence)${ai.notes ? '. ' + esc(ai.notes) : ''}</div>`;
  else if (d.serialFrom === 'label' && d.serial) aiBox = '<div class="note ok">Serial read from the label. Check it matches.</div>';
  else if (d.serialFrom === 'rule' && d.serial) aiBox = '<div class="note ok">Serial filled in the way you picked it last time for this kind of label. Check it matches.</div>';
  else if (d.serialFrom === 'guess' && d.serial) aiBox = '<div class="note ok">Serial filled in from the label (best match). Check it, or tap another number below.</div>';
  else if (d.photos.length && !d.serial && d.ocrText !== undefined) aiBox = (d.serialCands || []).length
    ? '<div class="note muted">No serial found yet. Tap the right number below, or take a closer photo of the data plate.</div>'
    : '<div class="note muted">Couldn\'t read a serial from these photos. Take a close, straight photo of the data plate, or type it in.</div>';
  const match = d.match ? `<div class="note ok"><b>Matched from previous visit</b> · ${esc(fmtDate(d.match.date))}${d.match.where ? ', ' + esc(d.match.where) : ''}${d.match.type ? '. Recorded as ' + esc(d.match.type) : ''}.</div>` : '';
  const chipRow = (list, field, label) => (list || []).length ? `<div class="stack-s"><div class="lbl">${label}</div><div class="chips">${list.map((c) => `<button class="chip sm" data-a="useCand" data-to="${field}" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>` : '';
  const cands = chipRow(d.serialCands, 'serial', 'Other numbers on the labels. Tap to use as the serial');
  const bcands = chipRow(d.barcodeCands, 'barcode', 'Numbers that look like the TSA barcode. Tap to use');
  const guess = d.typeGuess && d.type && !d.typeTouched ? `<div class="sub xs">Type guessed from the label text. Tap the right one if it's wrong.</div>` : '';
  const learn = ai && d.type && d.type !== ai.type ? `<div class="note learn">Got it. I'll remember this unit is a ${esc(d.type)}.</div>` : '';
  const indexed = d.photos.map((p, k) => [p, k]);
  const dmg = indexed.filter(([p]) => p.caption === DAMAGE), main = indexed.filter(([p]) => p.caption !== DAMAGE);
  const short = main.length < MIN_PHOTOS ? ` · add ${MIN_PHOTOS - main.length} more` : '';
  const thumb = (p, k) => `<figure class="ph"><img alt="${esc(p.caption)}" src="${photoURL(p)}">
        <button class="x" data-a="rmPhoto" data-k="${k}" aria-label="Remove photo">×</button>
        <select data-cap="${k}" aria-label="Photo label">${[...new Set([...CAPTIONS, DAMAGE, p.caption])].map((c) => `<option${c === p.caption ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></figure>`;
  return `<div class="pad">
    <div class="stack-s"><div class="lbl">This equipment is</div><div class="seg" role="group" aria-label="Incoming or outgoing">
      <button class="segb${d.dir === 'in' ? ' on' : ''}" data-a="draftDir" data-d="in" aria-pressed="${d.dir === 'in'}">Incoming</button>
      <button class="segb${d.dir === 'out' ? ' on' : ''}" data-a="draftDir" data-d="out" aria-pressed="${d.dir === 'out'}">Outgoing</button></div>
      <label class="check${d.damaged ? ' on' : ''}"><input type="checkbox" data-damaged ${d.damaged ? 'checked' : ''}> Damaged</label></div>
    ${d.damaged || dmg.length ? `<div class="stack-s dmg"><div class="lbl">Damage photos (${dmg.length})</div>
      ${dmg.length ? '' : '<div class="note warn">Take a photo of the damage. Add as many as you need.</div>'}
      <div class="photos">${dmg.map(([p, k]) => thumb(p, k)).join('')}
      <button class="ph add bad" data-a="takePhoto" data-dmg="1">${icon.cam}<span>Take damage photo</span></button></div>
      <button class="link left" data-a="pickPhoto" data-dmg="1">Choose damage photos from library</button></div>` : ''}
    <div class="stack-s"><div class="lbl">Photos (${main.length})${short}</div>
      <div class="photos">${main.map(([p, k]) => thumb(p, k)).join('')}
      <button class="ph add" data-a="takePhoto">${icon.cam}<span>Take photo</span></button></div>
      <button class="link left" data-a="pickPhoto">Choose from library</button></div>
    ${aiBox}${match}
    <div class="stack-s"><div class="between"><span class="lbl">Equipment type</span>${apiKey && d.photos.length && navigator.onLine && !S.aiBusy ? '<button class="link" data-a="runAI">Ask AI</button>' : ''}</div>
      <div class="chips">${TYPES.map((t) => `<button class="chip${t === d.type ? ' sel' : ''}" data-a="type" data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      ${guess}${d.type === 'Other' ? `<input class="in" data-f-other value="${esc(d.typeOther || '')}" placeholder="What is it?">` : ''}${learn}</div>
    <label class="field">Serial number<input class="in" data-field="serial" value="${esc(d.serial)}" autocapitalize="characters" autocomplete="off"></label>
    ${cands}
    <label class="field">TSA barcode<input class="in" data-field="barcode" value="${esc(d.barcode)}" autocapitalize="characters" autocomplete="off"></label>
    ${bcands}
    <div class="card stack-s"><div class="between"><span class="lbl">Voice note</span>
      <button class="mic${S.listening ? ' rec' : ''}" data-a="dictate" aria-label="${S.listening ? 'Stop dictation' : 'Dictate a note'}">${icon.mic}</button></div>
      <textarea class="in ta" data-field="note" placeholder="${S.speech ? 'Tap the mic and talk, or type here.' : 'Tap here, then use the mic on your keyboard to talk.'}">${esc(d.note)}</textarea>
      ${S.listening ? '<div class="sub xs">Listening… tap the mic again to stop.</div>' : ''}</div>
    ${allLanes.length > 1 ? `<label class="field">Lane<select class="in" data-field="laneId">${allLanes.map((l) => `<option value="${l.id}"${l.id === d.laneId ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>` : ''}
    <div class="sub">Date: <b>${fmtDate(d.createdAt)}</b></div>
    <button class="btn" data-a="saveItem">Save</button>
    ${d.isNew ? '' : '<button class="btn danger" data-a="deleteItem">Delete this item</button>'}</div>`;
}

async function vReport() {
  const r = route();
  const ap = await db.get('airports', r.id);
  const terms = await terminalsOf(ap.id);
  r.range = r.range || 'today';
  r.sel = r.sel || Object.fromEntries(terms.map((t) => [t.id, true]));
  await header('Report', ap.code);
  const st = S.report;
  return `<div class="pad">
    <label class="field">Include items from<select class="in" data-rep="range">
      ${[['today', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['all', 'All dates']].map(([v, t]) => `<option value="${v}"${r.range === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
    <div class="stack-s"><div class="lbl">Terminals</div>
      ${terms.map((t) => `<label class="check"><input type="checkbox" data-rep-t="${t.id}"${r.sel[t.id] ? ' checked' : ''}> Terminal ${esc(t.name)}</label>`).join('') || '<div class="empty">No terminals yet.</div>'}</div>
    <button class="btn" data-a="buildPdf" ${st && st.busy ? 'disabled' : ''}>${st && st.busy ? esc(st.msg) : 'Build PDF report'}</button>
    ${st && st.blob ? `<div class="card stack-s"><div class="b">${esc(st.name)}</div><div class="sub">${(st.blob.size / 1048576).toFixed(1)} MB${st.blob.size > 20 * 1048576 ? ' · large for email, try a shorter date range' : ''}</div>
      <button class="btn" data-a="sharePdf">Send with email app</button>
      <a class="btn ghost" href="${st.url}" download="${esc(st.name)}">Save PDF to phone</a>
      <div class="sub xs">"Send" opens your phone's share menu. Pick Outlook (or Mail) and the PDF is attached to a new email.</div></div>` : ''}
  </div>`;
}

async function vSettings() {
  await header('Settings', 'Equipment Docs');
  const name = await getSetting('author', '');
  const key = await getSetting('apiKey', '');
  let usage = '';
  try { const e = await navigator.storage.estimate(); usage = `${(e.usage / 1048576).toFixed(1)} MB used on this phone`; } catch (e) { /* ignore */ }
  return `<div class="pad">
    <label class="field">Your name (shown on reports)<input class="in" data-set="author" value="${esc(name)}"></label>
    <label class="field">Claude API key (optional)<input class="in" data-set="apiKey" type="password" value="${esc(key)}" placeholder="sk-ant-…" autocomplete="off"></label>
    <div class="sub xs">Not needed. Serials and barcodes are read on the phone for free. A key adds an "Ask AI" button for labels the phone can't read. It stays on this phone and is never put in backups.</div>
    <div class="card stack-s"><div class="b">Backup</div>
      <div class="sub">Your data lives only on this phone. Save a backup now and then, and before switching phones.</div>
      <button class="btn ghost" data-a="exportBackup">Save backup file</button>
      <button class="btn ghost" data-a="importBackup">Restore from backup</button>
      <div class="sub xs">${esc(usage)}</div></div>
    <button class="btn danger" data-a="wipe">Delete all data on this phone</button>
    <div class="sub xs center">Equipment Docs v1<br>© Justin Howell. All rights reserved.</div></div>`;
}

const VIEWS = { home: vHome, airport: vAirport, lane: vLane, item: vItem, report: vReport, settings: vSettings };
let renderSeq = 0;
async function render(scrollTop = false) {
  const seq = ++renderSeq;
  const html = await VIEWS[route().name]();
  if (seq !== renderSeq) return;
  const m = $('#m');
  const keep = m.scrollTop;
  m.innerHTML = html;
  m.scrollTop = scrollTop ? 0 : keep;
}

// ---------- AI ----------
async function hints() { return (await getSetting('corrections', [])).slice(-15); }
async function lookupMemory(serial, barcode) {
  for (const k of [serial && 'serial:' + norm(serial), barcode && 'barcode:' + norm(barcode)].filter(Boolean)) {
    const m = await db.get('memory', k);
    if (m) return m;
  }
  return null;
}
async function runDraftAI() {
  const d = S.draft;
  const apiKey = await getSetting('apiKey');
  if (!apiKey || !d.photos.length || !navigator.onLine) return;
  S.aiBusy = true; d.aiError = null; render();
  try {
    const res = await readEquipment(d.photos.map((p) => p.blob), { apiKey, hints: await hints() });
    if (S.draft !== d) return;
    d.ai = res;
    if (!d.serial && res.serial) d.serial = res.serial;
    if (!d.barcode && res.barcode) d.barcode = res.barcode;
    d.readFrom = d.photos.length;
    const mem = await lookupMemory(d.serial, d.barcode);
    if (mem) d.match = mem;
    if (!d.typeTouched) { d.type = (mem && mem.type) || res.type; if (res.type === 'Other') d.typeOther = res.type_other; }
  } catch (e) { d.aiError = friendlyError(e); }
  S.aiBusy = false;
  if (S.draft === d) render();
}

let queueRunning = false;
async function processQueue() {
  if (queueRunning || !navigator.onLine) return;
  const apiKey = await getSetting('apiKey'); if (!apiKey) return;
  queueRunning = true;
  try {
    const pending = (await db.all('items')).filter((i) => i.aiStatus === 'pending');
    for (const it of pending) {
      if (!navigator.onLine) break;
      const ph = await photosOf(it.id);
      if (!ph.length) { it.aiStatus = 'skipped'; await db.put('items', it); continue; }
      try {
        const res = await readEquipment(ph.map((p) => p.blob), { apiKey, hints: await hints() });
        const fresh = await db.get('items', it.id); if (!fresh) continue;
        fresh.ai = res; fresh.aiStatus = 'done';
        let filled = false;
        if (!fresh.serial && res.serial) { fresh.serial = res.serial; filled = true; }
        if (!fresh.barcode && res.barcode) { fresh.barcode = res.barcode; filled = true; }
        if (!fresh.type) { const mem = await lookupMemory(fresh.serial, fresh.barcode); fresh.type = (mem && mem.type) || res.type; filled = true; }
        if (filled || (fresh.type && fresh.type !== res.type)) fresh.needsReview = true;
        await db.put('items', fresh);
      } catch (e) {
        if (e && (e.status === 401 || e.status === 400)) { it.aiStatus = 'failed'; await db.put('items', it); toast(friendlyError(e)); }
        if (e && e.status === 401) break;
      }
      render();
    }
  } finally { queueRunning = false; render(); }
}
window.addEventListener('online', () => { toast('Signal is back.'); processQueue(); render(); });
window.addEventListener('offline', () => { toast('No signal. Everything still saves on the phone.'); render(); });

// ---------- voice ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
S.speech = !!SR;
let rec;
function toggleDictation() {
  if (!SR) { toast('Tap the note box and use the mic on your keyboard.'); const ta = document.querySelector('[data-field="note"]'); if (ta) ta.focus(); return; }
  if (S.listening) { rec && rec.stop(); return; }
  rec = new SR(); rec.lang = 'en-US'; rec.interimResults = false; rec.continuous = true;
  rec.onresult = (e) => {
    let txt = '';
    for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) txt += e.results[i][0].transcript;
    if (txt && S.draft) { S.draft.note = (S.draft.note ? S.draft.note.trimEnd() + ' ' : '') + txt.trim(); render(); }
  };
  rec.onerror = (e) => { S.listening = false; render(); toast(e.error === 'not-allowed' ? 'Microphone not allowed. Use your keyboard mic instead.' : e.error === 'network' ? 'Dictation needs signal here. Use your keyboard mic instead.' : 'Dictation stopped.'); };
  rec.onend = () => { S.listening = false; render(); };
  try { rec.start(); S.listening = true; render(); } catch (e) { toast('Dictation unavailable. Use your keyboard mic.'); }
}

// ---------- actions ----------
async function saveDraft() {
  const d = S.draft;
  if (!d.type) { toast('Pick the equipment type.'); return; }
  if (d.damaged && !d.photos.some((p) => p.caption === DAMAGE)) {
    const ok = await dialog({ title: 'No damage photo yet', body: 'This item is marked Damaged. Add a photo of the damage?', buttons: [{ label: 'Add damage photo', value: false, kind: 'ghost' }, { label: 'Save anyway', value: true }] });
    if (!ok) return;
  }
  const mainN = d.photos.filter((p) => p.caption !== DAMAGE).length;
  if (mainN < MIN_PHOTOS) {
    const ok = await dialog({ title: `Only ${mainN} photo${mainN === 1 ? '' : 's'}`, body: `Items usually have at least ${MIN_PHOTOS}. Save anyway?`, buttons: [{ label: 'Add more photos', value: false, kind: 'ghost' }, { label: 'Save anyway', value: true }] });
    if (!ok) return;
  }
  const lane = await db.get('lanes', d.laneId);
  const term = await db.get('terminals', lane.terminalId);
  const old = d.isNew ? null : await db.get('items', d.id);
  const apiKey = await getSetting('apiKey');
  const item = {
    id: d.id, laneId: d.laneId, dir: d.dir, type: d.type === 'Other' && d.typeOther ? d.typeOther : d.type,
    serial: d.serial.trim(), barcode: d.barcode.trim(), note: d.note.trim(), damaged: !!d.damaged, createdAt: d.createdAt, updatedAt: Date.now(),
    ai: d.ai || (old && old.ai) || null, needsReview: false,
    aiStatus: d.ai ? 'done' : (old && old.aiStatus === 'done' ? 'done' : (apiKey && d.photos.length && !d.serial.trim() ? 'pending' : 'skipped')),
  };
  await db.put('items', item);
  // photos: replace the set
  const existing = await photosOf(d.id);
  const keepIds = new Set(d.photos.map((p) => p.id));
  for (const p of existing) if (!keepIds.has(p.id)) await db.del('photos', p.id);
  for (let k = 0; k < d.photos.length; k++) { const p = d.photos[k]; await db.put('photos', { id: p.id, itemId: d.id, blob: p.blob, caption: p.caption, order: k }); }
  // learning
  const memo = { type: item.type, date: Date.now(), where: `Terminal ${term.name}, ${lane.name}` };
  if (item.serial) await db.put('memory', { key: 'serial:' + norm(item.serial), ...memo });
  if (item.barcode) await db.put('memory', { key: 'barcode:' + norm(item.barcode), ...memo });
  // Learn where this maker puts the serial (from the number you tapped or typed), so next time it fills in by itself.
  if (item.serial && d.ocrText && d.serialFrom !== 'label') {
    const rule = learnRule(d.ocrText, item.serial);
    if (rule) {
      const rules = (await getSetting('serialRules', [])).filter((r) => !(r.anchor === rule.anchor && r.segs === rule.segs && r.shape === rule.shape));
      rules.unshift(rule); await setSetting('serialRules', rules.slice(0, 30));
    }
  }
  if (d.ai && d.ai.type && d.type !== d.ai.type) {
    const list = await getSetting('corrections', []);
    list.push(`A unit${item.serial ? ' with serial ' + item.serial : ''} that looked like a ${d.ai.type} was actually a ${item.type}.`);
    await setSetting('corrections', list.slice(-50));
  }
  S.draft = null;
  toast(item.aiStatus === 'pending' ? 'Saved. The AI will read it when signal returns.' : 'Saved on this phone.');
  back();
  processQueue();
}

async function addPhotos(files, damage = false) {
  const d = S.draft; if (!d) return;
  const fresh = [];
  for (const f of files) {
    const blob = await compress(f);
    if (damage) { d.photos.push({ id: uid(), blob, caption: DAMAGE }); continue; } // no label to read on a damage photo
    const p = { id: uid(), blob, caption: CAPTIONS[d.photos.filter((x) => x.caption !== DAMAGE).length] || 'Detail' };
    d.photos.push(p);
    // The full-size original is kept only until its text is read: small print needs the pixels.
    fresh.push({ d, p, src: f });
    if (!d.barcode) { const code = await detectBarcode(f); if (code) { d.barcodeRaw = code; d.barcode = formatBarcode(code, d.ocrText || ''); toast('Barcode scanned from photo.'); } }
  }
  render();
  // Read the label text on the phone (free, offline), one photo at a time.
  ocrQueue.push(...fresh);
  pumpOcr();
}
const ocrQueue = [];
let ocrRunning = false;
async function pumpOcr() {
  if (ocrRunning) return;
  ocrRunning = true;
  while (ocrQueue.length) {
    const { d, p, src } = ocrQueue.shift();
    if (S.draft !== d || !d.photos.includes(p)) continue;
    d.ocrBusy = true; render();
    try {
      const text = await readText(src || p.blob, { needBarcode: !d.barcode });
      d.ocrText = (d.ocrText || '') + '\n' + text;
      if (d.barcodeRaw) { const f = formatBarcode(d.barcodeRaw, d.ocrText); if (norm(f) === norm(d.barcode) || d.barcode === d.barcodeRaw) d.barcode = f; }
      const found = findCodes(d.ocrText, { serial: d.serial, barcode: d.barcode, rules: await getSetting('serialRules', []) });
      // A clear "S/N" read beats an earlier guess, as long as you haven't typed over it.
      const untouched = !d.serial || (d.serialFrom === 'guess' && d.serial === d.serialAuto);
      if (found.serial && untouched && found.serial !== d.serial) { if (d.serial) found.serialCands.push(d.serial); d.serial = found.serial; d.serialFrom = found.fromRule ? 'rule' : 'label'; d.serialAuto = d.serial; }
      else if (!d.serial && found.guess) { d.serial = found.guess; d.serialFrom = 'guess'; d.serialAuto = d.serial; }
      if (!d.barcode && found.barcode) d.barcode = found.barcode;
      d.serialCands = found.serialCands.filter((c) => norm(c) !== norm(d.serial));
      d.barcodeCands = found.barcodeCands.filter((c) => c !== d.barcode);
      if (d.barcodeRaw) { const full = formatBarcode(d.barcodeRaw, d.ocrText); if (full !== d.barcode && !d.barcodeCands.includes(full)) d.barcodeCands.unshift(full); }
      if (!d.typeTouched) {
        const mem = await lookupMemory(d.serial, d.barcode);
        if (mem) { d.match = mem; d.type = TYPES.includes(mem.type) ? mem.type : 'Other'; if (d.type === 'Other') d.typeOther = mem.type; }
        else if (!d.type) { const g = guessType(d.ocrText); if (g) { d.type = g; d.typeGuess = true; } }
      }
    } catch (e) { d.ocrError = 'Could not read text on this phone yet' + (navigator.onLine ? '.' : ' (it needs signal once to download the reader).'); }
    d.ocrBusy = ocrQueue.some((q) => q.d === d);
    if (S.draft === d) render();
  }
  ocrRunning = false;
  // Optional: if a Claude key is set and the serial is still blank, let the AI try.
  const d = S.draft;
  if (d && !d.serial && !d.ai && !S.aiBusy && d.photos.length && navigator.onLine && (await getSetting('apiKey'))) runDraftAI();
}

async function openItem(itemId, laneId, dir) {
  if (itemId) {
    const it = await db.get('items', itemId);
    const ph = await photosOf(itemId);
    const known = TYPES.includes(it.type);
    S.draft = { ...it, isNew: false, type: known ? it.type : 'Other', typeOther: known ? '' : it.type, typeTouched: true,
      photos: ph.map((p) => ({ id: p.id, blob: p.blob, caption: p.caption })), match: null, aiError: null };
  } else {
    S.draft = { id: uid(), isNew: true, laneId, dir, type: '', typeOther: '', serial: '', barcode: '', note: '', damaged: false, createdAt: Date.now(), photos: [], ai: null, typeTouched: false };
  }
  go('item');
}

const fileIn = $('#file');
let fileMode = 'camera';
let pickDamage = false;
fileIn.addEventListener('change', async () => {
  const files = [...fileIn.files]; fileIn.value = '';
  if (fileMode === 'restore') {
    if (!files[0]) return;
    try { await importBackup(files[0]); toast('Backup restored.'); render(); } catch (e) { toast(e.message || 'Could not read that file.'); }
    return;
  }
  if (files.length) addPhotos(files, pickDamage);
});
function pickFile(mode) {
  fileMode = mode;
  if (mode === 'camera') { fileIn.accept = 'image/*'; fileIn.setAttribute('capture', 'environment'); fileIn.multiple = false; }
  else if (mode === 'library') { fileIn.accept = 'image/*'; fileIn.removeAttribute('capture'); fileIn.multiple = true; }
  else { fileIn.accept = 'application/json,.json'; fileIn.removeAttribute('capture'); fileIn.multiple = false; }
  fileIn.click();
}

async function share(blob, name, title) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return true; } catch (e) { if (e.name === 'AbortError') return true; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  toast('Sharing is not available here, so the file was downloaded instead.');
  return false;
}

async function collectReport(r) {
  const ap = await db.get('airports', r.id);
  const now = new Date();
  const start = r.range === 'all' ? 0 : r.range === 'today' ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() : Date.now() - (+r.range) * 86400000;
  const terminals = [];
  const cps = new Set();
  for (const t of await terminalsOf(ap.id)) {
    if (!r.sel[t.id]) continue;
    const lanes = [];
    for (const l of await lanesOf(t.id)) {
      const its = (await itemsOf(l.id)).filter((i) => i.createdAt >= start);
      if (!its.length) continue;
      if (l.checkpoint) cps.add(`Terminal ${t.name} ${l.checkpoint}`);
      lanes.push({ name: l.name, checkpoint: l.checkpoint, items: await Promise.all(its.map(async (i) => ({ ...i, photos: await photosOf(i.id) }))) });
    }
    if (lanes.length) terminals.push({ name: t.name, lanes });
  }
  return { airport: ap, author: await getSetting('author', ''), date: Date.now(), checkpoints: [...cps].join(', '), terminals };
}

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const a = b.dataset.a, r = route();
  switch (a) {
    case 'back': back(); break;
    case 'settings': go('settings'); break;
    case 'pill': {
      const p = await pendingAI();
      toast(navigator.onLine ? (p ? `The AI is reading ${p} saved item${p === 1 ? '' : 's'}.` : 'Online. Everything is up to date.') : `Offline. Everything saves on the phone.${p ? ` ${p} item${p === 1 ? '' : 's'} will be read by the AI when signal returns.` : ''}`, 3500);
      processQueue(); break;
    }
    case 'airport': S.editLanes = false; go('airport', { id: b.dataset.id }); break;
    case 'term': r.terminalId = b.dataset.id; render(); break;
    case 'addTerm': {
      const name = await dialog({ title: 'Add terminal', input: { placeholder: 'Name, for example D' }, buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'Add', value: 'input' }] });
      if (!name) break;
      const terms = await terminalsOf(r.id);
      const t = await db.put('terminals', { id: uid(), airportId: r.id, name, order: terms.length });
      r.terminalId = t.id; render(); break;
    }
    case 'addLane': {
      const lanes = await lanesOf(r.terminalId);
      const nums = lanes.map((l) => parseInt(String(l.name).replace(/\D/g, ''), 10)).filter((n) => !isNaN(n));
      const next = 'Lane ' + ((nums.length ? Math.max(...nums) : 0) + 1);
      const name = await dialog({ title: 'Add lane', input: { value: next }, buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'Add lane', value: 'input' }] });
      if (!name) break;
      const last = lanes.filter((l) => !l.retired).pop();
      await db.put('lanes', { id: uid(), terminalId: r.terminalId, name, checkpoint: last ? last.checkpoint || '' : '', order: lanes.length ? Math.max(...lanes.map((l) => l.order)) + 1 : 0, retired: false });
      render(); break;
    }
    case 'toggleEdit': S.editLanes = !S.editLanes; render(); break;
    case 'laneUp': case 'laneDown': {
      const lanes = (await lanesOf(r.terminalId)).filter((l) => !l.retired);
      const i = lanes.findIndex((l) => l.id === b.dataset.id), j = a === 'laneUp' ? i - 1 : i + 1;
      if (j < 0 || j >= lanes.length) break;
      const o = lanes[i].order; lanes[i].order = lanes[j].order; lanes[j].order = o;
      if (lanes[i].order === lanes[j].order) lanes[j].order += a === 'laneUp' ? 1 : -1;
      await db.put('lanes', lanes[i]); await db.put('lanes', lanes[j]); render(); break;
    }
    case 'laneRemove': {
      const lane = await db.get('lanes', b.dataset.id);
      const n = (await itemsOf(lane.id)).length;
      if (n) {
        const ok = await dialog({ title: `Retire ${lane.name}?`, body: `It has ${n} item${n === 1 ? '' : 's'}. Retiring hides the lane from new work but keeps its photos and history. You can restore it later.`, buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Retire lane', value: true }] });
        if (ok) { lane.retired = true; await db.put('lanes', lane); }
      } else {
        const ok = await dialog({ title: `Delete ${lane.name}?`, body: 'This lane has no equipment.', buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Delete', value: true, kind: 'danger' }] });
        if (ok) await db.del('lanes', lane.id);
      }
      render(); break;
    }
    case 'laneDelete': {
      const lane = await db.get('lanes', b.dataset.id);
      const n = (await itemsOf(lane.id)).length;
      const ok = await dialog({ title: `Delete ${lane.name} for good?`, body: `Its ${plural(n, 'item')} and their photos will be removed from this phone. This can't be undone.`, buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Delete', value: true, kind: 'danger' }] });
      if (ok) await delLane(lane.id);
      render(); break;
    }
    case 'termDelete': {
      const term = await db.get('terminals', b.dataset.id);
      const lanes = await lanesOf(term.id), n = await countUnder(lanes);
      const ok = await dialog({ title: `Delete Terminal ${term.name}?`, body: `This removes ${plural(lanes.length, 'lane')} and ${plural(n, 'item')} with their photos from this phone. This can't be undone.`, buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Delete terminal', value: true, kind: 'danger' }] });
      if (!ok) break;
      await delTerminal(term.id); r.terminalId = null; S.editLanes = false; render(); break;
    }
    case 'airportDelete': {
      const ap = await db.get('airports', r.id);
      const terms = await terminalsOf(ap.id);
      let lanes = []; for (const t of terms) lanes = lanes.concat(await lanesOf(t.id));
      const n = await countUnder(lanes);
      const ok = await dialog({ title: `Delete ${ap.code}?`, body: `This removes ${ap.name}: ${plural(terms.length, 'terminal')}, ${plural(lanes.length, 'lane')} and ${plural(n, 'item')} with their photos from this phone. This can't be undone. Make a backup in Settings first if you might need it.`, buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Delete airport', value: true, kind: 'danger' }] });
      if (!ok) break;
      for (const t of terms) await delTerminal(t.id);
      await db.del('airports', ap.id); back(); break;
    }
    case 'laneRestore': { const lane = await db.get('lanes', b.dataset.id); lane.retired = false; await db.put('lanes', lane); render(); break; }
    case 'lane': go('lane', { id: b.dataset.id }); break;
    case 'dir': r.dir = b.dataset.d; render(); break;
    case 'newItem': openItem(null, r.id, r.dir || 'in'); break;
    case 'editItem': openItem(b.dataset.id); break;
    case 'draftDir': S.draft.dir = b.dataset.d; render(); break;
    case 'takePhoto': pickDamage = !!b.dataset.dmg; pickFile('camera'); break;
    case 'pickPhoto': pickDamage = !!b.dataset.dmg; pickFile('library'); break;
    case 'rmPhoto': S.draft.photos.splice(+b.dataset.k, 1); render(); break;
    case 'runAI': S.draft.ai = null; S.draft.typeTouched = false; runDraftAI(); break;
    case 'type': S.draft.type = b.dataset.t; S.draft.typeTouched = true; S.draft.typeGuess = false; render(); break;
    case 'useCand': {
      const f = b.dataset.to, v = b.dataset.v, d = S.draft;
      const prev = d[f];
      d[f] = v; if (f === 'serial') d.serialFrom = 'picked';
      const key = f === 'serial' ? 'serialCands' : 'barcodeCands';
      d[key] = d[key].filter((c) => c !== v);
      if (prev && prev !== v && !d[key].includes(prev)) d[key].push(prev); // keep the old value one tap away
      render(); break;
    }
    case 'dictate': toggleDictation(); break;
    case 'saveItem': saveDraft(); break;
    case 'deleteItem': {
      const ok = await dialog({ title: 'Delete this item?', body: 'Its photos and notes will be removed from this phone.', buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: 'Delete', value: true, kind: 'danger' }] });
      if (!ok) break;
      for (const p of await photosOf(S.draft.id)) await db.del('photos', p.id);
      await db.del('items', S.draft.id); S.draft = null; back(); break;
    }
    case 'report': S.report = null; go('report', { id: r.id }); break;
    case 'buildPdf': {
      S.report = { busy: true, msg: 'Gathering items…' }; render();
      try {
        const data = await collectReport(r);
        // Unique ID printed on the report and in its QR code, kept here so a copy can be checked later.
        const rnd = Array.from(crypto.getRandomValues(new Uint8Array(4)), (x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
        const dt = new Date(data.date), p2 = (n) => String(n).padStart(2, '0');
        data.reportId = `EQD-${data.airport.code}-${dt.getFullYear()}${p2(dt.getMonth() + 1)}${p2(dt.getDate())}-${rnd}`;
        const log = await getSetting('reportLog', []);
        log.push({ id: data.reportId, date: data.date, airport: data.airport.code, items: data.terminals.reduce((n, t) => n + t.lanes.reduce((m, l) => m + l.items.length, 0), 0) });
        await setSetting('reportLog', log.slice(-500));
        const blob = await buildReport(data, (msg) => { S.report.msg = msg; render(); });
        const d = new Date(), pad = (n) => String(n).padStart(2, '0');
        const name = `${data.airport.code}_Equipment_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.pdf`;
        S.report = { blob, name, url: URL.createObjectURL(blob) };
      } catch (err) { S.report = null; toast('Could not build the report: ' + (err.message || err)); }
      render(); break;
    }
    case 'sharePdf': if (S.report && S.report.blob) share(S.report.blob, S.report.name, 'Checkpoint Equipment Report'); break;
    case 'exportBackup': {
      toast('Preparing backup…');
      const blob = await exportBackup();
      const d = new Date().toISOString().slice(0, 10);
      share(blob, `equipment-docs-backup-${d}.json`, 'Equipment Docs backup'); break;
    }
    case 'importBackup': pickFile('restore'); break;
    case 'wipe': {
      const v = await dialog({ title: 'Delete all data?', body: 'Every airport, photo and note on this phone will be erased. Type DELETE to confirm.', input: { placeholder: 'DELETE' }, buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'Erase everything', value: 'input', kind: 'danger' }] });
      if (v === 'DELETE') { await db.clearAll(); S.stack = [{ name: 'home' }]; toast('All data erased.'); render(true); }
      break;
    }
    default: break;
  }
});

document.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-f="addAirport"]'); if (!f) return;
  e.preventDefault();
  const code = f.code.value.trim().toUpperCase(), name = f.name.value.trim();
  if (!code || !name) return;
  await db.put('airports', { id: uid(), code, name });
  // Remember a name you typed yourself so the same code fills it next time.
  if (name !== AIRPORTS[code]) { const mine = await getSetting('airportNames', {}); mine[code] = name; await setSetting('airportNames', mine); airportNamesCache = mine; }
  render();
});

// Typing an airport code fills in the name (US list built in, works offline). You can still change it.
let airportNamesCache = null;
document.addEventListener('input', async (e) => {
  const t = e.target, f = t.closest('[data-f="addAirport"]');
  if (!f) return;
  const nameEl = f.elements.namedItem('name');
  if (t === nameEl) { nameEl.dataset.auto = ''; return; }
  if (t !== f.elements.namedItem('code')) return;
  if (nameEl.value && !nameEl.dataset.auto) return; // you typed a name yourself
  if (!airportNamesCache) airportNamesCache = await getSetting('airportNames', {});
  const code = t.value.trim().toUpperCase();
  const found = code.length >= 3 ? (airportNamesCache[code] || AIRPORTS[code] || '') : '';
  nameEl.value = found; nameEl.dataset.auto = found ? '1' : '';
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (S.draft && t.dataset.field && t.dataset.field !== 'laneId') S.draft[t.dataset.field] = t.value;
  if (S.draft && t.hasAttribute('data-f-other')) S.draft.typeOther = t.value;
});
document.addEventListener('change', async (e) => {
  const t = e.target, r = route();
  if (S.draft && t.dataset.field === 'laneId') { S.draft.laneId = t.value; render(); }
  if (S.draft && t.hasAttribute('data-damaged')) { S.draft.damaged = t.checked; render(); }
  if (S.draft && t.dataset.cap !== undefined) S.draft.photos[+t.dataset.cap].caption = t.value;
  if (S.draft && (t.dataset.field === 'serial' || t.dataset.field === 'barcode')) {
    const mem = await lookupMemory(S.draft.serial, S.draft.barcode);
    if (mem && (!S.draft.match || S.draft.match.date !== mem.date)) {
      S.draft.match = mem;
      if (!S.draft.typeTouched && mem.type) S.draft.type = TYPES.includes(mem.type) ? mem.type : 'Other';
      render();
    }
  }
  if (t.dataset.laneName) { const l = await db.get('lanes', t.dataset.laneName); l.name = t.value.trim() || l.name; await db.put('lanes', l); }
  if (t.dataset.laneCp) { const l = await db.get('lanes', t.dataset.laneCp); l.checkpoint = t.value.trim(); await db.put('lanes', l); }
  if (t.dataset.set) { await setSetting(t.dataset.set, t.value.trim()); toast('Saved.'); if (t.dataset.set === 'apiKey') processQueue(); }
  if (t.dataset.rep === 'range') { r.range = t.value; S.report = null; render(); }
  if (t.dataset.repT) { r.sel[t.dataset.repT] = t.checked; S.report = null; render(); }
});

// ---------- start ----------
history.replaceState({ d: 1 }, '');
askPersistent();
render(true);
processQueue();
if (navigator.onLine) setTimeout(warmUp, 1500);
window.addEventListener('online', () => setTimeout(warmUp, 1500));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
