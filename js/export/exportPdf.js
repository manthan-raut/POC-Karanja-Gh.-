// js/export/exportPdf.js
//
// exportPDF(rows, title, columns) - opens the report as a print-ready HTML page; the
// browser's "Save as PDF" produces the file.
//
// Why not jsPDF: its built-in fonts have no Devanagari glyphs, and the Karanja register
// is almost entirely Marathi (owners, addresses, categories). The browser renders Marathi
// correctly, so printing HTML keeps every column readable.

window.exportPDF = function (rows, title, columns) {
  if (!rows || !rows.length) {
    alert('No data available to export for the current filters.');
    return;
  }
  const win = window.open('', '_blank');
  if (!win) {
    alert('The browser blocked the print window. Please allow pop-ups for this site.');
    return;
  }
  const cls = c => (c.type ? ' class="num"' : '');
  const body = rows.map(r => `<tr${r.ward === 'Total' ? ' class="total"' : ''}>${
    columns.map(c => `<td${cls(c)}>${esc(window.formatReportCell(r, c))}</td>`).join('')}</tr>`).join('');

  win.document.write(`<!DOCTYPE html>
<html lang="mr"><head><meta charset="UTF-8"><title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;600;700&display=swap" rel="stylesheet">
<style>
  @page { size: ${columns.length > 8 ? 'A4 landscape' : 'A4 portrait'}; margin: 12mm; }
  body { font-family: 'Noto Sans Devanagari', 'Segoe UI', sans-serif; color: #0f172a; font-size: 9pt; margin: 0; }
  h1 { font-size: 13pt; margin: 0 0 2pt; color: #0A4259; }
  .meta { color: #64748b; font-size: 8pt; margin-bottom: 8pt; }
  table { width: 100%; border-collapse: collapse; }
  th { background: #0A4259; color: #fff; text-align: left; padding: 4pt 5pt; font-size: 8pt; }
  td { padding: 3pt 5pt; border-bottom: 0.5pt solid #e2e8f0; vertical-align: top; }
  tr:nth-child(even) td { background: #f8fafc; }
  tr.total td { font-weight: 700; background: #e2e8f0; }
  .num { text-align: right; white-space: nowrap; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
</style></head>
<body>
  <h1>${esc(APP_CONFIG.councilName)} — ${esc(title)}</h1>
  <div class="meta">${esc(APP_CONFIG.councilNameMr)} • Generated ${esc(new Date().toLocaleString('en-IN'))} • ${rows.length.toLocaleString('en-IN')} rows • Source: assessment register</div>
  <table><thead><tr>${columns.map(c => `<th${cls(c)}>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>
  <script>document.fonts.ready.then(function () { setTimeout(function () { window.print(); }, 200); });<\/script>
</body></html>`);
  win.document.close();
};
