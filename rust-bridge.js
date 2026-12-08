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
      if (item?.cachedPosterPath) item.cachedPoster = core.convertFileSrc(item.cachedPosterPath);
      return item;
    };
    if (Array.isArray(result)) return result.map(convert);
    if (result?.scene) result.scene.elements = result.scene.elements.map(convert);
    if (result?.items) result.items = result.items.map(convert);
    return convert(result);
  };
  let frameCallback;
  const channels = new Map();
  const pendingDrops = new Map();
  const dropListener = event.listen('frame-drop-paths', ({ payload }) => {
    pendingDrops.get(payload.id)?.(payload.paths);
  });
  function dropPaths(files) {
    const webview = window.chrome?.webview;
    if (!webview?.postMessageWithAdditionalObjects) return Promise.resolve([]);
    return new Promise(resolve => {
      const id = crypto.randomUUID();
      const finish = paths => {
        clearTimeout(timeout);
        pendingDrops.delete(id);
        resolve(paths);
      };
      const timeout = setTimeout(() => finish([]), 1200);
      pendingDrops.set(id, finish);
      dropListener.then(() => webview.postMessageWithAdditionalObjects('frame-drop:' + id, files))
        .catch(() => finish([]));
    });
  }
  const writeMediaChunk = (id, position, data) => core.invoke('write_media_chunk', data, {
    headers: { 'x-frame-transfer': id, 'x-frame-position': String(position) },
  });
  async function transferMedia(blob, name, finish) {
    const id = await request('transfer-begin', { name, size: blob.size });
    try {
      const chunkSize = 1024 * 1024;
      for (let position = 0; position < blob.size; position += chunkSize) {
        const data = await blob.slice(position, position + chunkSize).arrayBuffer();
        await writeMediaChunk(id, position, data);
      }
      return await finish(id);
    } catch (error) {
      await request('transfer-cancel', { id }).catch(() => {});
      throw error;
    }
  }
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
    inspectBoard: (path, scene) => request('board-health', { path, scene }),
    recognizeCardText: pixels => core.invoke('recognize_card_text', pixels),
    pinterestSearchImage: link => core.invoke('pinterest_search_image', { link }),
    importPinterestBoard: link => request('pinterest-board', { link }),
    writeRecovery: (title, scene) => request('recovery-write', { title, scene }),
    clearRecovery: () => request('recovery-clear'),
    listRecovery: () => request('recovery-list'),
    openRecovery: id => call('recovery-open', { id }),
    discardRecovery: id => request('recovery-discard', { id }),
    selectMedia: () => call('select-media'),
    dropFiles: async files => {
      const paths = typeof files[0] === 'string' ? files : await dropPaths(files);
      const result = await call('drop-files', { paths: paths.filter(Boolean) });
      if (typeof files[0] !== 'string') {
        for (const [index, file] of files.entries()) {
          if (paths[index]) continue;
          try {
            const item = await transferMedia(file, file.name, id => call('transfer-finish', { id }));
            if (item) result.items.push(item);
            else result.skipped++;
          } catch {
            result.skipped++;
          }
        }
      }
      return result;
    },
    importImage: (blob, name) => transferMedia(blob, name, id => call('transfer-finish', { id })),
    exportImage: (blob, name) => transferMedia(blob, name, id => request('image-export', { id })),
    captureVideoCanvas: id => core.invoke('capture_web_video_frame', { id }),
    captureRemoteVideoFrame: (link, time) => core.invoke('capture_remote_video_frame', { link, time }),
    resolveLink: (link, hint) => call('resolve-link', { link, hint }),
    captureWebsite: link => request('website-preview', { link }),
    openWebsiteSession: (id, link) => request('website-live-open', { id, link }),
    websiteSessionFrame: id => core.invoke('website_frame', { id }),
    controlWebsiteSession: (id, type, value) => request('website-live-control', { id, type, value }),
    openWebsite: link => request('open-website', { link }),
    reportBug: () => request('report-bug'),
    checkUpdate: token => request('check-update', { token }),
    associateBoards: () => request('associate-boards'),
    installUpdate: (version, token, board) => request('install-update', { version, token, board }),
    startupBoard: () => request('startup-board'),
    beginCompression: (name, source) => request('transfer-begin', { name, source }),
    writeMediaChunk,
    finishCompression: id => call('transfer-finish', { id }),
    cancelCompression: id => request('transfer-cancel', { id }),
    openLocalFile: path => request('open-file', { path }),
    localAsset: path => core.convertFileSrc(path),
    copy: elements => request('copy', { elements }),
    copyColor: color => request('copy-color', { color }),
    pickScreenColor: async signal => {
      const id = crypto.randomUUID();
      const cancel = () => request('cancel-screen-color', { id }).catch(() => {});
      if (signal.aborted) return null;
      signal.addEventListener('abort', cancel, { once: true });
      try {
        return await request('pick-screen-color', { id });
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    paste: () => call('paste'),
    menu: (kind, options) => request('menu', { kind, options }),
    onWindowState: callback => event.listen('frame-window-state', ({ payload }) => callback(payload)),
    onCommand: callback => event.listen('frame-command', ({ payload }) => callback(payload.command, payload.value)),
    startVideoCanvas: (id, link, playing, time, muted, preview) => {
      if (channels.has(id)) return channels.get(id).then(() => request('web-video-control', { id, type: 'show' }));
      const frames = new core.Channel();
      frames.onmessage = data => frameCallback?.(id, data);
      const ready = core.invoke('start_web_video', { id, link, playing, time, muted, preview, frames }).catch(error => {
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
