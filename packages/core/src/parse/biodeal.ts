import type { ParsedPo, ParsedPoItem, PoParser, TextItem } from '../types';

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};
const CODE_RE = /^[A-Z]{2,5}\d{2,5}(?:-\d{1,3})?$/;
const NUM_RE = /^[\d,]+(?:\.\d+)?$/;
// one page holds ~60pt of vertical slack between a cell's text and its row anchor
const ROW_Y_TOL = 2.5;

/** "30-Nov-26" or "12-Dec 2026" -> "2026-11-30". */
export function parsePoDate(s: string): string | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})[A-Za-z]*[- ](\d{2}|\d{4})$/.exec(s.trim());
  if (!m) return null;
  const mon = MONTHS[m[2]!.toLowerCase()];
  if (!mon) return null;
  const yr = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  return `${yr}-${mon}-${m[1]!.padStart(2, '0')}`;
}

const num = (s: string) => Number(s.replace(/,/g, ''));

function lines(items: TextItem[]): string[] {
  const sorted = [...items].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const out: string[] = [];
  let cur: TextItem[] = [];
  const flush = () => {
    if (cur.length) out.push(cur.sort((a, b) => a.x - b.x).map((i) => i.str).join(' '));
    cur = [];
  };
  for (const it of sorted) {
    const last = cur[cur.length - 1];
    if (last && (last.page !== it.page || Math.abs(last.y - it.y) > ROW_Y_TOL)) flush();
    cur.push(it);
  }
  flush();
  return out;
}

export const biodealParser: PoParser = {
  key: 'biodeal-po-v1',
  parse(all: TextItem[]): ParsedPo {
    const warnings: string[] = [];
    const text = lines(all);
    const poNumber = /PO No:\s*(\S+)/.exec(text.join('\n'))?.[1] ?? '';
    if (!poNumber) warnings.push('PO number not found');
    const dateRaw = /Date:\s*(\d{1,2}-[A-Za-z]{3,9}[ -]\d{2,4})/.exec(text.join('\n'))?.[1];
    const poDate = dateRaw ? parsePoDate(dateRaw) : null;
    if (!poDate) warnings.push('PO date not found');

    // Column x positions come from the header on the first page.
    // Headers can be merged by the PDF into one string ("Sr. No.Item Code"), so
    // match with includes() and read the code column x from the code cells themselves.
    const header = (label: string) =>
      all.find((i) => i.page === 1 && i.str.includes(label));
    const descH = header('Item Description');
    const srX = header('Sr. No')?.x;
    const descX = descH?.x;
    const hsnX = header('HSN')?.x;
    const dateX = header('Delivery Date')?.x;
    const headerY = descH?.y;
    const codeX = Math.min(
      ...all
        .filter((i) => i.page === 1 && headerY !== undefined && i.y > headerY && CODE_RE.test(i.str.split(/\s+/)[0]!))
        .map((i) => i.x),
    );
    if ([srX, descX, hsnX, dateX, headerY].some((v) => v === undefined) || !Number.isFinite(codeX)) {
      return { parser: this.key, poNumber, poDate, items: [], subtotal: null, warnings: [...warnings, 'table header not found'] };
    }

    // Table body = everything after the header and before "Remarks".
    const remarks = all.find((i) => i.str.startsWith('Remarks'));
    const body = all.filter((i) => {
      if (i.page === 1 && i.y <= headerY! + ROW_Y_TOL) return false;
      if (remarks && (i.page > remarks.page || (i.page === remarks.page && i.y >= remarks.y - ROW_Y_TOL))) return false;
      return true;
    });
    // Absolute vertical position across pages
    const pageIndex = new Map<number, number>();
    [...new Set(body.map((i) => i.page))].sort((a, b) => a - b).forEach((p, n) => pageIndex.set(p, n));
    const absY = (i: TextItem) => pageIndex.get(i.page)! * 10_000 + i.y;

    const anchors = body
      .filter((i) => i.x >= srX! - 4 && i.x < codeX - 3 && /^\d{1,3}$/.test(i.str))
      .sort((a, b) => absY(a) - absY(b));
    if (anchors.length === 0) warnings.push('no rows found');

    const items: ParsedPoItem[] = [];
    anchors.forEach((a, n) => {
      const prev = anchors[n - 1];
      const next = anchors[n + 1];
      const lo = prev && prev.page === a.page ? (absY(prev) + absY(a)) / 2 : prev ? absY(a) - 40 : -Infinity;
      const hi = next && next.page === a.page ? (absY(a) + absY(next)) / 2 : next ? absY(a) + 40 : Infinity;
      const cells = body.filter((i) => absY(i) > lo && absY(i) <= hi && i !== a);
      const inCol = (i: TextItem, from: number, to: number) => i.x >= from - 2 && i.x < to - 2;

      // Real PDFs do not keep description inside its header's x range, so sort
      // cells by content: code token, (FRONT)/(BACK) suffix, else description.
      const mid = cells
        .filter((i) => inCol(i, codeX, hsnX!))
        .sort((p, q) => absY(p) - absY(q) || p.x - q.x);
      let code = '';
      const suffixParts: string[] = [];
      const descParts: string[] = [];
      for (const c of mid) {
        const [first, ...rest] = c.str.split(/\s+/);
        if (!code && CODE_RE.test(first!)) {
          code = first!;
          if (rest.length) suffixParts.push(rest.join(' '));
        } else if (/^\((front|back)\)$/i.test(c.str)) {
          suffixParts.push(c.str);
        } else {
          descParts.push(c.str);
        }
      }
      const description = descParts.join(' ').replace(/\s+/g, ' ').trim();
      const right = cells.filter((i) => i.x >= dateX! - 2).sort((p, q) => p.x - q.x);
      const dateCell = right.find((i) => parsePoDate(i.str));
      const nums = right.filter((i) => i !== dateCell && NUM_RE.test(i.str)).map((i) => num(i.str));
      const srNo = Number(a.str);
      const [qty, poRate, amount] = nums;
      if (!code || qty === undefined || poRate === undefined) {
        warnings.push(`row ${srNo}: could not read ${!code ? 'item code' : 'qty/rate'}`);
        return;
      }
      const calc = qty * poRate;
      if (amount !== undefined && Math.abs(calc - amount) > Math.max(0.05, amount * 0.001)) {
        warnings.push(`row ${srNo} (${code}): qty x rate = ${calc.toFixed(2)} but PO shows ${amount}`);
      }
      items.push({
        srNo,
        code,
        codeSuffix: suffixParts.length ? suffixParts.join(' ') : null,
        description,
        qty,
        poRate,
        amount: amount ?? calc,
        deliveryDate: dateCell ? parsePoDate(dateCell.str) : null,
      });
    });

    const subRaw = /Subtotal:\s*([\d,]+(?:\.\d+)?)/.exec(text.join('\n'))?.[1];
    const subtotal = subRaw ? num(subRaw) : null;
    if (subtotal !== null) {
      const sum = items.reduce((s, i) => s + i.amount, 0);
      if (Math.abs(sum - subtotal) > Math.max(1, subtotal * 0.001)) {
        warnings.push(`items sum to ${sum.toFixed(2)} but PO subtotal is ${subtotal}`);
      }
    }
    return { parser: this.key, poNumber, poDate, items, subtotal, warnings };
  },
};
