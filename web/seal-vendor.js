// Writes web/vendor.sha256: the SHA-256 of every file in web/vendor, so a changed or swapped file is noticed.
// Run it after an intended update of the vendored files: node web/seal-vendor.js
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)));

export function vendorSums(web = WEB) {
  const dir = join(web, 'vendor');
  return readdirSync(dir)
    .filter((name) => name !== 'README.md')
    .sort()
    .map(
      (name) =>
        `${createHash('sha256')
          .update(readFileSync(join(dir, name)))
          .digest('hex')}  vendor/${name}`,
    )
    .join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(join(WEB, 'vendor.sha256'), `${vendorSums()}\n`);
  console.log('Wrote web/vendor.sha256');
}
