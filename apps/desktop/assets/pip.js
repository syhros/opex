// The pop-out player's buttons. window.opexPip comes from the preload.
(function () {
  const api = window.opexPip;
  const $ = (id) => document.getElementById(id);
  if (!api) return;
  $('toggle').addEventListener('click', () => api.action('toggle'));
  $('back').addEventListener('click', () => api.action('back'));
  $('close').addEventListener('click', () => api.action('close'));
  api.onState((s) => {
    $('title').textContent = s.title || '';
    document.title = s.title ? `${s.title} · opex` : 'opex';
    document.body.classList.toggle('paused', !s.playing);
    document.body.classList.toggle('hover', !!s.hover);
    $('toggle').setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
  });
})();
