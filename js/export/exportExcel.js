// js/export/exportExcel.js
// exportExcel(rows, title, columns) - numbers stay numeric so Excel can sum them.

window.exportExcel = function (rows, title, columns) {
  if (!rows || !rows.length) {
    alert('No data available to export for the current filters.');
    return;
  }
  if (typeof XLSX === 'undefined') {
    alert('The Excel library (SheetJS) did not load. Check the internet connection.');
    return;
  }
  try {
    const sheetRows = rows.map(r => Object.fromEntries(columns.map(c => {
      const v = r[c.key];
      return [c.label, c.type ? Number(v || 0) : (v === null || v === undefined ? '' : v)];
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetRows), 'Report');
    XLSX.writeFile(wb, `${title.replace(/[^\w]+/g, '_')}.xlsx`);
  } catch (err) {
    log.error('Export', 'Excel export failed:', err);
    alert('An error occurred while generating the Excel file. See the browser console for details.');
  }
};
