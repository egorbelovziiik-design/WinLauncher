// WinPad — standalone build: local web app inside WinPad.exe.
// Serves the same UI the Electron build uses, keeps the library on disk and
// registers Win32 global hotkeys so sounds fire while Discord/games are focused.

import { EMBEDDED } from './embedded';
import { HotkeyManager } from './hotkeys';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const IS_WIN = process.platform === 'win32';
const VERSION = '1.0.0';
const BASE_PORT = 18723;
const MAX_PORT = BASE_PORT + 8;

const dataDir = IS_WIN
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'WinPad')
  : path.join(os.homedir(), '.winpad');
const soundsDir = path.join(dataDir, 'sounds');
const dataFile = path.join(dataDir, 'winpad-data.json');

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

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.opus', '.webm', '.wma']);
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.flac': 'audio/flac', '.aac': 'audio/aac', '.opus': 'audio/opus', '.webm': 'audio/webm', '.wma': 'audio/x-ms-wma',
};

// ── Store ───────────────────────────────────────────────────────
let store: any = null;

function defaultsFromEmbedded() {
  for (const def of DEFAULT_SOUNDS) {
    const key = `assets/default-sounds/${def.file}`;
    const b64 = EMBEDDED[key];
    if (!b64) continue;
    const dest = path.join(soundsDir, def.file);
    try {
      if (!fs.existsSync(dest)) fs.writeFileSync(dest, Buffer.from(b64, 'base64'));
    } catch (err) { console.error('seed copy failed', def.file, err); }
    store.sounds.push({
      id: def.id, name: def.name, category: def.category, color: def.color || '#55ff88',
      hotkey: def.hotkey || '', file: dest, isDefault: true, favorite: false, plays: 0,
      volume: 100, trimStart: 0, trimEnd: 0, fadeIn: 0, fadeOut: 0, createdAt: Date.now(),
    });
  }
  store.customCategories = [...new Set([...store.customCategories, 'Эффекты', 'Эмоции', 'Музыка', 'Атмосфера', 'Мемы'])];
  store.seeded = true;
  saveStore();
}

function loadStore() {
  if (store) return store;
  let loaded: any = null;
  try { loaded = JSON.parse(fs.readFileSync(dataFile, 'utf8')); } catch { loaded = null; }
  if (!loaded) loaded = { settings: {}, sounds: [], playlists: [], history: [], customCategories: [], seeded: false };
  loaded.settings = { ...DEFAULT_SETTINGS, ...(loaded.settings || {}) };
  for (const key of ['sounds', 'playlists', 'history', 'customCategories']) {
    if (!Array.isArray(loaded[key])) loaded[key] = [];
  }
  store = loaded;
  fs.mkdirSync(soundsDir, { recursive: true });
  if (!store.seeded) defaultsFromEmbedded();
  return store;
}

function saveStore() {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = dataFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, dataFile);
}

const publicSound = (s: any) => ({
  id: s.id, name: s.name, category: s.category, color: s.color, hotkey: s.hotkey,
  favorite: !!s.favorite, plays: s.plays || 0, volume: s.volume ?? 100,
  trimStart: s.trimStart || 0, trimEnd: s.trimEnd || 0,
  fadeIn: s.fadeIn || 0, fadeOut: s.fadeOut || 0,
  createdAt: s.createdAt || 0, isDefault: !!s.isDefault,
  missing: !s.file || !fs.existsSync(s.file),
});

function stateSnapshot() {
  const s = loadStore();
  const categories = [...new Set([...s.customCategories, ...s.sounds.map((x: any) => x.category).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'ru'));
  return {
    settings: s.settings,
    sounds: s.sounds.map(publicSound),
    playlists: s.playlists,
    history: s.history,
    categories,
    soundsDir,
  };
}

// ── SSE clients ─────────────────────────────────────────────────
const sseClients = new Set<ReadableStreamDefaultController>();

function sseSend(controller: ReadableStreamDefaultController, event: string, data: any) {
  try {
    controller.enqueue(`event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
  } catch { sseClients.delete(controller); }
}

function broadcast(event: string, data: any) {
  for (const controller of [...sseClients]) sseSend(controller, event, data);
}

function broadcastState() { broadcast('state', stateSnapshot()); }

setInterval(() => { for (const controller of [...sseClients]) { try { controller.enqueue(': heartbeat\n\n'); } catch { sseClients.delete(controller); } } }, 25000);

// ── Global hotkeys ───────────────────────────────────────────────
const hotkeys = new HotkeyManager();
hotkeys.init();

function refreshHotkeys() {
  const s = loadStore();
  const specs: { accelerator: string; owner: string; onFire: () => void }[] = [];
  if (s.settings.hotkeysEnabled) {
    for (const sound of s.sounds) {
      if (!sound.hotkey) continue;
      specs.push({ accelerator: sound.hotkey, owner: sound.name, onFire: () => broadcast('play', sound.id) });
    }
    if (s.settings.stopAllHotkey) specs.push({ accelerator: s.settings.stopAllHotkey, owner: 'Остановить всё', onFire: () => broadcast('stop-all', '') });
    if (s.settings.volumeUpHotkey) specs.push({ accelerator: s.settings.volumeUpHotkey, owner: 'Громкость +', onFire: () => broadcast('volume-delta', 0.1) });
    if (s.settings.volumeDownHotkey) specs.push({ accelerator: s.settings.volumeDownHotkey, owner: 'Громкость −', onFire: () => broadcast('volume-delta', -0.1) });
  }
  hotkeys.registerAll(specs);
  broadcast('hotkeys-refreshed', { conflicts: hotkeys.getConflicts(), enabled: !!s.settings.hotkeysEnabled });
}

// ── Import ───────────────────────────────────────────────────────
function importBuffers(files: { name: string; bytes: Buffer }[]) {
  const s = loadStore();
  fs.mkdirSync(soundsDir, { recursive: true });
  const imported: any[] = [];
  for (const { name, bytes } of files) {
    try {
      const ext = path.extname(name).toLowerCase();
      if (!AUDIO_EXTENSIONS.has(ext)) continue;
      const id = crypto.randomUUID();
      const base = (path.basename(name, path.extname(name)) || 'Звук').slice(0, 80);
      const dest = path.join(soundsDir, `${id}${ext}`);
      fs.writeFileSync(dest, bytes);
      const sound = {
        id, name: base, category: 'Мои', color: '#55ff88', hotkey: '',
        file: dest, isDefault: false, favorite: false, plays: 0,
        volume: 100, trimStart: 0, trimEnd: 0, fadeIn: 0, fadeOut: 0, createdAt: Date.now(),
      };
      s.sounds.push(sound);
      imported.push(sound);
    } catch (err) { console.error('import failed', name, err); }
  }
  if (imported.length && !s.customCategories.includes('Мои')) s.customCategories.push('Мои');
  saveStore();
  refreshHotkeys();
  broadcastState();
  return imported.map(publicSound);
}

// ── Autostart (HKCU\\...\\Run) ─────────────────────────────────
function setAutoStart(enabled: boolean) {
  if (!IS_WIN) return;
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  try {
    if (enabled) Bun.spawnSync(['reg.exe', 'add', key, '/v', 'WinPad', '/t', 'REG_SZ', '/d', `"${process.execPath}"`, '/f']);
    else Bun.spawnSync(['reg.exe', 'delete', key, '/v', 'WinPad', '/f']);
  } catch (err) { console.error('autostart', err); }
}

function openTarget(target: string) {
  try {
    if (IS_WIN) Bun.spawn(['cmd.exe', '/c', 'start', '', target], { stdout: 'ignore', stderr: 'ignore' });
    else if (process.platform === 'darwin') Bun.spawn(['open', target], { stdout: 'ignore', stderr: 'ignore' });
    else Bun.spawn(['xdg-open', target], { stdout: 'ignore', stderr: 'ignore' });
    return true;
  } catch { return false; }
}

// ── HTTP helpers ──────────────────────────────────────────────────
const json = (data: any, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

async function readJson(req: Request) { try { return await req.json(); } catch { return {}; } }

function embeddedFile(key: string): { bytes: Buffer; mime: string } | null {
  const b64 = EMBEDDED[key];
  if (!b64) return null;
  const ext = path.extname(key).toLowerCase();
  let buf = Buffer.from(b64, 'base64');
  if (ext === '.html') buf = Buffer.from(buf.toString('utf8').replaceAll('../../assets/', '/assets/'), 'utf8');
  return { bytes: buf, mime: MIME[ext] || 'application/octet-stream' };
}

function staticResponse(key: string): Response {
  const found = embeddedFile(key);
  if (!found) return new Response('not found', { status: 404 });
  return new Response(new Uint8Array(found.bytes), { headers: { 'Content-Type': found.mime, 'Cache-Control': 'no-cache' } });
}

// ── Router ─────────────────────────────────────────────────────────
async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname;
  const method = req.method;

  if (p === '/' || p === '/index.html') return staticResponse('src/renderer/index.html');
  if (p === '/styles.css') return staticResponse('src/renderer/styles.css');
  if (p === '/app.js') return staticResponse('src/renderer/app.js');
  if (p === '/web-bridge.js') return staticResponse('src/renderer/web-bridge.js');
  if (p === '/icon.png') return staticResponse('assets/icon.png');
  if (p.startsWith('/assets/')) {
    const key = `assets/${path.normalize(p.slice('/assets/'.length)).replace(/^(\.\.[/\\])+/, '')}`;
    return staticResponse(key);
  }

  if (p === '/api/ping') return json({ app: 'winpad', version: VERSION });

  if (p === '/api/state' && method === 'GET') return json(stateSnapshot());

  if (p === '/api/events' && method === 'GET') {
    let streamController: any = null;
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
        sseClients.add(controller);
        sseSend(controller, 'ping', { app: 'winpad' });
      },
      cancel() { if (streamController) sseClients.delete(streamController); },
    });
    return new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
    });
  }

  if (p === '/api/settings' && method === 'POST') {
    const patch = await readJson(req);
    const s = loadStore();
    const next = { ...s.settings, ...patch };
    s.settings = next;
    saveStore();
    if (typeof patch.autoStart === 'boolean') setAutoStart(patch.autoStart);
    refreshHotkeys();
    broadcastState();
    return json(next);
  }

  if (p.startsWith('/api/sounds/') && p.endsWith('/update') && method === 'POST') {
    const id = decodeURIComponent(p.slice('/api/sounds/'.length, -'/update'.length));
    const patch = await readJson(req);
    const s = loadStore();
    const sound = s.sounds.find((x: any) => x.id === id);
    if (!sound) return json({ error: 'not-found' }, 404);
    for (const key of ['name', 'category', 'color', 'hotkey', 'volume', 'trimStart', 'trimEnd', 'fadeIn', 'fadeOut', 'favorite']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) sound[key] = patch[key];
    }
    if (typeof sound.name === 'string') sound.name = sound.name.trim().slice(0, 80) || sound.name;
    if (typeof sound.category === 'string') sound.category = sound.category.trim().slice(0, 40) || 'Без категории';
    if (!s.customCategories.includes(sound.category)) s.customCategories.push(sound.category);
    saveStore();
    refreshHotkeys();
    broadcastState();
    return json(publicSound(sound));
  }

  if (p.startsWith('/api/sounds/') && p.endsWith('/remove') && method === 'POST') {
    const id = decodeURIComponent(p.slice('/api/sounds/'.length, -'/remove'.length));
    const s = loadStore();
    const index = s.sounds.findIndex((x: any) => x.id === id);
    if (index === -1) return json({ ok: false }, 404);
    const [sound] = s.sounds.splice(index, 1);
    try { if (sound.file && sound.file.startsWith(soundsDir) && fs.existsSync(sound.file)) fs.unlinkSync(sound.file); } catch { /* noop */ }
    for (const playlist of s.playlists) playlist.soundIds = playlist.soundIds.filter((x: string) => x !== id);
    s.history = s.history.filter((h: any) => h.id !== id);
    saveStore();
    refreshHotkeys();
    broadcastState();
    return json({ ok: true });
  }

  if (p.startsWith('/api/audio/') && method === 'GET') {
    const id = decodeURIComponent(p.slice('/api/audio/'.length));
    const s = loadStore();
    const sound = s.sounds.find((x: any) => x.id === id);
    if (!sound || !sound.file || !fs.existsSync(sound.file)) return json({ error: 'not-found' }, 404);
    const bytes = fs.readFileSync(sound.file);
    const mime = MIME[path.extname(sound.file).toLowerCase()] || 'application/octet-stream';
    return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': mime, 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store' } });
  }

  if (p.startsWith('/api/played/') && method === 'POST') {
    const id = decodeURIComponent(p.slice('/api/played/'.length));
    const s = loadStore();
    const sound = s.sounds.find((x: any) => x.id === id);
    if (!sound) return json({ error: 'not-found' }, 404);
    sound.plays = (sound.plays || 0) + 1;
    s.history.unshift({ id, at: Date.now() });
    if (s.history.length > 60) s.history.length = 60;
    saveStore();
    broadcastState();
    return json({ plays: sound.plays });
  }

  if (p === '/api/history/clear' && method === 'POST') {
    const s = loadStore();
    s.history = [];
    saveStore();
    broadcastState();
    return json({ ok: true });
  }

  if (p === '/api/import' && method === 'POST') {
    try {
      const form = await req.formData();
      const files = form.getAll('files') as any[];
      const prepared: { name: string; bytes: Buffer }[] = [];
      for (const f of files) {
        const name = f?.name || 'sound.wav';
        prepared.push({ name, bytes: Buffer.from(await f.arrayBuffer()) });
      }
      return json({ imported: importBuffers(prepared).length });
    } catch (err) {
      console.error('import', err);
      return json({ imported: 0 }, 500);
    }
  }

  if (p === '/api/playlists/create' && method === 'POST') {
    const body = await readJson(req);
    const s = loadStore();
    const playlist = { id: crypto.randomUUID(), name: String(body.name || 'Новый плейлист').trim().slice(0, 48) || 'Новый плейлист', soundIds: [] };
    s.playlists.push(playlist);
    saveStore();
    broadcastState();
    return json(playlist);
  }
  if (p === '/api/playlists/rename' && method === 'POST') {
    const body = await readJson(req);
    const s = loadStore();
    const playlist = s.playlists.find((x: any) => x.id === body.id);
    if (playlist) { playlist.name = String(body.name || '').trim().slice(0, 48) || playlist.name; saveStore(); broadcastState(); }
    return json(playlist || null);
  }
  if (p === '/api/playlists/remove' && method === 'POST') {
    const body = await readJson(req);
    const s = loadStore();
    s.playlists = s.playlists.filter((x: any) => x.id !== body.id);
    saveStore();
    broadcastState();
    return json({ ok: true });
  }
  if (p === '/api/playlists/setSounds' && method === 'POST') {
    const body = await readJson(req);
    const s = loadStore();
    const playlist = s.playlists.find((x: any) => x.id === body.id);
    if (playlist) { playlist.soundIds = Array.isArray(body.soundIds) ? [...new Set(body.soundIds)] : []; saveStore(); broadcastState(); }
    return json(playlist || null);
  }

  if (p === '/api/categories/add' && method === 'POST') {
    const body = await readJson(req);
    const s = loadStore();
    const name = String(body.name || '').trim().slice(0, 40);
    if (name && !s.customCategories.includes(name)) { s.customCategories.push(name); saveStore(); broadcastState(); }
    return json({ categories: stateSnapshot().categories });
  }

  if (p === '/api/hotkeys/conflicts' && method === 'GET') return json({ conflicts: hotkeys.getConflicts() });

  if (p === '/api/open-sounds-folder' && method === 'POST') { openTarget(soundsDir); return json({ ok: true }); }

  if (p === '/api/open-external' && method === 'POST') {
    const body = await readJson(req);
    const url = String(body.url || '');
    if (['https://vb-audio.com/Cable/', 'https://discord.com/download'].includes(url)) openTarget(url);
    return json({ ok: true });
  }

  if (p === '/api/quit' && method === 'POST') {
    setTimeout(() => process.exit(0), 120);
    return json({ ok: true });
  }

  return json({ error: 'not-found' }, 404);
}

// ── Boot ──────────────────────────────────────────────────────────
function tryListen(port: number) {
  return Bun.serve({ port, hostname: '127.0.0.1', fetch: handle });
}

async function pingExisting(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(800) });
    const data = await res.json();
    return data?.app === 'winpad';
  } catch { return false; }
}

async function main() {
  loadStore();

  // Уже запущенный экземпляр? Открыть его в браузере и выйти.
  if (await pingExisting(BASE_PORT)) {
    openTarget(`http://127.0.0.1:${BASE_PORT}/`);
    process.exit(0);
  }

  let server: any = null;
  let port = BASE_PORT;
  for (let candidate = BASE_PORT; candidate <= MAX_PORT; candidate++) {
    try { server = tryListen(candidate); port = candidate; break; } catch { /* занят — следующий */ }
  }
  if (!server) {
    console.error('WinPad: все порты 18723–' + MAX_PORT + ' заняты.');
    process.exit(1);
  }

  refreshHotkeys();
  const url = `http://127.0.0.1:${port}/`;
  console.log(`WinPad ${VERSION} запущен: ${url}`);
  console.log('Звук играет через браузер — выбери в WinPad «Вывод звука» → CABLE Input, а в Discord — CABLE Output.');
  if (process.env.WINPAD_NO_BROWSER !== '1') openTarget(url);
}

await main();
