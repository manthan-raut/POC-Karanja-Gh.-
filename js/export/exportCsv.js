// js/export/exportCsv.js
// exportCSV(rows, title, columns) - RFC 4180 quoting; UTF-8 BOM so Excel shows Marathi correctly.

window.exportCSV = function (rows, title, columns) {
  if (!rows || !rows.length) {
    alert('No data available to export for the current filters.');
    return;
  }
  try {
    const quote = v => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
    const lines = [
      columns.map(c => quote(c.label)).join(','),
      ...rows.map(r => columns.map(c => (c.type ? Number(r[c.key] || 0) : quote(r[c.key]))).join(','))
    ];
    const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${title.replace(/[^\w]+/g, '_')}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    log.error('Export', 'CSV export failed:', err);
    alert('An error occurred while generating the CSV file. See the browser console for details.');
  }
};
