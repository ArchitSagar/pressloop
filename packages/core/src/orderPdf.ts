import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface Party { name: string; address: string; gstin: string; contact: string; phoneEmail: string }
export interface OrderPdfLine { code: string; desc: string; hsn: string; due: string; qty: number; rate: number }
export interface OrderPdf {
  title: string;
  poNumber: string;
  /** already written the way it should print, for example "12-Dec 2026" */
  date: string;
  company: { name: string; address: string; gstin: string; email: string; phone: string; signatory: string; designation: string };
  leftTitle: string;
  left: Party;
  rightTitle: string;
  right: Party;
  /** highlighted line above the table, empty for none */
  notice: string;
  lines: OrderPdfLine[];
  gstPct: number;
  remarks: string;
  terms: string[];
  supplierLabel: string;
}

/** Amounts of one line and of the whole order, rounded to paise once per line so the columns add up to the totals. */
export function orderTotals(lines: Pick<OrderPdfLine, 'qty' | 'rate'>[], gstPct: number) {
  const paise = (n: number) => Math.round(n + 1e-6);
  const rows = lines.map((l) => {
    const amount = paise(l.qty * l.rate * 100);
    const gst = paise((amount * gstPct) / 100);
    return { amount: amount / 100, gst: gst / 100, total: (amount + gst) / 100 };
  });
  const sum = (k: 'amount' | 'gst' | 'total') => rows.reduce((s, r) => s + paise(r[k] * 100), 0) / 100;
  return { rows, subtotal: sum('amount'), gst: sum('gst'), total: sum('total') };
}

const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The built-in PDF fonts only hold Western letters. Known signs are spelled out and anything else becomes "?". */
export function pdfSafe(s: string): string {
  return s.replace(/₹/g, 'Rs.').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/×/g, 'x').replace(/[\t\r\n\u00a0]/g, ' ')
    .replace(/[^\x20-\x7e\u00a1-\u00ff]/g, '?');
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const word of pdfSafe(para).split(/ +/)) {
      let w = word;
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
      if (line) out.push(line);
      while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
        let n = w.length - 1;
        while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

const W = 842, H = 595, L = 48, R = W - 48, TOP = 40, BOTTOM = 40;
const BLACK = rgb(0, 0, 0), ORANGE = rgb(1, 0.6, 0);

/** A4 landscape order in the layout the owner already sends: letterhead, two party boxes, the item table, totals, terms and signatures. */
export async function buildOrderPdf(o: OrderPdf): Promise<Uint8Array> {
  if (!o.lines.length) throw new Error('This order has no items.');
  if (o.lines.some((l) => !(l.rate > 0) || !(l.qty > 0))) throw new Error('Every item needs a quantity and a rate before the PDF can be made.');
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(`${o.title} ${o.poNumber}`));
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = doc.addPage([W, H]);
  let y = TOP;
  // y runs downward from the top of the page.
  const text = (s: string, x: number, at: number, size = 8, f = font) => page.drawText(pdfSafe(s), { x, y: H - at, size, font: f, color: BLACK });
  const centre = (s: string, x0: number, x1: number, at: number, size = 8, f = font) => text(s, (x0 + x1) / 2 - f.widthOfTextAtSize(pdfSafe(s), size) / 2, at, size, f);
  const right = (s: string, x1: number, at: number, size = 8, f = font) => text(s, x1 - f.widthOfTextAtSize(pdfSafe(s), size), at, size, f);
  const box = (x0: number, x1: number, at: number, h: number, fill?: typeof ORANGE) => page.drawRectangle({ x: x0, y: H - at - h, width: x1 - x0, height: h, borderColor: BLACK, borderWidth: 0.6, ...(fill ? { color: fill } : {}) });
  const newPage = () => { page = doc.addPage([W, H]); y = TOP; };
  const room = (h: number) => { if (y + h > H - BOTTOM) { newPage(); return true; } return false; };

  // letterhead
  centre(o.title, 0, W, y + 14, 18, bold);
  y += 34;
  const mid = 420;
  text('PO No:', mid + 20, y); text(o.poNumber, mid + 80, y, 9, bold);
  text('Date:', mid + 20, y + 22); text(o.date, mid + 80, y + 22, 9, bold);
  wrap(o.company.name, bold, 10, 330).forEach((s) => { centre(s, L, 390, y + 4, 10, bold); y += 11; });
  const head = [...o.company.address.split('\n'), o.company.gstin && `GSTIN- ${o.company.gstin}`, [o.company.email && `Email- ${o.company.email}`, o.company.phone && `Mob- ${o.company.phone}`].filter(Boolean).join('; ')].filter(Boolean) as string[];
  head.flatMap((s) => wrap(s, font, 8, 330)).forEach((s) => { centre(s, L, 390, y + 4); y += 10; });
  y = Math.max(y, TOP + 66) + 12;

  // the two party boxes, equal height
  const party = (x0: number, x1: number, title: string, p: Party, names: string[], nameRows: number, addressLines: string[], rows: number) => {
    let at = y;
    const cell = (h: number) => { box(x0, x1, at, h); at += h; };
    centre(title, x0, x1, at + 10, 8, bold); cell(14);
    text('Company Name:', x0 + 3, at + 10); names.forEach((s, n) => text(s, x0 + 66, at + 10 + n * 10, 8, bold)); cell(nameRows * 10 + 4);
    addressLines.forEach((s, n) => text(s, x0 + 3, at + 10 + n * 10)); cell(rows * 10 + 5);
    for (const s of [`GSTIN: ${p.gstin}`, `Contact Person: ${p.contact}`, `Phone / Email: ${p.phoneEmail}`]) { text(s, x0 + 3, at + 9.5); cell(13); }
    return at;
  };
  const xl1 = 396, xr0 = 440;
  const la = wrap(`Address: ${o.left.address}`, font, 8, xl1 - L - 8), ra = wrap(`Address: ${o.right.address}`, font, 8, R - xr0 - 8);
  const ln = wrap(o.left.name, bold, 8, xl1 - L - 70), rn = wrap(o.right.name, bold, 8, R - xr0 - 70);
  const nameRows = Math.max(ln.length, rn.length);
  const rows = Math.max(la.length, ra.length, 2);
  party(L, xl1, o.leftTitle, o.left, ln, nameRows, la, rows);
  y = party(xr0, R, o.rightTitle, o.right, rn, nameRows, ra, rows) + 12;

  if (o.notice.trim()) {
    const s = pdfSafe(o.notice.trim());
    const w = Math.min(R - L, bold.widthOfTextAtSize(s, 8) + 12);
    const lines = wrap(s, bold, 8, w - 8);
    box(L, L + w, y, lines.length * 10 + 5, ORANGE);
    lines.forEach((t, n) => text(t, L + 5, y + 10 + n * 10, 8, bold));
    y += lines.length * 10 + 15;
  }

  // item table
  const cols: [string, number][] = [['Sr. No.', 34], ['Item Code', 64], ['Item Description', 232], ['HSN Code/ SAC', 66], ['Delivery Date', 62], ['Qty', 56], ['Rate', 42], ['Amount', 62], [`IGST(${o.gstPct}%)`, 58], ['Total', 70]];
  const xs = cols.reduce<number[]>((a, [, w]) => [...a, a.at(-1)! + w], [L]);
  const header = () => { cols.forEach(([t], n) => { box(xs[n]!, xs[n + 1]!, y, 15); centre(t, xs[n]!, xs[n + 1]!, y + 10.5, 7.5, bold); }); y += 15; };
  const totals = orderTotals(o.lines, o.gstPct);
  header();
  o.lines.forEach((l, n) => {
    const desc = wrap(l.desc, font, 7.5, cols[2]![1] - 6);
    const h = desc.length * 9.5 + 5;
    if (room(h)) header();
    const t = totals.rows[n]!;
    const mids = y + h / 2 + 3;
    const vals = [String(n + 1), l.code, '', l.hsn, l.due, l.qty.toLocaleString('en-IN'), String(l.rate), money(t.amount), money(t.gst), money(t.total)];
    cols.forEach((_, k) => {
      box(xs[k]!, xs[k + 1]!, y, h);
      if (k === 2) desc.forEach((s, m) => text(s, xs[2]! + 3, y + 9.5 + m * 9.5, 7.5));
      else if (k >= 5) right(vals[k]!, xs[k + 1]! - 3, mids, 7.5);
      else centre(vals[k]!, xs[k]!, xs[k + 1]!, mids, 7.5);
    });
    y += h;
  });
  y += 14;

  // remarks and totals stay together
  const rem = o.remarks.trim() ? wrap(`Remarks, if any- ${o.remarks}`, font, 8, 420) : [];
  const sums: [string, number][] = [['Subtotal:', totals.subtotal], ['Total GST:', totals.gst], ['Grand Total:', totals.total]];
  room(Math.max(rem.length * 10, sums.length * 14) + 10);
  rem.forEach((s, n) => text(s, L, y + 9 + n * 10));
  sums.forEach(([k, v], n) => { text(k, R - 200, y + 10 + n * 14, 8, bold); box(R - 100, R, y + n * 14, 14); right(money(v), R - 4, y + 10 + n * 14, 8, bold); });
  y += Math.max(rem.length * 10, sums.length * 14) + 16;

  if (o.terms.length) {
    room(24);
    text('Terms & Conditions', L, y + 8, 8, bold);
    y += 14;
    o.terms.forEach((t, n) => {
      const ls = wrap(`${n + 1}. ${t}`, font, 7.5, R - L);
      room(ls.length * 9.5);
      ls.forEach((s, m) => text(s, L, y + 8 + m * 9.5, 7.5));
      y += ls.length * 9.5 + 1;
    });
    y += 10;
  }

  // signatures
  room(74);
  const sign = (x: number, title: string, name: string, role: string) => {
    text(title, x, y + 8, 8, bold);
    ['Signature:', `Name: ${name}`, `Designation: ${role}`, 'Seal:'].forEach((s, n) => text(s, x, y + 22 + n * 13));
  };
  sign(L, 'Buyer (Authorised Signatory)', o.company.signatory, o.company.designation);
  sign(R - 250, o.supplierLabel, '', '');

  const pages = doc.getPages();
  if (pages.length > 1) pages.forEach((p, n) => { const s = pdfSafe(`${o.poNumber} · page ${n + 1} of ${pages.length}`); p.drawText(s, { x: R - font.widthOfTextAtSize(s, 7), y: 20, size: 7, font, color: BLACK }); });
  return doc.save();
}
