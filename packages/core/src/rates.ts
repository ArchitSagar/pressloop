/**
 * Fixed label rates. A card holds one rate per paper, size and quantity slab, for both sides: what the vendor charges
 * and what the customer pays. Anything the card cannot answer is flagged with a reason. Nothing is guessed.
 */

export type RateSide = 'vendor' | 'customer';

export interface RateRow {
  paper: string;
  /** smaller side first, for example "30x70" */
  size: string;
  vendor: (number | null)[];
  customer: (number | null)[];
}

export interface RateCard {
  /** quantity each slab ends at, ascending: 7,000 uses the 10,000 rate */
  slabs: number[];
  rows: RateRow[];
}

export const RATE_EPS = 0.0005;

export const normPaper = (s: string): string => s.trim().replace(/\s+/g, ' ').toUpperCase();

/** "70 X 30", "W30xH37" and "30×70" all become smaller side x larger side. Null when it is not two numbers. */
export function normSize(s: string): string | null {
  const m = /^\s*[LWH]?\s*(\d+(?:\.\d+)?)\s*[xX×*]\s*[LWH]?\s*(\d+(?:\.\d+)?)\s*(?:MM)?\s*$/i.exec(s);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  if (!(a > 0) || !(b > 0)) return null;
  return `${Math.min(a, b)}x${Math.max(a, b)}`;
}

/** The label size in a PO description. Null when there is none, or when two different sizes are written. */
export function labelSize(desc: string): string | null {
  const found = new Set<string>();
  for (const m of desc.matchAll(/\(([^()]*)\)/g)) {
    const size = normSize(m[1]!);
    if (size) found.add(size);
  }
  return found.size === 1 ? [...found][0]! : null;
}

/** The paper named in a description, only when exactly one of the card's papers is written there. */
export function labelPaper(desc: string, papers: string[]): string | null {
  const text = ` ${normPaper(desc).replace(/[^A-Z0-9]+/g, ' ')} `;
  const hits = papers.filter((p) => text.includes(` ${normPaper(p)} `));
  return hits.length === 1 ? hits[0]! : null;
}

export const cardPapers = (card: RateCard): string[] => [...new Set(card.rows.map((r) => r.paper))];

/** Which slab a quantity falls in, or null when it is above the last one. */
export function slabIndex(slabs: number[], qty: number): number | null {
  const n = qty > 0 ? slabs.findIndex((s) => qty <= s) : -1;
  return n < 0 ? null : n;
}

export type RateFlag = 'no-card' | 'no-size' | 'no-paper' | 'not-on-card' | 'above-slabs' | 'no-rate';
export interface LabelPrice {
  size: string | null;
  paper: string | null;
  /** the quantity the slab used ends at */
  slab: number | null;
  vendor: number | null;
  customer: number | null;
  flag: RateFlag | null;
}

export function priceLabel(card: RateCard | null, item: { desc: string; qty: number; paper?: string | null }): LabelPrice {
  const out: LabelPrice = { size: labelSize(item.desc), paper: item.paper ? normPaper(item.paper) : null, slab: null, vendor: null, customer: null, flag: null };
  if (!card) return { ...out, flag: 'no-card' };
  out.paper ??= labelPaper(item.desc, cardPapers(card));
  if (!out.size) return { ...out, flag: 'no-size' };
  if (!out.paper) return { ...out, flag: 'no-paper' };
  const row = card.rows.find((r) => r.paper === out.paper && r.size === out.size);
  if (!row) return { ...out, flag: 'not-on-card' };
  const n = slabIndex(card.slabs, item.qty);
  if (n === null) return { ...out, flag: 'above-slabs' };
  out.slab = card.slabs[n]!;
  out.vendor = row.vendor[n] ?? null;
  out.customer = row.customer[n] ?? null;
  return { ...out, flag: out.vendor === null || out.customer === null ? 'no-rate' : null };
}

export function flagText(p: LabelPrice): string {
  switch (p.flag) {
    case 'no-card': return 'No rate card loaded';
    case 'no-size': return 'No clear size in the description';
    case 'no-paper': return 'Paper not stated';
    case 'not-on-card': return `${p.size} is not on the ${p.paper} card`;
    case 'above-slabs': return 'Quantity is above the last slab';
    case 'no-rate': return 'This slab has no rate on the card';
    default: return '';
  }
}

export interface RateCheck { state: 'ok' | 'low' | 'high' | 'unknown'; diff: number }

/** Compares the rate on a document with the expected rate. diff is the money difference over the whole quantity. */
export function checkRate(actual: number, expected: number | null, qty: number): RateCheck {
  if (expected === null) return { state: 'unknown', diff: 0 };
  const d = actual - expected;
  if (Math.abs(d) < RATE_EPS) return { state: 'ok', diff: 0 };
  return { state: d < 0 ? 'low' : 'high', diff: Math.round(d * qty * 100) / 100 };
}

// ---- reading and writing a card ----

/** Every reason a card must not be used. An empty list means it is sound. */
export function cardProblems(card: RateCard): string[] {
  const out: string[] = [];
  if (!card.slabs.length || card.slabs.some((s, n) => !(s > 0) || (n > 0 && s <= card.slabs[n - 1]!))) out.push('Slab quantities must go up from left to right.');
  if (!card.rows.length) out.push('The card has no rates.');
  const seen = new Set<string>();
  for (const r of card.rows) {
    const name = `${r.paper} ${r.size}`;
    if (seen.has(name)) out.push(`${name} is listed twice.`);
    seen.add(name);
    for (const side of ['vendor', 'customer'] as const) {
      const rates = r[side];
      if (rates.length !== card.slabs.length) { out.push(`${name}: the ${side} row does not have one rate per slab.`); continue; }
      let prev: number | null = null;
      rates.forEach((v, n) => {
        if (v === null) return;
        if (!(v > 0)) out.push(`${name}: the ${side} rate at ${card.slabs[n]} must be above zero.`);
        else if (prev !== null && v > prev + RATE_EPS) out.push(`${name}: the ${side} rate goes up from ${prev} to ${v} at ${card.slabs[n]}. A bigger order should not cost more per piece.`);
        else prev = v;
      });
    }
    r.vendor.forEach((v, n) => {
      const c = r.customer[n];
      if (v !== null && c != null && c <= v) out.push(`${name}: at ${card.slabs[n]} the customer pays ${c}, which leaves no margin over ${v}.`);
    });
  }
  return out;
}

const SIDE_WORDS: Record<string, RateSide> = { vendor: 'vendor', customer: 'customer' };

/**
 * Reads a card from a CSV file with the columns Paper, Size, Side (vendor or customer) and one column per slab.
 * An empty cell means there is no rate. Any problem is reported and no card is returned.
 */
export function parseCardCsv(text: string): { card: RateCard | null; problems: string[] } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.replace(/[,;\s]/g, '') !== '');
  const cells = (l: string) => l.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
  const head = cells(lines[0] ?? '').map((h) => h.toLowerCase());
  if (head[0] !== 'paper' || head[1] !== 'size' || head[2] !== 'side') return { card: null, problems: [lines[0]?.includes(';') ? 'This file separates its columns with semicolons. Save it as a CSV with commas.' : 'The first row must be: Paper, Size, Side, then one quantity per slab.'] };
  const slabs = head.slice(3).filter((h) => h !== '').map(Number);
  if (!slabs.length || slabs.some((s) => !Number.isFinite(s))) return { card: null, problems: ['Slab headings must be plain numbers, for example 5000.'] };
  const problems: string[] = [];
  const rows = new Map<string, RateRow>();
  const given = new Set<string>();
  lines.slice(1).forEach((l, i) => {
    const c = cells(l);
    const at = `Line ${i + 2}`;
    const paper = normPaper(c[0] ?? ''), size = normSize(c[1] ?? ''), side = SIDE_WORDS[(c[2] ?? '').toLowerCase()];
    if (/^[=+\-@]/.test(paper)) { problems.push(`${at}: a paper name cannot start with ${paper[0]}.`); return; }
    if (!paper) { problems.push(`${at}: the paper is missing.`); return; }
    if (!size) { problems.push(`${at}: "${c[1] ?? ''}" is not a size such as 70x30.`); return; }
    if (!side) { problems.push(`${at}: Side must be vendor or customer.`); return; }
    const key = `${paper} ${size}`;
    if (given.has(`${key} ${side}`)) { problems.push(`${at}: ${key} ${side} is listed twice.`); return; }
    given.add(`${key} ${side}`);
    if (c.slice(3 + slabs.length).some((x) => x !== '')) { problems.push(`${at}: there are more rates than slabs.`); return; }
    const rates = slabs.map((_, n) => {
      const raw = c[3 + n] ?? '';
      if (raw === '') return null;
      const v = Number(raw);
      if (!Number.isFinite(v)) { problems.push(`${at}: "${raw}" is not a rate.`); return null; }
      return v;
    });
    const empty = () => slabs.map(() => null);
    const row = rows.get(key) ?? { paper, size, vendor: empty(), customer: empty() };
    row[side] = rates;
    rows.set(key, row);
  });
  const card: RateCard = { slabs, rows: [...rows.values()] };
  problems.push(...cardProblems(card));
  return { card: problems.length ? null : card, problems };
}

export function cardToCsv(card: RateCard): string {
  const line = (r: RateRow, side: RateSide) => [r.paper, r.size, side, ...r[side].map((v) => (v === null ? '' : String(v)))].join(',');
  return [['Paper', 'Size', 'Side', ...card.slabs].join(','), ...card.rows.flatMap((r) => [line(r, 'vendor'), line(r, 'customer')])].join('\n') + '\n';
}

/** A card read back from storage, or null when its shape is not right. */
export function readCard(raw: unknown): RateCard | null {
  const c = raw as RateCard | null;
  const rates = (v: unknown) => Array.isArray(v) && v.every((x) => x === null || typeof x === 'number');
  const ok = !!c && typeof c === 'object' && Array.isArray(c.slabs) && c.slabs.every((s) => typeof s === 'number') &&
    Array.isArray(c.rows) && c.rows.every((r) => r && typeof r.paper === 'string' && typeof r.size === 'string' && rates(r.vendor) && rates(r.customer));
  return ok && cardProblems(c).length === 0 ? c : null;
}
