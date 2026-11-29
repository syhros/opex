// opex Server settings window, and the first-run welcome. window.opexServer comes from the preload.
(function () {
  const api = window.opexServer;
  const $ = (id) => document.getElementById(id);
  const welcome = new URLSearchParams(location.search).get('welcome') === '1';
  const code = (s) => {
    const c = document.createElement('code');
    c.textContent = s;
    return c;
  };
  const states = {
    running: 'Running',
    starting: 'Starting…',
    stopped: welcome ? 'Not started yet' : 'Stopped',
    'port-in-use': 'Can’t start: the port is used by another program',
    failed: 'Stopped unexpectedly (see logs)',
  };

  if (welcome) {
    document.title = 'Welcome to opex Server';
    $('title').textContent = 'Welcome to opex Server';
    $('intro').hidden = false;
    $('save').textContent = 'Start opex';
    $('openData').hidden = true;
  }

  let current = { dir: '', hasData: false };
  const same = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();
  // A different folder with no library in it, while the current one has one: move it, or start fresh?
  function showFolder(dir, hasData) {
    $('found').hidden = !hasData;
    $('moveChoice').hidden = welcome || hasData || !dir || !current.hasData || same(dir, current.dir);
  }
  async function checkFolder() {
    const dir = $('dataDir').value.trim();
    const r = dir ? await api.checkFolder(dir) : { hasData: false };
    showFolder(dir, r.hasData);
  }
  const gb = (n) => (n / 1024 ** 3).toFixed(1) + ' GB';

  // fields: also fill the form (first load and after saving); otherwise only the status refreshes,
  // so a change being typed isn't overwritten.
  async function load(fields) {
    const r = await api.get();
    if (!r) return;
    if (fields) {
      $('port').value = r.settings.port;
      $('portEcho').textContent = r.settings.port;
      $('allowNetwork').checked = r.settings.allowNetwork;
      $('startAtLogin').checked = r.startAtLogin;
      $('dataDir').value = r.dataDir;
      current = { dir: r.dataDir, hasData: r.hasData };
      showFolder(r.dataDir, r.hasData);
    }
    const moving = r.move && !r.move.error;
    const parts = [document.createTextNode(moving ? 'Moving the data folder…' : states[r.state] || r.state)];
    if (moving && r.move.totalBytes) parts.push(document.createElement('br'), document.createTextNode(gb(r.move.copiedBytes) + ' of ' + gb(r.move.totalBytes) + ' copied'));
    if (r.state === 'running') {
      parts.push(document.createElement('br'), document.createTextNode('This PC: '), code(r.url));
      if (r.settings.allowNetwork && r.lan.length) parts.push(document.createElement('br'), document.createTextNode('Your network: '), code(r.lan[0]));
    }
    $('status').replaceChildren(...parts);
    $('data').textContent = 'Version ' + r.version + '.';
  }

  $('port').addEventListener('input', () => ($('portEcho').textContent = $('port').value || '…'));
  $('dataDir').addEventListener('change', () => void checkFolder());
  $('pick').addEventListener('click', async () => {
    const r = await api.pickFolder();
    if (!r) return;
    $('dataDir').value = r.dir;
    showFolder(r.dir, r.hasData);
  });

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const moving = !$('moveChoice').hidden && $('moveYes').checked;
    if (moving) {
      $('saved').textContent = 'Moving your library: this can take a few minutes.';
      $('saved').classList.remove('err');
      $('save').disabled = true;
    }
    try {
      await api.save({
        port: Number($('port').value),
        allowNetwork: $('allowNetwork').checked,
        startAtLogin: $('startAtLogin').checked,
        dataDir: $('dataDir').value.trim(),
        moveData: !$('moveChoice').hidden && $('moveYes').checked,
      });
      if (welcome) {
        window.close();
        return;
      }
      $('saved').textContent = 'Saved. opex restarts if needed.';
      $('saved').classList.remove('err');
      setTimeout(() => load(true), 1500);
    } catch (err) {
      $('saved').textContent = String(err && err.message ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      $('saved').classList.add('err');
    } finally {
      $('save').disabled = false;
    }
  });
  $('openData').addEventListener('click', () => api.openData());
  load(true);
  setInterval(() => load(false), 2000);
})();
