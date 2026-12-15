import type { ParsedPo, ParsedPoItem, PoParser, TextItem } from '../types';

/**
 * Biodeal's own "Purchase Order" print: letterhead on every page, then one table with the columns
 * SN, ITEM CODE, DESCRIPTION, Delivery Date, HSN, Pack, Qty, Rate, Disc., Amount and the tax columns.
 * Dates are dd/mm/yyyy. A row's description wraps over several lines under its first line.
 */
const CODE_RE = /^[A-Z]{2,5}\d{2,5}(?:-\d{1,3})?$/;
const NUM_RE = /^\d[\d,]*(?:\.\d+)?$/;
const DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ROW_TOL = 3;

const num = (s: string) => Number(s.replace(/,/g, ''));

export function parseSlashDate(s: string): string | null {
  const m = DATE_RE.exec(s.trim());
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${m[3]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** True when the text carries this layout's table header. */
export function looksLikeBiodealPrint(all: TextItem[]): boolean {
  return all.some((i) => i.str === 'SN' && i.x < 70) && all.some((i) => i.str.toUpperCase() === 'ITEM CODE') && all.some((i) => i.str === 'DESCRIPTION');
}

interface Cols { qtyFrom: number; rateFrom: number; discFrom: number; amtFrom: number; amtTo: number; descFrom: number; descTo: number; codeFrom: number }

function columns(page: TextItem[]): Cols | null {
  const sn = page.find((i) => i.str === 'SN' && i.x < 70);
  if (!sn) return null;
  const sameLine = (i: TextItem) => Math.abs(i.y - sn.y) < 3;
  const h = (label: string) => page.find((i) => i.str === label && sameLine(i));
  const code = page.find((i) => i.str.toUpperCase() === 'ITEM CODE' && sameLine(i));
  const desc = h('DESCRIPTION');
  const date = h('Delivery');
  const pack = h('Pack');
  const disc = h('Disc.');
  const amt = h('Amount');
  const cgst = h('CGST');
  // "Rate" appears for the price and again (lower) for the tax rates; the price column is the one on the SN line.
  const rate = page.find((i) => i.str === 'Rate' && sameLine(i));
  if (!code || !desc || !date || !pack || !rate || !disc || !amt || !cgst) return null;
  return {
    codeFrom: code.x - 12, descFrom: desc.x - 40, descTo: date.x - 4,
    qtyFrom: pack.x + 14, rateFrom: rate.x, discFrom: disc.x - 7, amtFrom: amt.x - 15, amtTo: cgst.x - 8,
  };
}

function valueRightOf(label: TextItem | undefined, all: TextItem[], test: (s: string) => boolean): string | null {
  if (!label) return null;
  const hit = all
    .filter((i) => i.page === label.page && Math.abs(i.y - label.y) <= 2.5 && i.x > label.x + 5 && test(i.str))
    .sort((a, b) => a.x - b.x)[0];
  return hit ? hit.str : null;
}

export const biodealPrintParser: PoParser = {
  key: 'biodeal-po-v2',
  parse(all: TextItem[]): ParsedPo {
    const warnings: string[] = [];
    const key = this.key;

    const poLabel = all.find((i) => /^PO No\s*:?$/.test(i.str));
    const poNumber = valueRightOf(poLabel, all, (s) => /^[A-Z]{2,6}\d{4,}$/.test(s)) ?? '';
    if (!poNumber) warnings.push('PO number not found');
    const dateRaw = valueRightOf(poLabel, all, (s) => DATE_RE.test(s));
    const poDate = dateRaw ? parseSlashDate(dateRaw) : null;
    if (!poDate) warnings.push('PO date not found');

    const items: ParsedPoItem[] = [];
    const pages = [...new Set(all.map((i) => i.page))].sort((a, b) => a - b);
    let sawHeader = false;
    for (const p of pages) {
      const page = all.filter((i) => i.page === p);
      const cols = columns(page);
      if (!cols) continue;
      sawHeader = true;
      const sn = page.find((i) => i.str === 'SN' && i.x < 70)!;
      const remarks = page.find((i) => i.str.startsWith('Remarks'));
      // The header block has a second line ("Rate (%)") under SN, so rows start a little below it.
      const top = sn.y + 22;
      const bottom = remarks ? remarks.y - 4 : Infinity;
      const body = page.filter((i) => i.y > top && i.y < bottom);
      const anchors = body.filter((i) => i.x < cols.codeFrom - 2 && /^\d{1,3}$/.test(i.str)).sort((a, b) => a.y - b.y);
      anchors.forEach((a, n) => {
        const lo = a.y - ROW_TOL;
        const hi = anchors[n + 1] ? anchors[n + 1]!.y - ROW_TOL : bottom;
        const cells = body.filter((i) => i.y >= lo && i.y < hi && i !== a);
        const inX = (i: TextItem, from: number, to: number) => i.x >= from && i.x < to;
        // A code can sit on its own line when it wraps, so it is read from the whole row band.
        const codeCell = cells
          .filter((i) => inX(i, cols.codeFrom, cols.descFrom) && CODE_RE.test(i.str.split(/\s+/)[0]!))
          .sort((x, y) => x.y - y.y || x.x - y.x)[0];
        const code = codeCell ? codeCell.str.split(/\s+/)[0]! : '';
        const parts = codeCell ? codeCell.str.split(/\s+/) : [];
        const suffix = parts.length > 1 ? parts.slice(1).join(' ') : null;
        const description = cells
          .filter((i) => inX(i, cols.descFrom, cols.descTo) && i !== codeCell)
          .sort((x, y) => x.y - y.y || x.x - y.x)
          .map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
        const dateCell = cells.find((i) => i.x >= cols.descTo - 2 && i.x < cols.descTo + 50 && DATE_RE.test(i.str));
        const numIn = (from: number, to: number) => cells
          .filter((i) => inX(i, from, to) && NUM_RE.test(i.str))
          .sort((x, y) => x.y - y.y)[0];
        const qty = numIn(cols.qtyFrom, cols.rateFrom);
        const rate = numIn(cols.rateFrom, cols.discFrom);
        const amount = numIn(cols.amtFrom, cols.amtTo);
        const srNo = Number(a.str);
        if (!code || !qty || !rate) {
          warnings.push(`row ${srNo}: could not read ${!code ? 'item code' : 'qty/rate'}`);
          return;
        }
        const q = num(qty.str), r = num(rate.str);
        const calc = q * r;
        if (amount && Math.abs(calc - num(amount.str)) > Math.max(0.05, num(amount.str) * 0.001)) {
          warnings.push(`row ${srNo} (${code}): qty x rate = ${calc.toFixed(2)} but PO shows ${amount.str}`);
        }
        items.push({
          srNo, code, codeSuffix: suffix, description, qty: q, poRate: r,
          amount: amount ? num(amount.str) : calc,
          deliveryDate: dateCell ? parseSlashDate(dateCell.str) : null,
        });
      });
    }
    if (!sawHeader) warnings.push('table header not found');
    else if (items.length === 0) warnings.push('no rows found');

    // Footer: the "Amount" label (before tax) with its figure on the same line.
    const remarksAll = all.filter((o) => o.str.startsWith('Remarks'));
    const subLabel = all.find((i) => i.str === 'Amount' && i.x > 300 && remarksAll.some((o) => o.page === i.page && i.y > o.y));
    const subRaw = valueRightOf(subLabel, all, (s) => NUM_RE.test(s));
    const subtotal = subRaw ? num(subRaw) : null;
    if (subtotal !== null) {
      const sum = items.reduce((s, i) => s + i.amount, 0);
      if (Math.abs(sum - subtotal) > Math.max(1, subtotal * 0.001)) warnings.push(`items sum to ${sum.toFixed(2)} but PO subtotal is ${subtotal}`);
    }
    const dupes = items.map((i) => i.srNo).filter((s, n, arr) => arr.indexOf(s) !== n);
    if (dupes.length) warnings.push(`row numbers repeat: ${[...new Set(dupes)].join(', ')}`);
    return { parser: key, poNumber, poDate, items, subtotal, warnings };
  },
};
