// js/taxDataService.js
//
// window.TaxDataService - the one place modules read register units from.
//
// The register itself (data/taxRecordsData.js -> window.TAX_RECORDS) is read-only.
// Payments imported from Excel are kept as a small overlay in localStorage
// ({ unitKey: { paidAmount, lastPaymentDate, receiptNo } }) and merged on read, so
// they survive a page reload and "Reset" simply drops the overlay.

(function () {
  const STORAGE_KEY = APP_CONFIG.paymentsStorageKey;
  const register = Array.isArray(window.TAX_RECORDS) ? window.TAX_RECORDS : [];
  if (!register.length) log.error('TaxData', 'window.TAX_RECORDS is missing - run scripts/build_data.py');

  let payments = loadPayments();
  let merged = null;           // cached register + payments
  const byKey = new Map();     // unitKey -> unit
  const byId = new Map();      // propertyId -> unit

  function loadPayments() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      return saved && typeof saved === 'object' ? saved : {};
    } catch (e) {
      log.warn('TaxData', 'Ignoring unreadable saved payments:', e.message);
      return {};
    }
  }

  function savePayments() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payments));
    } catch (e) {
      log.warn('TaxData', 'Could not save payments to localStorage:', e.message);
    }
  }

  /** Payment status derived from the demand and what has been paid. */
  function paymentStatus(u) {
    if (u.status === 'Deleted' || !u.totalTax) return '—';
    if (u.paidAmount >= u.totalTax) return 'Paid';
    return u.paidAmount > 0 ? 'Partly paid' : 'Pending';
  }

  function build() {
    byKey.clear();
    byId.clear();
    merged = register.map(rec => {
      const p = payments[rec.unitKey];
      const paid = p ? Math.max(0, Number(p.paidAmount) || 0) : 0;
      const u = {
        ...rec,
        paidAmount: paid,
        pendingAmount: Math.max(0, rec.totalTax - paid),
        lastPaymentDate: p ? p.lastPaymentDate || '' : '',
        receiptNo: p ? p.receiptNo || '' : ''
      };
      u.paymentStatus = paymentStatus(u);
      byKey.set(u.unitKey, u);
      byId.set(String(u.propertyId), u);
      return u;
    });
    return merged;
  }

  const all = () => merged || build();

  /** Text that a search box should match against, built once per unit. */
  const searchText = new WeakMap();
  function haystack(u) {
    if (!searchText.has(u)) {
      searchText.set(u, [
        u.propIdentifier, u.unitKey, u.ownerID, u.ownerName, u.occupantName, ...(u.coOwners || []),
        u.propertyNoOld, u.shopBuildingName, u.address, u.category, u.primaryUse
      ].filter(Boolean).join(' ').toLowerCase());
    }
    return searchText.get(u);
  }

  window.TaxDataService = {
    getAll: all,

    /** Exact lookup by propertyId, unit key ("1-6-1") or identifier ("W1-6/1"). */
    getByPropertyId(id) {
      if (id === null || id === undefined || id === '') return null;
      all();
      const s = String(id).trim();
      return byId.get(s) || byKey.get(s) || merged.find(u => u.propIdentifier.toLowerCase() === s.toLowerCase()) || null;
    },

    /** Main unit + partitions of one property, main unit first. */
    getAllByPropertyNo(wardNo, propNo) {
      return all()
        .filter(u => u.wardNo === String(wardNo) && u.propertyNo === String(propNo))
        .sort((a, b) => Number(a.partitionNo || 0) - Number(b.partitionNo || 0));
    },

    getByWard(wardNo) {
      return !wardNo || wardNo === 'All' ? all() : all().filter(u => u.wardNo === String(wardNo));
    },

    /**
     * Search: "W1-6", "1-6-1" or a bare property number match that property exactly;
     * anything else is matched as text (owner, occupant, old number, address, owner ID ...).
     */
    searchRecords(query, wardNo) {
      const q = String(query || '').trim().toLowerCase();
      if (!q) return [];
      const units = window.TaxDataService.getByWard(wardNo);
      const ref = q.match(/^w?(\d+)[-\s](\d+)(?:[/-](\d+))?$/);
      if (ref) {
        const [, w, p, part] = ref;
        return units.filter(u => u.wardNo === w && u.propertyNo === p && (part === undefined || u.partitionNo === part));
      }
      if (/^\d+$/.test(q)) return units.filter(u => u.propertyNo === q);
      return units.filter(u => haystack(u).includes(q));
    },

    /**
     * Apply imported payment rows: [{ unitKey, paidAmount, lastPaymentDate?, receiptNo? }].
     * Only units that exist in the register are updated; the rest are returned as `unknown`.
     */
    importPayments(rows) {
      all();
      let updated = 0;
      const unknown = [];
      rows.forEach(row => {
        if (!byKey.has(row.unitKey)) {
          unknown.push(row.unitKey);
          return;
        }
        payments[row.unitKey] = {
          paidAmount: Number(row.paidAmount) || 0,
          lastPaymentDate: row.lastPaymentDate || '',
          receiptNo: row.receiptNo || ''
        };
        updated++;
      });
      savePayments();
      build();
      log('TaxData', `Imported payments: ${updated} updated, ${unknown.length} unknown unit keys.`);
      return { updated, unknown };
    },

    paymentsCount: () => Object.keys(payments).length,

    /** Drop every imported payment and return to the register as built. */
    resetPayments() {
      payments = {};
      try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* storage unavailable */ }
      build();
    }
  };

  log('TaxData', `Loaded ${register.length} register units, ${Object.keys(payments).length} saved payments.`);
})();
