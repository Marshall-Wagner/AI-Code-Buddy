import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Temporary folders for tests, removed again when the test file's process ends (each test file runs in
 * its own process). That is after its `after` hooks, which stop the programs a test started, so no
 * folder is still in use then. Links in a folder are removed, never what they point to.
 */
const made: string[] = [];

/** A new empty folder in the system's temp folder, like fs.mkdtempSync, that does not stay behind. */
export function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

process.on('exit', () => {
  for (const dir of made.splice(0).reverse()) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Still held by a program that outlived the tests: the system's temp cleanup takes it.
    }
  }
});
