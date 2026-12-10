// js/mediaViewer.js
//
// Full-screen viewer for the photos and plans of ONE unit (markup: #photo-lightbox-modal
// in app.html). Zoom with the slider, +/- buttons, mouse wheel or double-click; drag to
// pan when zoomed; ← / → change image; Esc closes.
//
//   openMediaViewer({ photos: [], plans: [], mode: 'photos' | 'plans', index, caption })
//   openUnitMedia(propertyId, mode, index)   - same, looked up from the register

(function () {
  const ZOOM_MIN = 1, ZOOM_MAX = 6;
  const view = { zoom: 1, x: 0, y: 0 };
  let gallery = { photos: [], plans: [], mode: 'photos', index: 0, caption: '' };
  const $ = id => document.getElementById(id);

  function applyTransform() {
    const img = $('photo-lightbox-img'), wrap = $('photo-lightbox-img-wrap');
    if (!img || !wrap) return;
    // Keep the image inside the frame while panning
    const maxX = Math.max(0, (img.offsetWidth * view.zoom - wrap.clientWidth) / 2);
    const maxY = Math.max(0, (img.offsetHeight * view.zoom - wrap.clientHeight) / 2);
    view.x = Math.max(-maxX, Math.min(maxX, view.x));
    view.y = Math.max(-maxY, Math.min(maxY, view.y));
    img.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
    wrap.classList.toggle('is-zoomed', view.zoom > 1);
    $('lightbox-zoom-slider').value = view.zoom;
    $('lightbox-zoom-val').textContent = `${Math.round(view.zoom * 100)}%`;
  }

  function setZoom(value) {
    const z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number(value) || 1));
    view.x *= z / view.zoom;   // keep the same spot centred
    view.y *= z / view.zoom;
    view.zoom = z;
    if (z === 1) view.x = view.y = 0;
    applyTransform();
  }

  const label = (mode, file, i) => (mode === 'plans' ? `Plan ${i + 1}` : photoLabel(file));

  function render() {
    const items = gallery[gallery.mode];
    if (!items.length) return;
    gallery.index = (gallery.index + items.length) % items.length;
    const file = items[gallery.index];
    const url = mediaUrl(gallery.mode, file);
    const name = label(gallery.mode, file, gallery.index);

    const img = $('photo-lightbox-img');
    img.classList.toggle('is-plan', gallery.mode === 'plans');
    img.onload = applyTransform;
    img.src = url;
    img.alt = `${gallery.caption} - ${name}`;
    view.zoom = 1; view.x = view.y = 0;
    applyTransform();

    $('photo-lightbox-caption').textContent = `${gallery.caption} — ${name}`;
    $('photo-lightbox-meta').textContent = file;
    $('lb-counter-current').textContent = gallery.index + 1;
    $('lb-counter-total').textContent = items.length;
    $('lightbox-footer-count').textContent = `${gallery.index + 1} of ${items.length}`;

    $('lightbox-mode-switcher').style.display = gallery.photos.length && gallery.plans.length ? 'flex' : 'none';
    $('lb-photos-count').textContent = gallery.photos.length;
    $('lb-plans-count').textContent = gallery.plans.length;
    $('btn-lb-mode-photos').classList.toggle('active', gallery.mode === 'photos');
    $('btn-lb-mode-plans').classList.toggle('active', gallery.mode === 'plans');

    const canCycle = items.length > 1;
    ['btn-lightbox-nav-prev', 'btn-lightbox-nav-next'].forEach(id => { $(id).style.display = canCycle ? 'flex' : 'none'; });
    ['btn-lb-prev-foot', 'btn-lb-next-foot'].forEach(id => { $(id).disabled = !canCycle; });

    $('btn-lightbox-download').onclick = () => {
      const a = document.createElement('a');
      a.href = url;
      a.download = file.split('/').pop();
      a.click();
    };

    // Thumbnails of every photo and plan of this unit (DOM APIs - no HTML injection)
    const strip = $('lightbox-thumbs-strip');
    const all = [...gallery.photos.map((f, i) => ['photos', f, i]), ...gallery.plans.map((f, i) => ['plans', f, i])];
    strip.style.display = all.length > 1 ? 'flex' : 'none';
    strip.replaceChildren(...all.map(([mode, f, i]) => {
      const item = document.createElement('div');
      item.className = 'lightbox-thumb-item' + (mode === gallery.mode && i === gallery.index ? ' active' : '');
      item.title = f;
      item.onclick = () => { gallery.mode = mode; gallery.index = i; render(); };
      const thumb = document.createElement('img');
      thumb.src = mediaUrl(mode, f);
      thumb.alt = '';
      thumb.loading = 'lazy';
      const badge = document.createElement('span');
      badge.className = 'lightbox-thumb-badge';
      badge.textContent = label(mode, f, i);
      item.append(thumb, badge);
      return item;
    }));
  }

  function step(delta) { gallery.index += delta; render(); }
  function close() { $('photo-lightbox-modal').classList.remove('active'); }
  const isOpen = () => $('photo-lightbox-modal').classList.contains('active');

  window.openMediaViewer = function (opts) {
    const photos = (opts.photos || []).filter(Boolean);
    const plans = (opts.plans || []).filter(Boolean);
    if (!photos.length && !plans.length) return;
    let mode = opts.mode === 'plans' && plans.length ? 'plans' : 'photos';
    if (mode === 'photos' && !photos.length) mode = 'plans';
    gallery = { photos, plans, mode, index: opts.index || 0, caption: opts.caption || '' };
    render();
    $('photo-lightbox-modal').classList.add('active');
  };

  window.openUnitMedia = function (propertyId, mode, index) {
    const u = window.TaxDataService.getByPropertyId(propertyId);
    if (u) window.openMediaViewer({ photos: u.photos, plans: u.plans, mode, index, caption: unitTitle(u) });
  };

  document.addEventListener('DOMContentLoaded', () => {
    const modal = $('photo-lightbox-modal');
    if (!modal) return;

    // Toolbar / navigation buttons (markup uses data-lb attributes instead of inline JS)
    modal.addEventListener('click', e => {
      if (e.target === modal) return close();
      const btn = e.target.closest('[data-lb]');
      if (!btn) return;
      const action = btn.dataset.lb;
      if (action === 'close') close();
      else if (action === 'prev') step(-1);
      else if (action === 'next') step(1);
      else if (action === 'zoom-in') setZoom(view.zoom + 0.25);
      else if (action === 'zoom-out') setZoom(view.zoom - 0.25);
      else if (action === 'zoom-reset') setZoom(1);
      else if (action === 'mode-photos' || action === 'mode-plans') {
        const mode = action.slice(5);
        if (gallery[mode].length) { gallery.mode = mode; gallery.index = 0; render(); }
      }
    });
    $('lightbox-zoom-slider').addEventListener('input', e => setZoom(parseFloat(e.target.value)));

    // Wheel / double-click zoom and drag-to-pan
    const wrap = $('photo-lightbox-img-wrap');
    wrap.addEventListener('wheel', e => {
      e.preventDefault();
      setZoom(view.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    }, { passive: false });
    wrap.addEventListener('dblclick', e => {
      if (!e.target.closest('button')) setZoom(view.zoom > 1 ? 1 : 2.5);
    });
    let drag = null;
    wrap.addEventListener('pointerdown', e => {
      if (view.zoom <= 1 || e.target.closest('button')) return;
      drag = { x: e.clientX - view.x, y: e.clientY - view.y };
      wrap.setPointerCapture(e.pointerId);
      wrap.classList.add('is-dragging');
    });
    wrap.addEventListener('pointermove', e => {
      if (!drag) return;
      view.x = e.clientX - drag.x;
      view.y = e.clientY - drag.y;
      applyTransform();
    });
    const endDrag = () => { drag = null; wrap.classList.remove('is-dragging'); };
    wrap.addEventListener('pointerup', endDrag);
    wrap.addEventListener('pointercancel', endDrag);

    document.addEventListener('keydown', e => {
      if (!isOpen()) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    });
  });
})();
