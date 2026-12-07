'use strict';

const { contextBridge, ipcRenderer } = require('electron');
let webUtils = null;
try { ({ webUtils } = require('electron')); } catch { webUtils = null; }

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('winpad', {
  // state
  loadState: () => invoke('state:load'),
  onStateChanged: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on('winpad:state-changed', listener);
    return () => ipcRenderer.removeListener('winpad:state-changed', listener);
  },

  // settings
  updateSettings: (patch) => invoke('settings:update', patch),

  // sounds
  importDialog: () => invoke('sound:import-dialog'),
  importPaths: (paths) => invoke('sound:import-paths', paths),
  updateSound: (id, patch) => invoke('sound:update', id, patch),
  removeSound: (id) => invoke('sound:remove', id),
  getAudio: (id) => invoke('sound:getAudio', id),
  registerPlay: (id) => invoke('sound:played', id),
  pathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') return webUtils.getPathForFile(file);
    } catch { /* fall through */ }
    try { return file && file.path ? file.path : ''; } catch { return ''; }
  },

  // history
  clearHistory: () => invoke('history:clear'),

  // playlists
  createPlaylist: (name) => invoke('playlist:create', name),
  renamePlaylist: (id, name) => invoke('playlist:rename', id, name),
  removePlaylist: (id) => invoke('playlist:remove', id),
  setPlaylistSounds: (id, soundIds) => invoke('playlist:setSounds', id, soundIds),

  // categories
  addCategory: (name) => invoke('category:add', name),

  // hotkeys & window
  hotkeyConflicts: () => invoke('hotkeys:conflicts'),
  onPlaySound: (cb) => {
    const listener = (_e, id) => cb(id);
    ipcRenderer.on('winpad:play', listener);
    return () => ipcRenderer.removeListener('winpad:play', listener);
  },
  onStopAll: (cb) => {
    const listener = () => cb();
    ipcRenderer.on('winpad:stop-all', listener);
    return () => ipcRenderer.removeListener('winpad:stop-all', listener);
  },
  onVolumeDelta: (cb) => {
    const listener = (_e, delta) => cb(delta);
    ipcRenderer.on('winpad:volume-delta', listener);
    return () => ipcRenderer.removeListener('winpad:volume-delta', listener);
  },
  onHotkeysRefreshed: (cb) => {
    const listener = (_e, payload) => cb(payload);
    ipcRenderer.on('winpad:hotkeys-refreshed', listener);
    return () => ipcRenderer.removeListener('winpad:hotkeys-refreshed', listener);
  },

  // misc
  openSoundsFolder: () => invoke('app:openSoundsFolder'),
  openExternal: (url) => invoke('app:openExternal', url),
  minimizeWindow: () => invoke('window:minimize'),
  toggleMaximizeWindow: () => invoke('window:toggleMaximize'),
  closeWindow: () => invoke('window:close'),
  quitApp: () => invoke('app:quit'),
  onMaximized: (cb) => {
    const listener = (_e, maximized) => cb(maximized);
    ipcRenderer.on('winpad:maximized', listener);
    return () => ipcRenderer.removeListener('winpad:maximized', listener);
  },
});
