'use strict';

const { app, BrowserWindow, ipcMain, dialog, globalShortcut, Menu, Tray,
        shell, session, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const isDev = process.argv.includes('--dev');
const APP_NAME = 'WinPad';
app.setName(APP_NAME);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------
const userData = () => app.getPath('userData');
const soundsDir = () => path.join(userData(), 'sounds');
const dataFile = () => path.join(userData(), 'winpad-data.json');

const DEFAULT_SETTINGS = {
  masterVolume: 85,
  micMixEnabled: false,
  micGain: 80,
  outputDeviceId: 'default',
  alwaysOnTop: false,
  autoStart: false,
  closeToTray: true,
  hotkeysEnabled: true,
  stopAllHotkey: 'CommandOrControl+Shift+Backspace',
  volumeUpHotkey: 'CommandOrControl+Shift+Up',
  volumeDownHotkey: 'CommandOrControl+Shift+Down',
  accent: '#55ff88',
};

const DEFAULT_SOUNDS = [
  { id: 'default-airhorn', file: 'airhorn.wav', name: 'Air Horn', category: 'Эффекты', color: '#ff6b6b', hotkey: 'CommandOrControl+Alt+1' },
  { id: 'default-rimshot', file: 'rimshot.wav', name: 'Римшот', category: 'Эффекты', color: '#ffd166', hotkey: 'CommandOrControl+Alt+2' },
  { id: 'default-applause', file: 'applause.wav', name: 'Аплодисменты', category: 'Эффекты', color: '#ffd166' },
  { id: 'default-boo', file: 'boo.wav', name: 'Бууу', category: 'Эмоции', color: '#6cdef2', hotkey: 'CommandOrControl+Alt+4' },
  { id: 'default-sad-trombone', file: 'sad-trombone.wav', name: 'Грустный тромбон', category: 'Музыка', color: '#bc9aff', hotkey: 'CommandOrControl+Alt+5' },
  { id: 'default-coin', file: 'coin.wav', name: 'Монетка', category: 'Эффекты', color: '#ffd166', hotkey: 'CommandOrControl+Alt+6' },
  { id: 'default-record-scratch', file: 'record-scratch.wav', name: 'Скрип пластинки', category: 'Эффекты', color: '#f6b4d1', hotkey: 'CommandOrControl+Alt+7' },
  { id: 'default-violin', file: 'violin.wav', name: 'Грустная скрипка', category: 'Музыка', color: '#bc9aff' },
  { id: 'default-drumroll', file: 'drumroll.wav', name: 'Барабанная дробь', category: 'Эффекты', color: '#ff876a' },
  { id: 'default-crickets', file: 'crickets.wav', name: 'Сверчки (мёртвая тишина)', category: 'Атмосфера', color: '#65c9c1' },
  { id: 'default-wow', file: 'wow.wav', name: 'Ооооу!', category: 'Эмоции', color: '#6cdef2' },
  { id: 'default-bruh', file: 'bruh.wav', name: 'Bruh', category: 'Мемы', color: '#55ff88', hotkey: 'CommandOrControl+Alt+8' },
];

let store = null;

function loadStore() {
  if (store) return store;
  let loaded = null;
  try {
    loaded = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
  } catch {
    loaded = null;
  }
  if (!loaded) {
    loaded = { settings: { ...DEFAULT_SETTINGS }, sounds: [], playlists: [], history: [], customCategories: [], seeded: false };
  }
  loaded.settings = { ...DEFAULT_SETTINGS, ...(loaded.settings || {}) };
  loaded.sounds = Array.isArray(loaded.sounds) ? loaded.sounds : [];
  loaded.playlists = Array.isArray(loaded.playlists) ? loaded.playlists : [];
  loaded.history = Array.isArray(loaded.history) ? loaded.history : [];
  loaded.customCategories = Array.isArray(loaded.customCategories) ? loaded.customCategories : [];
  store = loaded;
  if (!store.seeded) seedDefaults();
  return store;
}

function saveStore() {
  fs.mkdirSync(userData(), { recursive: true });
  const tmp = dataFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, dataFile());
}

function seedDefaults() {
  fs.mkdirSync(soundsDir(), { recursive: true });
  const bundled = path.join(__dirname, '..', 'assets', 'default-sounds');
  for (const def of DEFAULT_SOUNDS) {
    const src = path.join(bundled, def.file);
    const dest = path.join(soundsDir(), def.file);
    try {
      if (fs.existsSync(src) && !fs.existsSync(dest)) fs.copyFileSync(src, dest);
    } catch (err) {
      console.error('seed copy failed', def.file, err);
    }
    store.sounds.push({
      id: def.id,
      name: def.name,
      category: def.category,
      color: def.color || '#55ff88',
      hotkey: def.hotkey || '',
      file: dest,
      isDefault: true,
      favorite: false,
      plays: 0,
      volume: 100,
      trimStart: 0,
      trimEnd: 0,
      fadeIn: 0,
      fadeOut: 0,
      createdAt: Date.now(),
    });
  }
  store.customCategories = [...new Set([...store.customCategories, 'Эффекты', 'Эмоции', 'Музыка', 'Атмосфера', 'Мемы'])];
  store.seeded = true;
  saveStore();
}

const publicSound = (s) => ({
  id: s.id, name: s.name, category: s.category, color: s.color, hotkey: s.hotkey,
  favorite: !!s.favorite, plays: s.plays || 0, volume: s.volume ?? 100,
  trimStart: s.trimStart || 0, trimEnd: s.trimEnd || 0,
  fadeIn: s.fadeIn || 0, fadeOut: s.fadeOut || 0,
  createdAt: s.createdAt || 0, isDefault: !!s.isDefault,
  missing: !s.file || !fs.existsSync(s.file),
});

function stateSnapshot() {
  const s = loadStore();
  const categories = [...new Set([
    ...s.customCategories,
    ...s.sounds.map((x) => x.category).filter(Boolean),
  ])].sort((a, b) => a.localeCompare(b, 'ru'));
  return {
    settings: s.settings,
    sounds: s.sounds.map(publicSound),
    playlists: s.playlists,
    history: s.history,
    categories,
    soundsDir: soundsDir(),
  };
}

// ---------------------------------------------------------------------------
// Audio import
// ---------------------------------------------------------------------------
const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.opus', '.webm', '.wma'];

function importFiles(filePaths) {
  const s = loadStore();
  fs.mkdirSync(soundsDir(), { recursive: true });
  const imported = [];
  for (const src of filePaths) {
    try {
      const ext = path.extname(src).toLowerCase();
      if (!AUDIO_EXTENSIONS.includes(ext)) continue;
      const id = crypto.randomUUID();
      const base = path.basename(src, path.extname(src)).slice(0, 80) || 'Звук';
      const dest = path.join(soundsDir(), `${id}${ext}`);
      fs.copyFileSync(src, dest);
      const sound = {
        id, name: base, category: 'Мои', color: '#55ff88', hotkey: '',
        file: dest, isDefault: false, favorite: false, plays: 0,
        volume: 100, trimStart: 0, trimEnd: 0, fadeIn: 0, fadeOut: 0,
        createdAt: Date.now(),
      };
      s.sounds.push(sound);
      imported.push(sound);
    } catch (err) {
      console.error('import failed', src, err);
    }
  }
  if (!s.customCategories.includes('Мои') && imported.length) s.customCategories.push('Мои');
  saveStore();
  refreshHotkeys();
  broadcastState();
  return imported.map(publicSound);
}

// ---------------------------------------------------------------------------
// Main window
// ---------------------------------------------------------------------------
let win = null;
let tray = null;
let appQuitting = false;
let hotkeyConflicts = [];

function createWindow() {
  const s = loadStore();
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 660,
    frame: false,
    backgroundColor: '#0d1117',
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    show: false,
    alwaysOnTop: !!s.settings.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => win.webContents.send('winpad:maximized', true));
  win.on('unmaximize', () => win.webContents.send('winpad:maximized', false));
  win.on('close', (event) => {
    const settings = loadStore().settings;
    if (!appQuitting && settings.closeToTray) {
      event.preventDefault();
      win.hide();
    } else {
      appQuitting = true;
    }
  });
}

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function broadcastState() {
  send('winpad:state-changed', stateSnapshot());
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------
function refreshTrayMenu() {
  if (!tray) return;
  const s = loadStore();
  const favorites = s.sounds.filter((x) => x.favorite).slice(0, 12);
  const template = [
    { label: 'Открыть WinPad', click: () => { win?.show(); win?.focus(); } },
    { label: 'Остановить все звуки', accelerator: '', click: () => send('winpad:stop-all') },
    { type: 'separator' },
  ];
  if (favorites.length) {
    template.push({ label: 'Избранное', enabled: false });
    for (const fav of favorites) {
      template.push({
        label: `  ▶  ${fav.name}${fav.hotkey ? `   (${fav.hotkey.replace(/CommandOrControl/gi, 'Ctrl')})` : ''}`,
        click: () => send('winpad:play', fav.id),
      });
    }
    template.push({ type: 'separator' });
  }
  template.push(
    { label: 'Всего звуков: ' + s.sounds.length, enabled: false },
    { type: 'separator' },
    { label: 'Выход', click: () => { appQuitting = true; app.quit(); } },
  );
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  try {
    const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
    const image = nativeImage.createFromPath(iconPath);
    tray = new Tray(image.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png')).resize({ width: 16, height: 16 }) : image);
    tray.setToolTip('WinPad — звуковой пульт');
    tray.on('click', () => { win?.isVisible() ? win.hide() : (win?.show(), win?.focus()); });
    refreshTrayMenu();
  } catch (err) {
    console.error('tray init failed', err);
  }
}

// ---------------------------------------------------------------------------
// Global hotkeys (working while the game / Discord is focused)
// ---------------------------------------------------------------------------
function refreshHotkeys() {
  globalShortcut.unregisterAll();
  hotkeyConflicts = [];
  const s = loadStore();
  if (!s.settings.hotkeysEnabled) {
    send('winpad:hotkeys-refreshed', { conflicts: hotkeyConflicts, enabled: false });
    return;
  }
  const used = new Set();
  const tryRegister = (accelerator, action, owner) => {
    if (!accelerator) return;
    const key = accelerator.toLowerCase();
    if (used.has(key)) { hotkeyConflicts.push({ owner, accelerator, error: 'duplicate' }); return; }
    used.add(key);
    try {
      const ok = globalShortcut.register(accelerator, action);
      if (!ok) hotkeyConflicts.push({ owner, accelerator, error: 'unavailable' });
    } catch (err) {
      hotkeyConflicts.push({ owner, accelerator, error: String(err && err.message || err) });
    }
  };

  for (const sound of s.sounds) {
    if (!sound.hotkey) continue;
    tryRegister(sound.hotkey, () => send('winpad:play', sound.id), sound.name);
  }
  tryRegister(s.settings.stopAllHotkey, () => send('winpad:stop-all'), 'Остановить всё');
  tryRegister(s.settings.volumeUpHotkey, () => send('winpad:volume-delta', 0.1), 'Громкость +');
  tryRegister(s.settings.volumeDownHotkey, () => send('winpad:volume-delta', -0.1), 'Громкость −');

  send('winpad:hotkeys-refreshed', { conflicts: hotkeyConflicts, enabled: true });
}

// ---------------------------------------------------------------------------
// Permissions (microphone for passthrough, speaker selection for routing)
// ---------------------------------------------------------------------------
function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'speaker-selection', 'audioOutput', 'midi']);
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function registerIpc() {
  ipcMain.handle('state:load', () => { refreshHotkeys(); return stateSnapshot(); });

  ipcMain.handle('settings:update', (_e, patch) => {
    const s = loadStore();
    const next = { ...s.settings, ...patch };
    s.settings = next;
    saveStore();
    if (win) {
      win.setAlwaysOnTop(!!next.alwaysOnTop);
    }
    try {
      app.setLoginItemSettings({ openAtLogin: !!next.autoStart });
    } catch (err) { console.error('autostart', err); }
    refreshHotkeys();
    refreshTrayMenu();
    broadcastState();
    return next;
  });

  ipcMain.handle('sound:import-dialog', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Добавить звуки в WinPad',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Аудиофайлы', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus', 'webm', 'wma'] },
        { name: 'Все файлы', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return { imported: 0 };
    return { imported: importFiles(result.filePaths).length };
  });

  ipcMain.handle('sound:import-paths', (_e, paths) => {
    if (!Array.isArray(paths)) return { imported: 0 };
    return { imported: importFiles(paths).length };
  });

  ipcMain.handle('sound:update', (_e, id, patch) => {
    const s = loadStore();
    const sound = s.sounds.find((x) => x.id === id);
    if (!sound) return null;
    const allowed = ['name', 'category', 'color', 'hotkey', 'volume', 'trimStart', 'trimEnd', 'fadeIn', 'fadeOut', 'favorite'];
    for (const key of allowed) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, key)) sound[key] = patch[key];
    }
    if (typeof sound.name === 'string') sound.name = sound.name.trim().slice(0, 80) || sound.name;
    if (typeof sound.category === 'string') sound.category = sound.category.trim().slice(0, 40) || 'Без категории';
    if (!s.customCategories.includes(sound.category)) s.customCategories.push(sound.category);
    saveStore();
    refreshHotkeys();
    refreshTrayMenu();
    broadcastState();
    return publicSound(sound);
  });

  ipcMain.handle('sound:remove', (_e, id) => {
    const s = loadStore();
    const index = s.sounds.findIndex((x) => x.id === id);
    if (index === -1) return false;
    const [sound] = s.sounds.splice(index, 1);
    try {
      if (sound.file && sound.file.startsWith(soundsDir()) && fs.existsSync(sound.file)) fs.unlinkSync(sound.file);
    } catch (err) { console.error('remove file', err); }
    for (const playlist of s.playlists) {
      playlist.soundIds = playlist.soundIds.filter((x) => x !== id);
    }
    s.history = s.history.filter((h) => h.id !== id);
    saveStore();
    refreshHotkeys();
    refreshTrayMenu();
    broadcastState();
    return true;
  });

  ipcMain.handle('sound:getAudio', (_e, id) => {
    const s = loadStore();
    const sound = s.sounds.find((x) => x.id === id);
    if (!sound || !sound.file) return null;
    try {
      return { data: fs.readFileSync(sound.file), name: sound.name };
    } catch (err) {
      console.error('getAudio', err);
      return null;
    }
  });

  ipcMain.handle('sound:played', (_e, id) => {
    const s = loadStore();
    const sound = s.sounds.find((x) => x.id === id);
    if (!sound) return null;
    sound.plays = (sound.plays || 0) + 1;
    s.history.unshift({ id, at: Date.now() });
    if (s.history.length > 60) s.history.length = 60;
    saveStore();
    broadcastState();
    return { plays: sound.plays };
  });

  ipcMain.handle('history:clear', () => {
    const s = loadStore();
    s.history = [];
    saveStore();
    broadcastState();
    return true;
  });

  ipcMain.handle('playlist:create', (_e, name) => {
    const s = loadStore();
    const playlist = { id: crypto.randomUUID(), name: String(name || 'Новый плейлист').trim().slice(0, 48) || 'Новый плейлист', soundIds: [] };
    s.playlists.push(playlist);
    saveStore();
    broadcastState();
    return playlist;
  });

  ipcMain.handle('playlist:rename', (_e, id, name) => {
    const s = loadStore();
    const playlist = s.playlists.find((p) => p.id === id);
    if (playlist) { playlist.name = String(name || '').trim().slice(0, 48) || playlist.name; saveStore(); broadcastState(); }
    return playlist || null;
  });

  ipcMain.handle('playlist:remove', (_e, id) => {
    const s = loadStore();
    s.playlists = s.playlists.filter((p) => p.id !== id);
    saveStore();
    broadcastState();
    return true;
  });

  ipcMain.handle('playlist:setSounds', (_e, id, soundIds) => {
    const s = loadStore();
    const playlist = s.playlists.find((p) => p.id === id);
    if (playlist) {
      playlist.soundIds = Array.isArray(soundIds) ? [...new Set(soundIds)] : [];
      saveStore();
      broadcastState();
    }
    return playlist || null;
  });

  ipcMain.handle('category:add', (_e, name) => {
    const s = loadStore();
    const trimmed = String(name || '').trim().slice(0, 40);
    if (trimmed && !s.customCategories.includes(trimmed)) {
      s.customCategories.push(trimmed);
      saveStore();
      broadcastState();
    }
    return stateSnapshot().categories;
  });

  ipcMain.handle('hotkeys:conflicts', () => ({ conflicts: hotkeyConflicts }));

  ipcMain.handle('app:openSoundsFolder', () => shell.openPath(soundsDir()));
  ipcMain.handle('app:openExternal', (_e, url) => {
    const allowed = ['https://vb-audio.com/Cable/', 'https://discord.com/download'];
    if (allowed.includes(url)) return shell.openExternal(url);
    return false;
  });

  ipcMain.handle('window:minimize', () => win?.minimize());
  ipcMain.handle('window:toggleMaximize', () => {
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
    return win.isMaximized();
  });
  ipcMain.handle('window:close', () => win?.close());
  ipcMain.handle('app:quit', () => { appQuitting = true; app.quit(); });
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
app.on('second-instance', () => {
  if (win) { win.show(); win.focus(); }
});

app.whenReady().then(() => {
  setupPermissions();
  registerIpc();
  loadStore();
  createWindow();
  createTray();
  refreshHotkeys();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else win?.show();
  });
});

app.on('window-all-closed', () => {
  // Keep running in tray on Windows; quit only when user chose Выход.
  if (process.platform !== 'win32' && !tray) app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});
