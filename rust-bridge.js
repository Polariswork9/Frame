'use strict';

(() => {
  const { core, event } = window.__TAURI__;
  const request = (action, payload = {}) => core.invoke('frame_request', { action, payload });
  const call = async (action, payload) => {
    const result = await request(action, payload);
    const convert = item => {
      if (item?.previewPath) item.src = core.convertFileSrc(item.previewPath);
      else if (item && !item.src && ['image', 'video', 'audio', 'model', 'file'].includes(item.type)) {
        item.src = core.convertFileSrc(item.path);
      }
      return item;
    };
    if (Array.isArray(result)) return result.map(convert);
    if (result?.scene) result.scene.elements = result.scene.elements.map(convert);
    if (result?.items) result.items = result.items.map(convert);
    return convert(result);
  };
  let frameCallback;
  const channels = new Map();
  window.frame = {
    webVideoCanvas: true,
    getWindowState: () => request('window-state'),
    getWindowBounds: () => request('window-bounds'),
    moveWindow: (x, y) => request('window-move', { x, y }),
    windowAction: action => request('window-action', { action }),
    markDirty: value => request('dirty', { value }).catch(() => {}),
    confirmDiscard: action => request('discard', { action }),
    getPlayerOrigin: () => request('origin'),
    selectBoard: () => call('select-board'),
    openBoard: path => call('open-board', { path }),
    saveBoard: (path, scene, saveAs) => request('save-board', { path, scene, saveAs }),
    selectMedia: () => call('select-media'),
    dropFiles: files => call('drop-files', { paths: files.filter(file => typeof file === 'string') }),
    resolveLink: (link, hint) => call('resolve-link', { link, hint }),
    openLocalFile: path => request('open-file', { path }),
    localAsset: path => core.convertFileSrc(path),
    copy: elements => request('copy', { elements }),
    paste: () => call('paste'),
    menu: (kind, options) => request('menu', { kind, options }),
    onWindowState: callback => event.listen('frame-window-state', ({ payload }) => callback(payload)),
    onCommand: callback => event.listen('frame-command', ({ payload }) => callback(payload.command, payload.value)),
    onFilesDropped: callback => event.listen('frame-files-dropped', ({ payload }) => callback(payload)),
    startVideoCanvas: (id, link, playing, time, muted) => {
      if (channels.has(id)) return channels.get(id).then(() => request('web-video-control', { id, type: 'show' }));
      const frames = new core.Channel();
      frames.onmessage = data => frameCallback?.(id, data);
      const ready = core.invoke('start_web_video', { id, link, playing, time, muted, frames }).catch(error => {
        channels.delete(id);
        throw error;
      });
      channels.set(id, ready);
      return ready;
    },
    hideVideoCanvas: async id => {
      if (channels.has(id)) {
        await channels.get(id);
        await request('web-video-control', { id, type: 'hide' });
      }
    },
    closeVideoCanvas: async id => {
      const ready = channels.get(id);
      channels.delete(id);
      await ready?.catch(() => {});
      await request('web-video-control', { id, type: 'close' });
    },
    controlVideoCanvas: async (id, type, value) => {
      if (channels.has(id)) {
        await channels.get(id);
        await request('web-video-control', { id, type, value });
      }
    },
    onVideoCanvasFrame: callback => { frameCallback = callback; },
    onVideoCanvasStatus: callback => event.listen('frame-web-video-status', ({ payload }) => callback(payload.id, payload.status)),
    openVideoPanel: link => request('web-video-panel', { link }),
  };
})();
