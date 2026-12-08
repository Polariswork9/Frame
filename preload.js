const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (name, ...args) => ipcRenderer.invoke('frame:' + name, ...args);

contextBridge.exposeInMainWorld('frame', {
  getWindowState: () => invoke('window-state'),
  reportBug: () => invoke('report-bug'),
  windowAction: action => invoke('window-action', action),
  markDirty: value => invoke('dirty', value),
  confirmDiscard: action => invoke('discard', action),
  getPlayerOrigin: () => invoke('player-origin'),
  selectBoard: () => invoke('select-board'),
  openBoard: path => invoke('open-board', path),
  saveBoard: (path, scene, saveAs) => invoke('save-board', path, scene, saveAs),
  selectMedia: () => invoke('select-media'),
  dropFiles: files => invoke('drop-files', files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  resolveLink: (link, hint) => invoke('resolve-link', link, hint),
  openWebsite: link => invoke('open-website', link),
  previewTikTok: (link, bounds) => invoke('preview-tiktok', link, bounds),
  resizeTikTokPreview: bounds => invoke('preview-tiktok-bounds', bounds),
  closeTikTokPreview: () => invoke('preview-tiktok-close'),
  onTikTokPreview: callback => ipcRenderer.on('frame:tiktok-preview', (_, status) => callback(status)),
  startTikTokCanvas: (id, link, playing, time, muted) => invoke('tiktok-canvas-start', id, link, playing, time, muted),
  hideTikTokCanvas: id => invoke('tiktok-canvas-hide', id),
  closeTikTokCanvas: id => invoke('tiktok-canvas-close', id),
  controlTikTokCanvas: (id, type, value) => invoke('tiktok-canvas-control', id, type, value),
  onTikTokCanvasFrame: callback => ipcRenderer.on('frame:tiktok-canvas-frame', (_, id, image) => callback(id, image)),
  onTikTokCanvasStatus: callback => ipcRenderer.on('frame:tiktok-canvas-status', (_, id, status) => callback(id, status)),
  copy: elements => invoke('copy', elements),
  paste: () => invoke('paste'),
  menu: (kind, options) => invoke('menu', kind, options),
  onWindowState: callback => ipcRenderer.on('frame:window-state', (_, state) => callback(state)),
  onCommand: callback => ipcRenderer.on('frame:command', (_, command, value) => callback(command, value)),
});
