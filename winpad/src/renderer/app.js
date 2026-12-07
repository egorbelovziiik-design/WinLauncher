'use strict';

/* WinPad renderer — звуковая панель в духе Soundpad */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (str) => String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtHotkey = (hk) => String(hk || '').replace(/CommandOrControl/gi, 'Ctrl').replace(/\+/g, ' + ');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const SWATCHES = ['#55ff88', '#6cdef2', '#bc9aff', '#ff6b6b', '#ffd166', '#ff876a', '#f6b4d1', '#65c9c1', '#89cd53', '#e8eef6'];

const state = {
  settings: null,
  sounds: [],
  playlists: [],
  history: [],
  categories: [],
  soundsDir: '',
  view: 'all',
  query: '',
  sort: localStorage.getItem('winpad.sort') || 'created-desc',
  viewMode: localStorage.getItem('winpad.viewMode') || 'grid',
};

const buffers = new Map();       // id -> AudioBuffer
const activeSources = new Set(); // { src, gain, id }
let ctx = null;

// ── Audio engine ───────────────────────────────────────────────
function audio() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

async function applySink() {
  const id = state.settings?.outputDeviceId;
  if (!id || !ctx || typeof ctx.setSinkId !== 'function') return;
  try { await ctx.setSinkId(id === 'default' ? '' : id); }
  catch (err) { toast(`Не удалось переключить вывод: ${err.message || err}`); }
}

async function bufferFor(id) {
  if (buffers.has(id)) return buffers.get(id);
  try {
    const res = await window.winpad.getAudio(id);
    if (!res || !res.data) return null;
    const bytes = res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data);
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const decoded = await audio().decodeAudioData(copy);
    buffers.set(id, decoded);
    return decoded;
  } catch (err) {
    console.error('decode failed', err);
    toast('Не удалось декодировать файл — он мог быть повреждён.');
    return null;
  }
}

async function playSound(id) {
  const s = state.sounds.find((x) => x.id === id);
  if (!s) return;
  if (s.missing) { toast('Файл звука не найден на диске.'); return; }
  const buf = await bufferFor(id);
  if (!buf) return;

  const start = clamp(s.trimStart || 0, 0, Math.max(0, buf.duration - 0.05));
  const end = s.trimEnd && s.trimEnd > start ? Math.min(s.trimEnd, buf.duration) : buf.duration;
  const dur = Math.max(0.05, end - start);

  const a = audio();
  const now = a.currentTime;
  const vol = ((s.volume ?? 100) / 100) * ((state.settings.masterVolume ?? 85) / 100);
  const fadeIn = clamp((s.fadeIn || 0) / 1000, 0, dur);
  const fadeOut = clamp((s.fadeOut || 0) / 1000, 0, dur);

  const src = a.createBufferSource();
  src.buffer = buf;
  const gain = a.createGain();
  gain.gain.setValueAtTime(fadeIn > 0 ? 0 : vol, now);
  if (fadeIn > 0) gain.gain.linearRampToValueAtTime(vol, now + fadeIn);
  if (fadeOut > 0) {
    gain.gain.setValueAtTime(vol, now + Math.max(fadeIn, dur - fadeOut));
    gain.gain.linearRampToValueAtTime(0, now + dur);
  }
  src.connect(gain); gain.connect(a.destination);

  const entry = { src, gain, id };
  activeSources.add(entry);
  src.onended = () => { activeSources.delete(entry); reflectPlaying(); };
  src.start(now, start, dur);

  window.winpad.registerPlay(id).catch(() => {});
  reflectPlaying();
}

function stopAllSounds() {
  if (!ctx) return;
  const now = ctx.currentTime;
  for (const entry of [...activeSources]) {
    try {
      entry.gain.gain.cancelScheduledValues(now);
      entry.gain.gain.setValueAtTime(Math.max(0.0001, entry.gain.gain.value), now);
      entry.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
      entry.src.stop(now + 0.08);
    } catch { /* уже остановился */ }
    activeSources.delete(entry);
  }
  reflectPlaying();
}

function reflectPlaying() {
  const ids = new Set([...activeSources].map((e) => e.id));
  $$('.sound-card[data-id]').forEach((card) => {
    const playing = ids.has(card.dataset.id);
    card.classList.toggle('playing', playing);
    const eq = $('.eq', card);
    if (playing && !eq) {
      $('.card-name', card)?.insertAdjacentHTML('beforeend', '<span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>');
    } else if (!playing && eq) eq.remove();
  });
}

// ── Microphone passthrough (voice + sounds → cable) ───────────
let micStream = null, micSource = null, micGainNode = null;

async function setMicMix(enabled, { silent = false } = {}) {
  const mic = $('#mic-toggle');
  if (enabled) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch (err) {
      toast(`Микрофон недоступен: ${err.message || err}`);
      await window.winpad.updateSettings({ micMixEnabled: false });
      mic.setAttribute('aria-pressed', 'false');
      return;
    }
    const a = audio();
    micSource = a.createMediaStreamSource(micStream);
    micGainNode = a.createGain();
    micGainNode.gain.value = (state.settings.micGain ?? 80) / 100;
    micSource.connect(micGainNode);
    micGainNode.connect(a.destination);
    mic.setAttribute('aria-pressed', 'true');
    if (!silent) toast('Микрофон в миксе: тебя слышно вместе со звуками.');
    refreshDevices(); // labels становятся доступны после выдачи разрешения
  } else {
    try { micSource?.disconnect(); micGainNode?.disconnect(); } catch { /* noop */ }
    micStream?.getTracks().forEach((t) => t.stop());
    micStream = micSource = micGainNode = null;
    mic.setAttribute('aria-pressed', 'false');
  }
}

// ── Devices ────────────────────────────────────────────────────
async function refreshDevices() {
  const select = $('#output-select');
  let outputs = [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    outputs = devices.filter((d) => d.kind === 'audiooutput');
  } catch { /* noop */ }
  const current = select.value || state.settings?.outputDeviceId || 'default';
  select.innerHTML = '';
  const defaultOpt = new Option('Устройство по умолчанию', 'default');
  select.add(defaultOpt);
  for (const device of outputs) {
    if (!device.deviceId || device.deviceId === 'default') continue;
    select.add(new Option(device.label || `Устройство ${select.length}`, device.deviceId));
  }
  const wanted = state.settings?.outputDeviceId || current;
  select.value = [...select.options].some((o) => o.value === wanted) ? wanted : 'default';
  updateStatusDevice();
}

function updateStatusDevice() {
  const select = $('#output-select');
  const label = select.selectedOptions[0]?.textContent || 'Устройство по умолчанию';
  $('#status-device-name').textContent = label;
  const hint = $('#status-route-hint');
  const viaCable = /cable|virtual|vb-audio|voicemeeter/i.test(label);
  hint.textContent = viaCable ? '✓ Звук уйдёт в голосовой канал через кабель' : 'Выбери «CABLE Input», чтобы звук попал в Discord';
  hint.classList.toggle('warn', !viaCable);
}

// ── Toast ──────────────────────────────────────────────────────
let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}

// ── Filtering / sorting ────────────────────────────────────────
function visibleSounds() {
  let arr = [...state.sounds];
  const v = state.view;
  if (v === 'favorites') arr = arr.filter((s) => s.favorite);
  else if (v.startsWith('category:')) arr = arr.filter((s) => s.category === v.slice('category:'.length));
  else if (v.startsWith('playlist:')) {
    const playlist = state.playlists.find((p) => p.id === v.slice('playlist:'.length));
    if (playlist) arr = playlist.soundIds.map((id) => arr.find((s) => s.id === id)).filter(Boolean);
  }
  const q = state.query.trim().toLowerCase();
  if (q) arr = arr.filter((s) => `${s.name} ${s.category}`.toLowerCase().includes(q));
  switch (state.sort) {
    case 'name-asc': arr.sort((a, b) => a.name.localeCompare(b.name, 'ru')); break;
    case 'plays-desc': arr.sort((a, b) => (b.plays || 0) - (a.plays || 0)); break;
    case 'category': arr.sort((a, b) => (a.category || '').localeCompare(b.category || '', 'ru') || a.name.localeCompare(b.name, 'ru')); break;
    default: arr.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }
  return arr;
}

const totalPlays = () => state.sounds.reduce((sum, s) => sum + (s.plays || 0), 0);

// ── Rendering ──────────────────────────────────────────────────
function viewTitle() {
  const v = state.view;
  if (v === 'favorites') return 'Избранное';
  if (v === 'all') return 'Все звуки';
  if (v === 'history') return 'История';
  if (v.startsWith('category:')) return v.slice('category:'.length);
  if (v.startsWith('playlist:')) return state.playlists.find((p) => p.id === v.slice('playlist:'.length))?.name || 'Плейлист';
  return 'WinPad';
}

function renderSidebar() {
  $('#count-all').textContent = state.sounds.length;
  $('#count-favorites').textContent = state.sounds.filter((s) => s.favorite).length;
  $('#count-history').textContent = Math.min(state.history.length, 60);

  $$('.side-item[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === state.view));

  const catList = $('#category-list');
  catList.innerHTML = '';
  const counts = new Map();
  for (const s of state.sounds) counts.set(s.category, (counts.get(s.category) || 0) + 1);
  for (const category of state.categories) {
    const active = state.view === `category:${category}`;
    const btn = document.createElement('button');
    btn.className = `side-cat${active ? ' active' : ''}`;
    btn.innerHTML = `<span class="dot" style="background:${esc(colorForCategory(category))}"></span><span>${esc(category)}</span><span class="count">${counts.get(category) || 0}</span>`;
    btn.addEventListener('click', () => setView(`category:${category}`));
    btn.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-winpad-sound')) { e.preventDefault(); btn.classList.add('active'); } });
    btn.addEventListener('dragleave', () => btn.classList.remove('active'));
    btn.addEventListener('drop', (e) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('application/x-winpad-sound');
      if (id) window.winpad.updateSound(id, { category });
    });
    catList.append(btn);
  }

  const plList = $('#playlist-list');
  plList.innerHTML = '';
  if (!state.playlists.length) {
    plList.innerHTML = '<div class="field-hint" style="padding: 2px 10px;">Пока пусто — нажми «+», чтобы создать.</div>';
  }
  for (const playlist of state.playlists) {
    const active = state.view === `playlist:${playlist.id}`;
    const btn = document.createElement('button');
    btn.className = `side-cat${active ? ' active' : ''}`;
    btn.innerHTML = `<svg viewBox="0 0 16 16" width="13" height="13" fill="none"><path d="M5 3l8 5-8 5z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg><span>${esc(playlist.name)}</span><span class="count">${playlist.soundIds.length}</span>`;
    btn.addEventListener('click', () => setView(`playlist:${playlist.id}`));
    btn.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('application/x-winpad-sound')) { e.preventDefault(); btn.classList.add('active'); } });
    btn.addEventListener('dragleave', () => btn.classList.remove('active'));
    btn.addEventListener('drop', (e) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('application/x-winpad-sound');
      if (id && !playlist.soundIds.includes(id)) window.winpad.setPlaylistSounds(playlist.id, [...playlist.soundIds, id]);
    });
    plList.append(btn);
  }
}

function colorForCategory(name) {
  const found = state.sounds.find((s) => s.category === name && s.color);
  return found?.color || '#8b98a8';
}

function renderBoard() {
  $('#view-title').textContent = viewTitle();
  const inHistory = state.view === 'history';
  const inPlaylist = state.view.startsWith('playlist:');
  $('#playlist-actions').hidden = !inPlaylist;
  $('#clear-history').hidden = !inHistory;

  const grid = $('#sound-grid');
  const empty = $('#empty-state');
  grid.classList.toggle('list-mode', state.viewMode === 'list');
  grid.style.gridTemplateColumns = '';
  grid.innerHTML = '';

  if (inHistory) return renderHistory(grid, empty);

  const list = visibleSounds();
  $('#view-sub').textContent = `${list.length} ${plural(list.length, 'звук', 'звука', 'звуков')} · ${totalPlays()} воспр.`;
  empty.hidden = list.length > 0;
  grid.hidden = list.length === 0;

  for (const sound of list) grid.append(cardFor(sound, { inPlaylist }));
  reflectPlaying();
}

function renderHistory(grid, empty) {
  const rows = state.history.map((h) => ({ ...h, sound: state.sounds.find((s) => s.id === h.id) })).filter((x) => x.sound);
  $('#view-sub').textContent = rows.length ? `последние ${rows.length} воспроизведений` : 'ничего не играли';
  empty.hidden = rows.length > 0;
  grid.hidden = rows.length === 0;
  grid.style.gridTemplateColumns = '1fr';
  for (const row of rows) {
    const el = document.createElement('div');
    el.className = 'history-row';
    el.innerHTML = `
      <button class="card-action" style="position:static;opacity:1;transform:none;background:var(--accent-soft);color:var(--accent);border-color:rgba(85,255,136,.35)" aria-label="Сыграть снова">▶</button>
      <span class="card-name">${esc(row.sound.name)}</span>
      <time>${timeAgo(row.at)}</time>`;
    $('button', el).addEventListener('click', () => playSound(row.sound.id));
    grid.append(el);
  }
}

function cardFor(sound, { inPlaylist = false } = {}) {
  const el = document.createElement('button');
  el.className = 'sound-card';
  el.dataset.id = sound.id;
  el.style.setProperty('--card-accent', sound.color || '#55ff88');
  el.setAttribute('role', 'listitem');
  el.draggable = true;
  el.title = `${sound.name} — нажми, чтобы сыграть`;

  const hotkey = sound.hotkey ? `<kbd class="card-hotkey">${esc(fmtHotkey(sound.hotkey))}</kbd>` : '';
  el.innerHTML = `
    <div class="card-actions">
      <span class="card-action fav-toggle${sound.favorite ? ' fav-on' : ''}" role="button" tabindex="0" title="${sound.favorite ? 'Убрать из избранного' : 'В избранное'}" aria-label="Избранное">
        <svg viewBox="0 0 20 20" width="14" height="14" fill="${sound.favorite ? 'currentColor' : 'none'}"><path d="M10 2.6l2.3 4.7 5.2.7-3.8 3.6.9 5.1L10 14.6l-4.6 2.4.9-5.1-3.8-3.6 5.2-.7L10 2.6z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
      </span>
      <span class="card-action edit" role="button" tabindex="0" title="Настроить звук" aria-label="Настроить">
        <svg viewBox="0 0 20 20" width="14" height="14" fill="none"><path d="M13.9 3.6a2.1 2.1 0 0 1 3 3L8.6 14.9 4 16l1.1-4.6 8.8-7.8Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
      </span>
      ${inPlaylist ? `<span class="card-action danger remove-from-playlist" role="button" tabindex="0" title="Убрать из плейлиста" aria-label="Убрать из плейлиста"><svg viewBox="0 0 16 16" width="13" height="13"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>` : ''}
    </div>
    <div class="card-name">${esc(sound.name)}</div>
    <div class="card-meta">
      <span class="card-cat">${esc(sound.category || 'Без категории')}</span>
      ${hotkey}
      <span class="card-plays">▶ ${sound.plays || 0}</span>
    </div>`;

  el.addEventListener('click', (e) => { if (!e.target.closest('.card-action')) playSound(sound.id); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) playSound(sound.id); });
  el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('application/x-winpad-sound', sound.id); e.dataTransfer.effectAllowed = 'move'; });

  const favBtn = $('.fav-toggle', el);
  favBtn?.addEventListener('click', () => window.winpad.updateSound(sound.id, { favorite: !sound.favorite }));
  $('.edit', el)?.addEventListener('click', () => openEditor(sound.id));
  $('.remove-from-playlist', el)?.addEventListener('click', () => {
    const playlist = currentPlaylist();
    if (playlist) window.winpad.setPlaylistSounds(playlist.id, playlist.soundIds.filter((x) => x !== sound.id));
  });
  return el;
}

function currentPlaylist() {
  return state.view.startsWith('playlist:') ? state.playlists.find((p) => p.id === state.view.slice('playlist:'.length)) : null;
}

function plural(n, one, few, many) {
  const mod100 = n % 100, mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} ч назад`;
  const days = Math.floor(hours / 24);
  return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`;
}

function setView(view) {
  state.view = view;
  renderAll();
}

function renderStatus() {
  $('#status-totals').textContent = `${state.sounds.length} ${plural(state.sounds.length, 'звук', 'звука', 'звуков')} · ${totalPlays()} воспр.`;
}

function renderSettings() {
  const s = state.settings;
  $('#settings-hotkeys').checked = !!s.hotkeysEnabled;
  $('#settings-autostart').checked = !!s.autoStart;
  $('#settings-close-tray').checked = !!s.closeToTray;
  $('#settings-always-on-top').checked = !!s.alwaysOnTop;
  $('#settings-mic-mix').checked = !!s.micMixEnabled;
  const gain = $('#settings-mic-gain');
  gain.value = s.micGain ?? 80;
  setRangeFill(gain);
  $('#settings-mic-gain-value').textContent = `${gain.value}%`;
  $$('[data-setting-hotkey]').forEach((btn) => { btn.textContent = fmtHotkey(s[btn.dataset.settingHotkey]) || 'Не назначена'; });
}

function renderVolumes() {
  const master = $('#master-volume');
  master.value = state.settings.masterVolume ?? 85;
  setRangeFill(master);
  $('#master-volume-value').textContent = `${master.value}%`;
}

function setRangeFill(input) {
  const min = Number(input.min || 0), max = Number(input.max || 100);
  const pct = ((Number(input.value) - min) / (max - min)) * 100;
  input.style.setProperty('--fill', `${pct}%`);
}

function renderAll() {
  renderVolumes();
  renderSidebar();
  renderBoard();
  renderStatus();
  renderSettings();
  updateStatusDevice();
}

// ── Editor modal ───────────────────────────────────────────────
const editor = { id: null, hotkey: '' };

function openEditor(id) {
  const s = state.sounds.find((x) => x.id === id);
  if (!s) return;
  editor.id = id;
  editor.hotkey = s.hotkey || '';
  $('#editor-name').value = s.name;
  $('#editor-category').value = s.category || '';
  $('#editor-volume').value = s.volume ?? 100;
  setRangeFill($('#editor-volume'));
  $('#editor-volume-value').textContent = `${s.volume ?? 100}%`;
  $('#editor-trim-start').value = s.trimStart || '';
  $('#editor-trim-end').value = s.trimEnd || '';
  $('#editor-fade-in').value = s.fadeIn || 0;
  setRangeFill($('#editor-fade-in'));
  $('#editor-fade-out').value = s.fadeOut || 0;
  setRangeFill($('#editor-fade-out'));
  updateEditorHotkeyButton();
  updateFadeOutputs();
  renderSwatches(s.color || SWATCHES[0]);
  const datalist = $('#category-suggestions');
  datalist.innerHTML = state.categories.map((c) => `<option value="${esc(c)}"></option>`).join('');
  $('#editor-modal').showModal();
}

function updateEditorHotkeyButton() {
  $('#editor-hotkey').textContent = editor.hotkey ? fmtHotkey(editor.hotkey) : 'Не назначена';
}

function updateFadeOutputs() {
  $('#editor-volume-value').textContent = `${$('#editor-volume').value}%`;
  $('#editor-fade-in-value').textContent = `${$('#editor-fade-in').value} мс`;
  $('#editor-fade-out-value').textContent = `${$('#editor-fade-out').value} мс`;
}

function renderSwatches(selected) {
  const wrap = $('#editor-colors');
  wrap.innerHTML = '';
  for (const color of SWATCHES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `swatch${color === selected ? ' selected' : ''}`;
    btn.style.background = color;
    btn.dataset.color = color;
    btn.setAttribute('aria-label', `Цвет ${color}`);
    btn.addEventListener('click', () => { wrap.dataset.selected = color; renderSwatches(color); });
    wrap.append(btn);
  }
  wrap.dataset.selected = selected;
}

function acceleratorFromEvent(e) {
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('CommandOrControl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  let key = null;
  const code = e.code || '';
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^Numpad[0-9]$/.test(code)) key = `num${code.slice(6)}`;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
  else {
    const map = { Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Tab: 'Tab', Enter: 'Enter', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backquote: '`' };
    key = map[code] || null;
  }
  if (!key) return null;
  const isFunctionKey = /^F\d+$/.test(key);
  if (!mods.length && !isFunctionKey) return null; // обычная буква без модификаторов — слишком опасно
  return [...mods, key].join('+');
}

function attachHotkeyCapture(button, onCapture) {
  button.addEventListener('click', async () => {
    if (button.classList.contains('listening')) return;
    const original = button.textContent;
    button.classList.add('listening');
    button.textContent = 'Нажми комбинацию…';
    const handler = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) { cleanup(original); return; }
      const acc = acceleratorFromEvent(e);
      if (acc) { cleanup(null, acc); }
    };
    const cleanup = (revertTo, captured) => {
      window.removeEventListener('keydown', handler, true);
      button.classList.remove('listening');
      if (captured) onCapture(captured);
      else if (revertTo !== null) button.textContent = revertTo;
    };
    window.addEventListener('keydown', handler, true);
  });
}

// ── Name prompt modal ──────────────────────────────────────────
const nameModal = { resolve: null };

function promptName(title, label, initial = '') {
  return new Promise((resolve) => {
    nameModal.resolve = resolve;
    $('#name-modal-title').textContent = title;
    $('#name-modal-label').textContent = label;
    const input = $('#name-modal-input');
    input.value = initial;
    $('#name-modal').showModal();
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

// ── Boot ───────────────────────────────────────────────────────
async function boot() {
  let snapshot;
  try {
    snapshot = await window.winpad.loadState();
  } catch (err) {
    document.body.innerHTML = `<p style="padding:40px;font-family:sans-serif">WinPad не смог загрузить библиотеку: ${esc(err.message || err)}</p>`;
    return;
  }
  Object.assign(state, snapshot);
  state.view = 'all';
  $('#sort-select').value = state.sort;
  $('#view-grid').classList.toggle('active', state.viewMode === 'grid');
  $('#view-list').classList.toggle('active', state.viewMode === 'list');

  renderAll();
  await refreshDevices();
  applySink();
  if (state.settings.micMixEnabled) setMicMix(true, { silent: true });

  // decode bundled defaults in background so durations are ready
  setTimeout(() => { for (const s of state.sounds) bufferFor(s.id); }, 350);

  navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);

  window.winpad.onStateChanged((next) => {
    const view = state.view;
    Object.assign(state, next);
    state.view = (view.startsWith('playlist:') && !state.playlists.some((p) => `playlist:${p.id}` === view)) ? 'all' : view;
    renderAll();
  });
  window.winpad.onPlaySound((id) => playSound(id));
  window.winpad.onStopAll(() => stopAllSounds());
  window.winpad.onVolumeDelta((delta) => {
    const next = clamp(Math.round(((state.settings.masterVolume ?? 85) + delta * 100)), 0, 100);
    window.winpad.updateSettings({ masterVolume: next });
  });
  window.winpad.onHotkeysRefreshed(({ conflicts }) => {
    const hint = $('#hotkey-conflicts');
    if (conflicts?.length) {
      hint.hidden = false;
      hint.classList.add('warn');
      hint.textContent = `Не заняты хоткеи: ${conflicts.map((c) => fmtHotkey(c.accelerator) + ` (${c.owner})`).join(', ')} — комбинация кем-то занята в системе.`;
    } else {
      hint.hidden = true;
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  boot();

  // titlebar
  $('#btn-minimize').addEventListener('click', () => window.winpad.minimizeWindow());
  $('#btn-maximize').addEventListener('click', () => window.winpad.toggleMaximizeWindow());
  $('#btn-close').addEventListener('click', () => window.winpad.closeWindow());
  window.winpad.onMaximized(() => { /* icon stays the same */ });

  // deck controls
  $('#search-input').addEventListener('input', (e) => { state.query = e.target.value; renderBoard(); });
  $('#search-form').addEventListener('submit', (e) => e.preventDefault());
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А')) {
      e.preventDefault();
      $('#search-input').focus();
    }
  });

  $('#output-select').addEventListener('change', async (e) => {
    await window.winpad.updateSettings({ outputDeviceId: e.target.value });
    audio(); // доступен после жеста пользователя
    await applySink();
    updateStatusDevice();
    toast(e.target.value === 'default' ? 'Вывод: устройство по умолчанию' : 'Вывод переключён. Проверь, что в Discord выбран CABLE Output.');
  });

  $('#master-volume').addEventListener('input', (e) => {
    setRangeFill(e.target);
    $('#master-volume-value').textContent = `${e.target.value}%`;
  });
  $('#master-volume').addEventListener('change', (e) => window.winpad.updateSettings({ masterVolume: Number(e.target.value) }));

  $('#mic-toggle').addEventListener('click', () => {
    const next = !(state.settings.micMixEnabled);
    window.winpad.updateSettings({ micMixEnabled: next });
    audio();
    setMicMix(next);
  });

  $('#stop-all').addEventListener('click', stopAllSounds);
  $('#import-sounds').addEventListener('click', () => window.winpad.importDialog());
  $('#empty-import').addEventListener('click', () => window.winpad.importDialog());
  $('#open-settings').addEventListener('click', () => { renderSettings(); $('#settings-modal').showModal(); });
  $('#open-help').addEventListener('click', () => $('#help-modal').showModal());

  // sidebar navigation
  $$('.side-item[data-view]').forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.view)));

  $('#add-category').addEventListener('click', async () => {
    const name = await promptName('Новая категория', 'Название категории', '');
    if (name) window.winpad.addCategory(name);
  });

  $('#add-playlist').addEventListener('click', async () => {
    const name = await promptName('Новый плейлист', 'Название плейлиста', 'Мой плейлист');
    if (name) {
      const playlist = await window.winpad.createPlaylist(name);
      if (playlist?.id) setView(`playlist:${playlist.id}`);
    }
  });

  $('#playlist-play-all').addEventListener('click', () => {
    const playlist = currentPlaylist();
    playlist?.soundIds.forEach((id, i) => setTimeout(() => playSound(id), i * 160));
  });
  $('#playlist-rename').addEventListener('click', async () => {
    const playlist = currentPlaylist();
    if (!playlist) return;
    const name = await promptName('Переименовать плейлист', 'Новое название', playlist.name);
    if (name) window.winpad.renamePlaylist(playlist.id, name);
  });
  $('#playlist-delete').addEventListener('click', () => {
    const playlist = currentPlaylist();
    if (playlist && window.confirm(`Удалить плейлист «${playlist.name}»? Звуки останутся в библиотеке.`)) {
      window.winpad.removePlaylist(playlist.id);
      setView('all');
    }
  });

  $('#clear-history').addEventListener('click', () => window.winpad.clearHistory());

  $('#sort-select').addEventListener('change', (e) => {
    state.sort = e.target.value;
    localStorage.setItem('winpad.sort', state.sort);
    renderBoard();
  });
  $('#view-grid').addEventListener('click', () => { state.viewMode = 'grid'; localStorage.setItem('winpad.viewMode', 'grid'); renderBoard(); });
  $('#view-list').addEventListener('click', () => { state.viewMode = 'list'; localStorage.setItem('winpad.viewMode', 'list'); renderBoard(); });

  // drag & drop audio files from the OS
  let dragDepth = 0;
  const overlay = $('#drop-overlay');
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); dragDepth += 1; overlay.hidden = false; }
  });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) overlay.hidden = true; } });
  window.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    if (window.winpad?.isWeb) {
      const files = [...e.dataTransfer.files];
      if (files.length) {
        try {
          const { imported } = await window.winpad.uploadFiles(files);
          toast(imported ? `Добавлено звуков: ${imported}` : 'Не нашлось аудиофайлов среди этих файлов.');
        } catch { toast('Не удалось загрузить файлы в WinPad.'); }
      }
      return;
    }
    const paths = [...e.dataTransfer.files].map((f) => window.winpad.pathForFile(f)).filter(Boolean);
    if (paths.length) {
      const { imported } = await window.winpad.importPaths(paths);
      toast(imported ? `Добавлено звуков: ${imported}` : 'Не нашлось аудиофайлов среди этих файлов.');
    }
  });

  // editor modal wiring
  $('#editor-close').addEventListener('click', () => $('#editor-modal').close());
  $('#editor-cancel').addEventListener('click', () => $('#editor-modal').close());
  $('#editor-volume').addEventListener('input', (e) => { setRangeFill(e.target); updateFadeOutputs(); });
  $('#editor-fade-in').addEventListener('input', (e) => { setRangeFill(e.target); updateFadeOutputs(); });
  $('#editor-fade-out').addEventListener('input', (e) => { setRangeFill(e.target); updateFadeOutputs(); });
  attachHotkeyCapture($('#editor-hotkey'), (acc) => { editor.hotkey = acc; updateEditorHotkeyButton(); });
  $('#editor-hotkey-clear').addEventListener('click', () => { editor.hotkey = ''; updateEditorHotkeyButton(); });
  $('#editor-delete').addEventListener('click', () => {
    if (editor.id && window.confirm('Удалить этот звук из библиотеки WinPad? Файл, скопированный в папку WinPad, тоже будет удалён.')) {
      window.winpad.removeSound(editor.id);
      $('#editor-modal').close();
    }
  });
  $('#editor-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editor.id) return;
    const trimStart = parseFloat($('#editor-trim-start').value) || 0;
    const trimEnd = parseFloat($('#editor-trim-end').value) || 0;
    await window.winpad.updateSound(editor.id, {
      name: $('#editor-name').value.trim() || 'Без названия',
      category: $('#editor-category').value.trim() || 'Без категории',
      color: $('#editor-colors').dataset.selected || SWATCHES[0],
      hotkey: editor.hotkey,
      volume: Number($('#editor-volume').value),
      trimStart: Math.max(0, trimStart),
      trimEnd: Math.max(0, trimEnd),
      fadeIn: Number($('#editor-fade-in').value),
      fadeOut: Number($('#editor-fade-out').value),
    });
    $('#editor-modal').close();
    toast('Звук сохранён.');
  });

  // settings modal wiring
  $('#settings-close').addEventListener('click', () => $('#settings-modal').close());
  $('#settings-done').addEventListener('click', () => $('#settings-modal').close());
  $('#settings-hotkeys').addEventListener('change', (e) => window.winpad.updateSettings({ hotkeysEnabled: e.target.checked }));
  $('#settings-autostart').addEventListener('change', (e) => window.winpad.updateSettings({ autoStart: e.target.checked }));
  $('#settings-close-tray').addEventListener('change', (e) => window.winpad.updateSettings({ closeToTray: e.target.checked }));
  $('#settings-always-on-top').addEventListener('change', (e) => window.winpad.updateSettings({ alwaysOnTop: e.target.checked }));
  $('#settings-mic-mix').addEventListener('change', (e) => { audio(); setMicMix(e.target.checked); window.winpad.updateSettings({ micMixEnabled: e.target.checked }); });
  $('#settings-mic-gain').addEventListener('input', (e) => {
    setRangeFill(e.target);
    $('#settings-mic-gain-value').textContent = `${e.target.value}%`;
    if (micGainNode) micGainNode.gain.value = Number(e.target.value) / 100;
  });
  $('#settings-mic-gain').addEventListener('change', (e) => window.winpad.updateSettings({ micGain: Number(e.target.value) }));
  $$('[data-setting-hotkey]').forEach((btn) => {
    attachHotkeyCapture(btn, (acc) => window.winpad.updateSettings({ [btn.dataset.settingHotkey]: acc }));
  });
  $('#open-sounds-folder').addEventListener('click', () => window.winpad.openSoundsFolder());

  // help modal wiring
  $('#help-close').addEventListener('click', () => $('#help-modal').close());
  $('#help-done').addEventListener('click', () => $('#help-modal').close());
  $('#help-get-cable').addEventListener('click', () => window.winpad.openExternal('https://vb-audio.com/Cable/'));

  // name prompt modal wiring
  $('#name-modal-close').addEventListener('click', () => { $('#name-modal').close(); nameModal.resolve?.(null); });
  $('#name-modal-cancel').addEventListener('click', () => { $('#name-modal').close(); nameModal.resolve?.(null); });
  $('#name-form').addEventListener('submit', (e) => {
    e.preventDefault();
    $('#name-modal').close();
    nameModal.resolve?.($('#name-modal-input').value.trim() || null);
  });
});
