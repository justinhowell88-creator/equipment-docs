// Builds the Checkpoint Equipment Report PDF on the phone (Leidos colors).
// Uses the vendored jsPDF (window.jspdf).

const UV = [144, 21, 136];      // Leidos Ultraviolet #901588
const DP = [37, 24, 70];        // Leidos Dark Purple #251846
const GR = [190, 191, 189];     // Gray #BEBFBD
const INK = [30, 30, 36];
const MUTE = [90, 90, 102];
const LIGHT = [243, 241, 246];
const LILAC = [217, 207, 232];
const RED = [180, 35, 24];

const PAGE_W = 612, PAGE_H = 792, M = 43;     // letter, 0.6in margins
const TOP = 70, BOTTOM = PAGE_H - 58;
const CW = PAGE_W - 2 * M;

// Draws a QR code (vendored qrcode-generator, MIT) as filled squares.
function drawQR(doc, data, x, y, size) {
  const qr = window.qrcode(0, 'M'); qr.addData(data); qr.make();
  const n = qr.getModuleCount(), cell = size / n;
  doc.setFillColor(255, 255, 255); doc.rect(x - 3, y - 3, size + 6, size + 6, 'F');
  doc.setFillColor(0, 0, 0);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) doc.rect(x + c * cell, y + r * cell, cell + 0.05, cell + 0.05, 'F');
}

const fmtDate = (ts) => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

async function photoForPdf(blob, maxSide = 700) {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return { url: c.toDataURL('image/jpeg', 0.72), w: c.width, h: c.height };
}

/**
 * @param {object} r report data:
 *  { airport:{code,name}, author, date, checkpoints:string,
 *    terminals:[{name, lanes:[{name, checkpoint, items:[{dir,type,serial,barcode,createdAt,note,photos:[{blob,caption}]}]}]}] }
 * @param {(msg:string)=>void} progress
 * @returns {Promise<Blob>}
 */
export async function buildReport(r, progress = () => {}) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter', compress: true });
  doc.setProperties({ title: `Checkpoint Equipment Report - ${r.airport.code} - ${fmtDate(r.date)}`, creator: 'Equipment Docs' });
  let y = TOP;
  let page = 1;

  const chrome = () => {
    doc.setFillColor(...DP); doc.rect(0, 0, PAGE_W, 45, 'F');
    doc.setFillColor(...UV); doc.rect(0, 45, PAGE_W, 4, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(17);
    doc.text('leidos', M, 30);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    doc.text(`Checkpoint Equipment Report  |  ${r.airport.code}`, PAGE_W - M, 29, { align: 'right' });
    doc.setDrawColor(...GR); doc.setLineWidth(0.5); doc.line(M, PAGE_H - 43, PAGE_W - M, PAGE_H - 43);
    doc.setTextColor(...MUTE); doc.setFontSize(7.5);
    doc.text(`Leidos internal use  |  © Justin Howell. All rights reserved.${r.reportId ? '  |  ' + r.reportId : ''}`, M, PAGE_H - 30);
    doc.text(`Page ${page}`, PAGE_W - M, PAGE_H - 30, { align: 'right' });
  };
  const newPage = () => { doc.addPage(); page += 1; chrome(); y = TOP; };
  const need = (h) => { if (y + h > BOTTOM) newPage(); };
  const text = (t, x, yy, { size = 9, bold = false, color = INK, align } = {}) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.setTextColor(...color);
    doc.text(String(t), x, yy, align ? { align } : undefined);
  };

  chrome();

  // ---- Title block ----
  const allItems = r.terminals.flatMap((t) => t.lanes.flatMap((l) => l.items));
  text('CHECKPOINT EQUIPMENT REPORT', M, y + 8, { size: 9, bold: true, color: UV });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(...DP);
  const titleLines = doc.splitTextToSize(`${r.airport.name} (${r.airport.code})`, CW);
  doc.text(titleLines, M, y + 32);
  y += 32 + (titleLines.length - 1) * 24 + 14;

  const inN = allItems.filter((i) => i.dir === 'in').length;
  const dmgN = allItems.filter((i) => i.damaged).length;
  const meta = [
    ['Date', fmtDate(r.date), 'Documented by', r.author || ''],
    ['Checkpoints', r.checkpoints || '-', 'Items', `${allItems.length}  (${inN} in, ${allItems.length - inN} out${dmgN ? `, ${dmgN} damaged` : ''})`],
  ];
  doc.setFillColor(...LIGHT); doc.rect(M, y, CW, 44, 'F');
  meta.forEach((row, i) => {
    const yy = y + 17 + i * 18;
    text(row[0], M + 8, yy, { bold: true, color: MUTE });
    text(doc.splitTextToSize(row[1], 180)[0], M + 80, yy);
    text(row[2], M + 290, yy, { bold: true, color: MUTE });
    text(row[3], M + 375, yy);
  });
  y += 60;

  // ---- Summary table ----
  const types = [...new Set(allItems.map((i) => i.type))].sort();
  const cols = ['Terminal', 'Lanes', ...types, 'In', 'Out'];
  const colW = CW / cols.length;
  text('Summary by terminal', M, y + 10, { size: 11, bold: true, color: DP });
  y += 18;
  doc.setFillColor(...DP); doc.rect(M, y, CW, 20, 'F');
  cols.forEach((c, i) => text(c, M + colW * i + (i ? colW / 2 : 6), y + 13.5, { bold: true, color: [255, 255, 255], align: i ? 'center' : undefined }));
  y += 20;
  r.terminals.forEach((t) => {
    const its = t.lanes.flatMap((l) => l.items);
    const vals = [t.name, String(t.lanes.length), ...types.map((ty) => String(its.filter((i) => i.type === ty).length)),
      String(its.filter((i) => i.dir === 'in').length), String(its.filter((i) => i.dir === 'out').length)];
    vals.forEach((v, i) => text(v, M + colW * i + (i ? colW / 2 : 6), y + 13.5, { align: i ? 'center' : undefined }));
    doc.setDrawColor(...GR); doc.line(M, y + 20, M + CW, y + 20);
    y += 20;
  });
  y += 16;

  // ---- Terminals, lanes, items ----
  const PH_W = 122, PH_H = 92, PH_GAP = 6;
  let done = 0;
  for (const t of r.terminals) {
    let termHeaderPending = true;
    for (const lane of t.lanes) {
      const groups = [['in', 'Incoming equipment', DP], ['out', 'Outgoing equipment', UV]]
        .map(([d, label, color]) => ({ d, label, color, items: lane.items.filter((i) => i.dir === d) }))
        .filter((g) => g.items.length);
      let laneHeaderPending = true;
      for (const g of groups) {
        let groupHeaderPending = true;
        for (const it of g.items) {
          progress(`Adding item ${++done} of ${allItems.length}…`);
          const imgs = [];
          // Damage photos go last in the grid, with a red caption.
          const ordered = [...it.photos.filter((p) => p.caption !== 'Damage'), ...it.photos.filter((p) => p.caption === 'Damage')];
          for (const p of ordered) imgs.push({ ...(await photoForPdf(p.blob)), caption: p.caption });
          const rows = Math.max(1, Math.ceil(imgs.length / 4));
          doc.setFontSize(9);
          const noteLines = it.note ? doc.splitTextToSize('Voice note: ' + it.note, CW) : [];
          const itemH = 26 + (it.damaged ? 15 : 0) + rows * (PH_H + PH_GAP + 10) + noteLines.length * 12 + 12;
          const headH = (termHeaderPending ? 44 : 0) + (laneHeaderPending ? 26 : 0) + (groupHeaderPending ? 18 : 0);
          need(headH + itemH);

          if (termHeaderPending) {
            doc.setFillColor(...DP); doc.rect(M, y, CW, 30, 'F');
            doc.setFillColor(...UV); doc.rect(M, y + 30, CW, 3, 'F');
            text(`Terminal ${t.name}`, M + 8, y + 20, { size: 15, bold: true, color: [255, 255, 255] });
            y += 44; termHeaderPending = false;
          }
          if (laneHeaderPending) {
            text(lane.name, M, y + 12, { size: 12, bold: true, color: UV });
            if (lane.checkpoint) text(lane.checkpoint, PAGE_W - M, y + 12, { color: MUTE, align: 'right' });
            y += 26; laneHeaderPending = false;
          }
          if (groupHeaderPending) {
            text(g.label, M, y + 8, { size: 10, bold: true, color: g.color });
            y += 18; groupHeaderPending = false;
          }

          // item bar
          doc.setFillColor(...g.color); doc.rect(M, y, CW, 20, 'F');
          text(it.type, M + 7, y + 14, { size: 12, bold: true, color: [255, 255, 255] });
          text(g.d === 'in' ? 'IN' : 'OUT', M + 7 + doc.getTextWidth(it.type) + 5, y + 14, { size: 7.5, bold: true, color: LILAC });
          text('S/N', M + 90, y + 13.5, { color: LILAC }); text(it.serial || '-', M + 108, y + 13.5, { color: [255, 255, 255] });
          text('Barcode', M + 235, y + 13.5, { color: LILAC }); text(it.barcode || '-', M + 272, y + 13.5, { color: [255, 255, 255] });
          text(`${fmtDate(it.createdAt)}  |  ${imgs.length} photos`, PAGE_W - M - 7, y + 13.5, { color: LILAC, align: 'right' });
          y += 20;
          if (it.damaged) {
            const nd = it.photos.filter((p) => p.caption === 'Damage').length;
            doc.setFillColor(...RED); doc.rect(M, y, CW, 15, 'F');
            text(`DAMAGED${nd ? `  |  ${nd} damage photo${nd === 1 ? '' : 's'}` : ''}`, M + 7, y + 10.5, { size: 8.5, bold: true, color: [255, 255, 255] });
            y += 15;
          }
          y += 6;

          // photo grid, 4 across
          imgs.forEach((im, k) => {
            const col = k % 4, row = Math.floor(k / 4);
            const x0 = M + col * (PH_W + PH_GAP), y0 = y + row * (PH_H + PH_GAP + 10);
            doc.setFillColor(235, 233, 240); doc.rect(x0, y0, PH_W, PH_H, 'F');
            const s = Math.min(PH_W / im.w, PH_H / im.h);
            const w = im.w * s, h = im.h * s;
            doc.addImage(im.url, 'JPEG', x0 + (PH_W - w) / 2, y0 + (PH_H - h) / 2, w, h, undefined, 'FAST');
            const isDmg = im.caption === 'Damage';
            if (isDmg) { doc.setDrawColor(...RED); doc.setLineWidth(1.5); doc.rect(x0, y0, PH_W, PH_H); }
            text(im.caption || `Photo ${k + 1}`, x0, y0 + PH_H + 8, { size: 7, bold: isDmg, color: isDmg ? RED : MUTE });
          });
          y += rows * (PH_H + PH_GAP + 10);
          if (noteLines.length) {
            doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...INK);
            doc.text(noteLines, M, y + 8);
            y += noteLines.length * 12;
          }
          y += 12;
        }
      }
    }
  }
  if (!allItems.length) text('No equipment documented yet.', M, y + 10, { color: MUTE });

  // ---- Equipment list: one spreadsheet-style row per item, by terminal then lane ----
  if (allItems.length) {
    newPage();
    text('Equipment list', M, y + 10, { size: 14, bold: true, color: DP });
    text(`${allItems.length} items, by terminal and lane`, PAGE_W - M, y + 10, { color: MUTE, align: 'right' });
    y += 22;
    const cols = [['Terminal', 50], ['Lane', 62], ['In/Out', 40], ['Type', 56], ['Serial number', 128], ['TSA barcode', 132], ['Damaged', CW - 468]];
    const ROW = 16;
    const head = () => {
      doc.setFillColor(...DP); doc.rect(M, y, CW, 18, 'F');
      let x = M; cols.forEach(([c, w]) => { text(c, x + 5, y + 12.5, { size: 8.5, bold: true, color: [255, 255, 255] }); x += w; });
      y += 18;
    };
    head();
    let n = 0;
    for (const t of r.terminals) for (const lane of t.lanes) for (const d of ['in', 'out']) for (const it of lane.items.filter((i) => i.dir === d)) {
      if (y + ROW > BOTTOM) { newPage(); head(); }
      if (n++ % 2) { doc.setFillColor(...LIGHT); doc.rect(M, y, CW, ROW, 'F'); }
      const vals = [t.name, lane.name, d === 'in' ? 'In' : 'Out', it.type || '-', it.serial || '-', it.barcode || '-', it.damaged ? 'Yes' : ''];
      let x = M;
      vals.forEach((v, i) => {
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
        let s = String(v); while (s.length > 1 && doc.getTextWidth(s) > cols[i][1] - 8) s = s.slice(0, -1);
        text(s, x + 5, y + 11, { size: 8.5, bold: i === 6, color: i === 6 ? RED : INK }); x += cols[i][1];
      });
      doc.setDrawColor(...GR); doc.setLineWidth(0.4); doc.line(M, y + ROW, M + CW, y + ROW);
      y += ROW;
    }
  }
  // ---- Report ID and QR code (where this report came from) ----
  if (r.reportId && window.qrcode) {
    const QR = 64;
    if (y + QR + 30 > BOTTOM) newPage();
    y += 20;
    const iso = new Date(r.date).toISOString();
    drawQR(doc, `Checkpoint Equipment Report\nReport ID: ${r.reportId}\nAirport: ${r.airport.code}\nGenerated: ${iso}\n© Justin Howell - generated by Equipment Docs`, M, y, QR);
    text('Report ID', M + QR + 12, y + 12, { size: 8, bold: true, color: MUTE });
    text(r.reportId, M + QR + 12, y + 25, { size: 10, bold: true, color: DP });
    text(`Generated ${fmtDate(r.date)} ${new Date(r.date).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} by Equipment Docs`, M + QR + 12, y + 39, { size: 8, color: MUTE });
    text('© Justin Howell. All rights reserved.', M + QR + 12, y + 52, { size: 8, color: MUTE });
    y += QR + 6;
  }
  return doc.output('blob');
}
