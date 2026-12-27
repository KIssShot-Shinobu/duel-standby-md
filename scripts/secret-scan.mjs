import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SKIP = new Set(['.git', 'node_modules', 'sessions', 'database', 'tmp', 'logs']);
const PATTERNS = [
  /SFTP_PASS\s*\|\|\s*['"][^'"]+['"]/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/,
  /(?:API_KEY|AI_KEY|TELEGRAM_BOT_TOKEN)\s*=\s*['"][^'"]{12,}['"]/,
];
let failed = false;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(js|mjs|json|md|ya?ml)$/.test(entry.name) && entry.name !== 'package-lock.json') {
      const text = fs.readFileSync(full, 'utf8');
      for (const pattern of PATTERNS) {
        if (pattern.test(text)) {
          console.error(`secret-scan: pola rahasia ditemukan di ${path.relative(ROOT, full)}`);
          failed = true;
        }
      }
    }
  }
}
walk(ROOT);
if (failed) process.exit(1);
console.log('secret-scan: bersih');
