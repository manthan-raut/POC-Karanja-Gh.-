// Syntax-check every script app.html / index.html load (run from the portal folder):
//   node scripts/verify_syntax.js
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = ['app.html', 'index.html'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
const files = [...new Set([...html.matchAll(/<script src="((?:js|data)\/[^"?]+)(?:\?[^"]*)?"/g)].map(m => m[1]))];

let failed = 0;
for (const f of files) {
  try {
    const code = fs.readFileSync(path.join(root, f), 'utf8');
    new vm.Script(code, { filename: f });
    console.log('[OK]  ', f, `(${(code.length / 1024).toFixed(1)} KB)`);
  } catch (err) {
    failed++;
    console.error('[FAIL]', f, '-', err.message);
  }
}
console.log(failed ? `\n${failed} file(s) failed.` : `\nAll ${files.length} scripts are syntactically valid.`);
process.exit(failed ? 1 : 0);
