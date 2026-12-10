// js/router.js
//
// Hash router: #/dashboard, #/map, #/tax-records, #/reports.
// Each page module registers itself with Router.register(route, render); the router
// shows the matching <section id="sec-ROUTE"> and calls render(params), where params are
// the URLSearchParams after '?' (e.g. #/tax-records?ward=5).

window.Router = (function () {
  const pages = {};
  const DEFAULT_ROUTE = 'dashboard';

  function current() {
    const [route, query] = (window.location.hash || '').replace(/^#\/?/, '').split('?');
    return { route: pages[route] ? route : DEFAULT_ROUTE, params: new URLSearchParams(query || '') };
  }

  function show() {
    const { route, params } = current();
    document.querySelectorAll('[data-route]').forEach(a => {
      a.classList.toggle('active', a.dataset.route === route);
      if (a.dataset.route === route) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    document.querySelectorAll('.page-section').forEach(s => s.classList.toggle('active-section', s.id === `sec-${route}`));
    try {
      pages[route](params);
    } catch (err) {
      log.error('Router', `Rendering "${route}" failed:`, err);
    }
  }

  return {
    /** render(params) is called every time the route is opened. */
    register(route, render) { pages[route] = render; },
    start() {
      window.addEventListener('hashchange', show);
      show();
    }
  };
})();
