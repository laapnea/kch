// Entry point for `node --test tests/js/` (Node 22 treats a directory argument as a module,
// so package.json "main" points here). Imports every *.test.mjs in this folder; node:test
// runs them in this process and reports the results to the parent runner.
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
for (const f of readdirSync(here).filter((n) => n.endsWith('.test.mjs')).sort()) {
  await import(pathToFileURL(join(here, f)).href);
}
