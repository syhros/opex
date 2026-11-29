// Connect / settings page for the opex desktop app. window.opexDesktop comes from the preload.
(function () {
  const q = new URLSearchParams(location.search);
  const state = q.get('state') || 'connecting';
  const api = window.opexDesktop;
  const $ = (id) => document.getElementById(id);
  const status = $('status');
  const form = $('settings');

  function text(el, parts) {
    el.replaceChildren(...parts.map((p) => (typeof p === 'string' ? document.createTextNode(p) : p)));
  }
  function code(s) {
    const c = document.createElement('code');
    c.textContent = s;
    return c;
  }
  function spinner() {
    const s = document.createElement('span');
    s.className = 'spin';
    return s;
  }

  const url = q.get('url') || '';
  if (state === 'settings') {
    document.body.classList.add('settings');
    status.hidden = true;
    $('actions').hidden = true;
    form.hidden = false;
  } else if (state === 'connecting') {
    text(status, [spinner(), 'Connecting to ', code(url), '…']);
    $('actions').hidden = true;
  } else if (state === 'starting') {
    text(status, [spinner(), 'Starting the opex server at ', code(url), '…']);
    $('actions').hidden = true;
  } else {
    const detail = q.get('detail');
    text(status, ['Can’t reach opex at ', code(url), '. Is the server running?', ...(detail ? [document.createElement('br'), detail] : [])]);
  }

  $('retry').addEventListener('click', () => api.retry());
  $('toggle-settings').addEventListener('click', () => {
    form.hidden = !form.hidden;
  });

  const fields = ['serverUrl', 'mpvPath'];
  const checks = ['startServer', 'closeToTray', 'audioPassthrough', 'startAtLogin'];
  api.getConfig().then((r) => {
    if (!r) return;
    for (const f of fields) $(f).value = r.config[f] || '';
    for (const c of checks) $(c).checked = c === 'startAtLogin' ? r.loginItem : !!r.config[c];
    $('mpvFound').textContent = r.mpv ? 'Using ' + r.mpv : 'mpv.exe not found: playback needs it.';
    if (!r.mpv) $('mpvFound').classList.add('err');
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const patch = {};
    for (const f of fields) patch[f] = $(f).value;
    for (const c of checks) patch[c] = $(c).checked;
    try {
      await api.saveConfig(patch);
      $('saved').textContent = 'Saved.';
      $('saved').classList.remove('err');
      if (state !== 'settings') api.retry();
    } catch (err) {
      $('saved').textContent = String(err && err.message ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      $('saved').classList.add('err');
    }
  });
})();
