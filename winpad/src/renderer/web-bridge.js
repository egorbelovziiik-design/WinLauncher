'use strict';

/* web-bridge.js — мост между renderer и стендлон-сервером WinPad.exe.
   В Electron window.winpad уже создан preload-скриптом, тогда этот файл ничего не делает. */

(function () {
  if (window.winpad) return; // Electron — нативный мост уже есть

  document.documentElement.classList.add('web-mode');
  // favicon для браузерного режима
  const favicon = document.querySelector('link[rel="icon"]');
  if (favicon) favicon.href = '/icon.png';

  const jsonPost = (url, body) =>
    fetch(url, {
      method: 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then((r) => (r.ok ? r.json().catch(() => ({})) : Promise.reject(new Error(`HTTP ${r.status}`))));

  // SSE шина событий (state / play / stop-all / volume-delta / hotkeys-refreshed)
  const eventListeners = { state: [], play: [], 'stop-all': [], 'volume-delta': [], 'hotkeys-refreshed': [] };
  let source = null;
  function bus() {
    if (source) return source;
    source = new EventSource('/api/events');
    for (const name of Object.keys(eventListeners)) {
      source.addEventListener(name, (e) => {
        let data = e.data;
        try { data = JSON.parse(e.data); } catch { /* строка */ }
        for (const cb of eventListeners[name]) cb(data);
      });
    }
    return source;
  }
  const on = (name) => (cb) => {
    eventListeners[name].push(cb);
    bus();
    return () => { eventListeners[name] = eventListeners[name].filter((x) => x !== cb); };
  };

  async function uploadFiles(files) {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    const res = await fetch('/api/import', { method: 'POST', body: form });
    if (!res.ok) throw new Error('import failed');
    return res.json(); // { imported: n }
  }

  window.winpad = {
    isWeb: true,

    loadState: () => fetch('/api/state').then((r) => { if (!r.ok) throw new Error('state'); return r.json(); }),
    onStateChanged: on('state'),

    updateSettings: (patch) => jsonPost('/api/settings', patch),

    importDialog: () => new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = '.mp3,.wav,.ogg,.m4a,.flac,.aac,.opus,.webm,.wma,audio/*';
      input.addEventListener('change', async () => {
        try { resolve(await uploadFiles([...input.files])); } catch (err) { reject(err); }
      });
      input.click();
    }),
    uploadFiles,
    importPaths: () => Promise.resolve({ imported: 0 }),
    pathForFile: () => '',

    updateSound: (id, patch) => jsonPost(`/api/sounds/${encodeURIComponent(id)}/update`, patch),
    removeSound: (id) => jsonPost(`/api/sounds/${encodeURIComponent(id)}/remove`),
    getAudio: (id) => fetch(`/api/audio/${encodeURIComponent(id)}`).then(async (r) => {
      if (!r.ok) return null;
      return { data: new Uint8Array(await r.arrayBuffer()) };
    }),
    registerPlay: (id) => jsonPost(`/api/played/${encodeURIComponent(id)}`),

    clearHistory: () => jsonPost('/api/history/clear'),

    createPlaylist: (name) => jsonPost('/api/playlists/create', { name }),
    renamePlaylist: (id, name) => jsonPost('/api/playlists/rename', { id, name }),
    removePlaylist: (id) => jsonPost('/api/playlists/remove', { id }),
    setPlaylistSounds: (id, soundIds) => jsonPost('/api/playlists/setSounds', { id, soundIds }),

    addCategory: (name) => jsonPost('/api/categories/add', { name }),

    hotkeyConflicts: () => fetch('/api/hotkeys/conflicts').then((r) => r.json()),
    onPlaySound: on('play'),
    onStopAll: on('stop-all'),
    onVolumeDelta: on('volume-delta'),
    onHotkeysRefreshed: on('hotkeys-refreshed'),

    openSoundsFolder: () => jsonPost('/api/open-sounds-folder'),
    openExternal: (url) => jsonPost('/api/open-external', { url }),

    minimizeWindow: () => Promise.resolve(),
    toggleMaximizeWindow: () => Promise.resolve(false),
    closeWindow: () => jsonPost('/api/quit').catch(() => {}),
    quitApp: () => jsonPost('/api/quit').catch(() => {}),
    onMaximized: () => () => {},
  };
})();
