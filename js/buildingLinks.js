// js/buildingLinks.js
//
// Building footprint <-> register property, read from data/buildingLinks.js (BUILDING_LINKS),
// which scripts/build_data.py writes:
//   links     { "<plus code>": ["<ward>-<property>", ...] }
//   verified  plus codes whose link was checked on the ground (open_buildings/building_links.json)
//   method    how the other links were made
//
// The surveyed Built_up layer is missing and nothing in the register or the photos carries a
// coordinate, so most links are APPROXIMATE: in each ward the properties, in property-number
// order, are spread over the buildings in street order. The UI says so wherever a link is shown.
// A link is to a whole property ("5-10"): its partitions come with it.

window.BuildingLinks = (function () {
  const data = window.BUILDING_LINKS || {};
  const links = data.links || {};
  const verified = new Set(data.verified || []);
  const byProperty = {};
  Object.entries(links).forEach(([code, keys]) => keys.forEach(k => (byProperty[k] = byProperty[k] || []).push(code)));

  const propertyKey = u => `${u.wardNo}-${u.propertyNo}`;

  return {
    propertyKey,
    method: data.method || '',

    /** Property keys on a footprint. */
    forBuilding: code => (links[code] || []).slice(),

    /** Footprints of a property (unit or "<ward>-<property>"). */
    forProperty: unitOrKey => (byProperty[typeof unitOrKey === 'string' ? unitOrKey : propertyKey(unitOrKey)] || []).slice(),

    /** Register units (main unit + partitions) of every property on a footprint. */
    unitsForBuilding(code) {
      return this.forBuilding(code).flatMap(k => {
        const [ward, prop] = k.split('-');
        return window.TaxDataService.getAllByPropertyNo(ward, prop);
      });
    },

    isVerified: code => verified.has(code),
    count: () => Object.keys(links).length,
    linkedProperties: () => Object.keys(byProperty).length
  };
})();
