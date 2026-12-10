// js/sidebar.js
//
// Header "Modules" dropdown (used on narrow screens instead of the centre nav).

function initHeaderMenu() {
  const btn = document.getElementById('btn-header-modules');
  const menu = document.getElementById('header-modules-menu');
  if (!btn || !menu) return;

  btn.addEventListener('click', e => {
    e.stopPropagation();
    menu.classList.toggle('hidden');
  });
  document.addEventListener('click', e => {
    if (!btn.contains(e.target) && !menu.contains(e.target)) menu.classList.add('hidden');
  });
  menu.querySelectorAll('a').forEach(a => a.addEventListener('click', () => menu.classList.add('hidden')));
}
