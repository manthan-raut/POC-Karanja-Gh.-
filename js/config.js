// js/config.js
//
// Everything that is specific to one council lives here, so the modules in js/ stay
// generic. To reuse the portal for another council, change this file and the paths
// in scripts/build_data.py, then rebuild data/.

window.APP_CONFIG = Object.freeze({
  shortName: 'Karanja (Gh.)',
  councilName: 'Karanja (Gh.) Nagar Panchayat',
  councilNameMr: 'नगर पंचायत कारंजा (घा.)',
  district: 'Wardha',
  districtMr: 'वर्धा',
  taluka: 'Karanja',

  // Approximate town centre; replaced by the footprint extent once shapefiles are supplied
  center: [78.4095, 21.1665],
  zoom: 14.5,

  // Media folders, relative to app.html. Photo paths in the data already include
  // the ward sub-folder (e.g. "WARD-1/1-106-A.jpg").
  media: {
    photos: 'RESIZED PHOTO KARANJA GHA/',
    plans: 'JPG/'
  },

  // Demo login (POC only - replace with real authentication before going live)
  demoUser: { email: 'admin@gmail.com', password: '112233' },
  sessionKey: 'karanja_portal_session',
  paymentsStorageKey: 'karanja_payments_v1',

  logPrefix: '[Karanja GIS]'
});
