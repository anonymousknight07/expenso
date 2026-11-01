/**
 * Extracts text from a PDF in the browser with pdf.js (loaded on demand so it
 * doesn't weigh down the main bundle). The file never leaves the device.
 */
export class PdfPasswordError extends Error {}

export async function extractPdfText(data: ArrayBuffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  } catch (err: any) {
    if (err?.name === "PasswordException") {
      throw new PdfPasswordError(
        "This PDF is password-protected. Open it on your device, save or print an unprotected copy, and upload that copy."
      );
    }
    throw err;
  }

  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    // Rebuild visual lines: group text items by their y position, then sort by x
    const rows = new Map<number, { x: number; str: string }[]>();
    for (const item of content.items as any[]) {
      if (!("str" in item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5]);
      const key = [...rows.keys()].find((k) => Math.abs(k - y) <= 2) ?? y;
      const row = rows.get(key) ?? [];
      row.push({ x: item.transform[4], str: item.str });
      rows.set(key, row);
    }
    const lines = [...rows.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, items]) => items.sort((a, b) => a.x - b.x).map((i) => i.str).join(" "));
    pages.push(lines.join("\n"));
  }
  return pages.join("\n");
}
