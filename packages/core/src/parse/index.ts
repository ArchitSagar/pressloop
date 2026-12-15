import type { ParsedPo, PoParser, TextItem } from '../types';
import { biodealParser } from './biodeal';
import { biodealPrintParser, looksLikeBiodealPrint, parseSlashDate } from './biodealReal';
import { extractPdfItems } from './pdftext';

export { parsePoDate } from './biodeal';
export { parseSlashDate };
export { extractPdfItems };

/** One parser per customer PO format. Add new customers here. */
const registry = new Map<string, PoParser>([[biodealParser.key, biodealParser], [biodealPrintParser.key, biodealPrintParser]]);

/**
 * Biodeal has sent two print layouts. The key saved on the customer ('biodeal-po-v1') stays the same, so it picks the
 * layout from the table header: the real "Purchase Order" print first, the earlier layout otherwise.
 */
const biodealAuto: PoParser = {
  key: biodealParser.key,
  parse: (items) => (looksLikeBiodealPrint(items) ? biodealPrintParser : biodealParser).parse(items),
};
registry.set(biodealAuto.key, biodealAuto);

export function registerParser(p: PoParser): void {
  registry.set(p.key, p);
}

export function parseItems(parserKey: string, items: TextItem[]): ParsedPo {
  const p = registry.get(parserKey);
  if (!p) throw new Error(`No PO parser registered for "${parserKey}"`);
  return p.parse(items);
}

export async function parsePoPdf(parserKey: string, data: Uint8Array): Promise<ParsedPo> {
  return parseItems(parserKey, await extractPdfItems(data));
}
