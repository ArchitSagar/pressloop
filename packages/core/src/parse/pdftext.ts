import type { TextItem } from '../types';

/** Pull positioned text out of a PDF with pdfjs (works in Node and the browser). */
export async function extractPdfItems(data: Uint8Array): Promise<TextItem[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
    isEvalSupported: false,
  }).promise;
  const out: TextItem[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const height = page.view[3]! - page.view[1]!;
    const content = await page.getTextContent();
    for (const it of content.items) {
      if (!('str' in it)) continue;
      const str = it.str.trim();
      if (!str) continue;
      out.push({ page: p, x: it.transform[4]!, y: height - it.transform[5]!, str });
    }
  }
  return out;
}
