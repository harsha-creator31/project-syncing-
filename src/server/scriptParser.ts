import fs from 'node:fs/promises';
import mammoth from 'mammoth';

export async function extractScriptText(
  filePath: string,
  originalName: string,
): Promise<{ text: string; format: 'txt' | 'pdf' | 'docx' | 'json' }> {
  const lower = originalName.toLowerCase();

  if (lower.endsWith('.docx')) {
    const buffer = await fs.readFile(filePath);
    const result = await mammoth.extractRawText({ buffer });
    return { text: result.value, format: 'docx' };
  }

  if (lower.endsWith('.pdf')) {
    const buffer = await fs.readFile(filePath);
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const strings = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .filter(Boolean);
      pages.push(strings.join(' '));
    }
    return { text: pages.join('\n\n'), format: 'pdf' };
  }

  const raw = await fs.readFile(filePath, 'utf8');
  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(raw);
      return { text: JSON.stringify(parsed, null, 2), format: 'json' };
    } catch {
      return { text: raw, format: 'json' };
    }
  }

  return { text: raw, format: 'txt' };
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}
