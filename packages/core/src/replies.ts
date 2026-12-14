export interface ReplyRate {
  code: string;
  rate: number;
}

export interface ParsedReply {
  rates: ReplyRate[];
  /** true when the vendor wrote something but no rate could be read (e.g. a decline) */
  noRates: boolean;
}

const CODE = /\b([A-Z]{2,5}\d{2,5}(?:-\d{1,3})?)\b/;

function stripHtml(s: string): string {
  return s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(tr|p|div|li|br)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Drop everything from the first "On ... wrote:" or "> " quote marker down. */
function dropQuoted(body: string): string {
  const cut = body.search(/(^|\n)\s*On .{5,120}wrote:|(^|\n)\s*-{2,}\s*Original Message|(^|\n)\s*>/i);
  return cut >= 0 ? body.slice(0, cut) : body;
}

/** Split an .eml-style string into body text (headers end at the first blank line). */
export function emailBody(raw: string): string {
  const i = raw.search(/\r?\n\r?\n/);
  return i >= 0 ? raw.slice(i).trim() : raw;
}

/**
 * Read item rates from a vendor reply: an HTML table with a Rate column, or
 * plain lines like "PIC9201 1.32" / "PIC9201 - Rs 1.32". Quoted history is ignored.
 */
export function parseVendorReply(raw: string): ParsedReply {
  const body = emailBody(raw);
  const looksHtml = /<(table|tr|td|div|br)\b/i.test(body);
  const rates = new Map<string, number>();

  if (looksHtml) {
    // cut quoted history before parsing so old tables are not read as rates
    const html = body.replace(/On [^<]{5,160}wrote:[\s\S]*$/i, '');
    const rows = html.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    let rateCol = -1;
    let codeCol = 0;
    for (const row of rows) {
      const cells = (row.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? []).map((c) => stripHtml(c).trim());
      const hi = cells.findIndex((c) => /^rate\b/i.test(c));
      if (hi >= 0) {
        rateCol = hi;
        const ci = cells.findIndex((c) => /item\s*code/i.test(c));
        codeCol = ci >= 0 ? ci : 0;
        continue;
      }
      if (rateCol < 0) continue;
      const code = CODE.exec(cells[codeCol] ?? '')?.[1];
      const rate = Number((cells[rateCol] ?? '').replace(/[^\d.]/g, ''));
      if (code && Number.isFinite(rate) && rate > 0) rates.set(code, rate);
    }
  } else {
    for (const line of dropQuoted(stripHtml(body)).split(/\r?\n/)) {
      const code = CODE.exec(line)?.[1];
      if (!code) continue;
      const after = line.slice(line.indexOf(code) + code.length);
      const m = /(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(?:\/-|per\s*pc)?\s*$/i.exec(after.trim());
      const rate = m ? Number(m[1]) : NaN;
      if (Number.isFinite(rate) && rate > 0) rates.set(code, rate);
    }
  }
  return { rates: [...rates].map(([code, rate]) => ({ code, rate })), noRates: rates.size === 0 };
}
