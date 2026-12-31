import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export class DispatchMergeUnavailableError extends Error {}

function pdfUnitePath() {
  if (process.env.PDFUNITE_EXECUTABLE_PATH) return process.env.PDFUNITE_EXECUTABLE_PATH;
  if (process.platform === 'darwin' && process.env.NODE_ENV !== 'production') {
    return ['/opt/homebrew/bin/pdfunite', '/usr/local/bin/pdfunite'].find(file => existsSync(file)) ?? 'pdfunite';
  }
  return 'pdfunite';
}

/** Combine already-authorized, checksum-verified documents only in a private,
 * short-lived directory. No combined document is retained as a new original. */
export async function mergeDispatchPdfs(documents: readonly Uint8Array[]): Promise<Buffer> {
  if (documents.length < 2 || documents.some(document =>
    document.byteLength < 5 || Buffer.from(document.subarray(0, 5)).toString('ascii') !== '%PDF-') ||
    documents.reduce((sum, document) => sum + document.byteLength, 0) > 64 * 1024 * 1024) {
    throw new Error('اسناد انتخاب‌شده برای چاپ کامل یا معتبر نیستند.');
  }
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sabalan-dispatch-print-'));
  try {
    const paths = documents.map((_, index) => path.join(directory, `${index}.pdf`));
    for (const [index, file] of paths.entries()) {
      await writeFile(file, documents[index], { mode: 0o600, flag: 'wx' });
    }
    const output = path.join(directory, 'combined.pdf');
    try {
      // Bound the file descriptors and argument list per process, preserving page order.
      const batchSize = 64;
      let inputs = paths;
      for (let pass = 0; inputs.length > 1; pass++) {
        const next: string[] = [];
        for (let i = 0; i < inputs.length; i += batchSize) {
          const batch = inputs.slice(i, i + batchSize);
          if (batch.length === 1) {
            next.push(batch[0]);
            continue;
          }
          const target = inputs.length <= batchSize ? output : path.join(directory, 'part-' + pass + '-' + i + '.pdf');
          await execute(pdfUnitePath(), [...batch, target], { timeout: 30000, maxBuffer: 1024 * 1024 });
          next.push(target);
        }
        inputs = next;
      }
    } catch (error) {
      if (['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        throw new DispatchMergeUnavailableError('ابزار ترکیب فایل‌ها در دسترس نیست. پشتیبانی باید تنظیمات چاپ سرور را بررسی کند. نیازی به صدور دوبارهٔ اسناد نیست.');
      }
      throw error;
    }
    const combined = await readFile(output);
    if (combined.byteLength > 64 * 1024 * 1024 || combined.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('فایل چاپی ترکیبی معتبر نیست.');
    }
    return combined;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
