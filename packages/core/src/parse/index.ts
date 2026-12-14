import type { ParsedPo, PoParser, TextItem } from '../types';
import { biodealParser } from './biodeal';
import { extractPdfItems } from './pdftext';

export { parsePoDate } from './biodeal';
export { extractPdfItems };

/** One parser per customer PO format. Add new customers here. */
const registry = new Map<string, PoParser>([[biodealParser.key, biodealParser]]);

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
