const {
  app, BrowserWindow, WebContentsView, clipboard, dialog, ipcMain, Menu, net, protocol, session, shell,
} = require('electron');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const Store = require('electron-store');
const { boardExtensions, mediaExtensions, webURL, isTikTokShortLink, describeMedia, readScene } = require('./scene');
const { createTikTokCanvas } = require('./tiktok-canvas');

if (require('electron-squirrel-startup')) {
  app.quit();
} else {
  start();
}

function start() {
  app.setName('Frame');
  if (process.platform === 'win32') app.setAppUserModelId('com.squirrel.frame.Frame');
  protocol.registerSchemesAsPrivileged([
    { scheme: 'frame-media', privileges: { standard: true, secure: true, stream: true } },
  ]);

  let mainWindow;
  let playerOrigin;
  let playerServer;
  let tiktokPreview;
  let tiktokPreviewSession;
  const tiktokCanvases = new Map();
  let store;
  let dirty = false;
  let closing = false;
  let pendingBoard = process.argv.slice(1).find(isBoardPath);
  const mediaPaths = new Map();
  const mediaTokens = new Map();
  const boardClipboard = 'application/x-frame-references';
  const indexURL = pathToFileURL(path.join(__dirname, 'index.html')).href;

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (mainWindow && !mainWindow.webContents.isLoading()) {
      mainWindow.webContents.send('frame:command', 'open-path', filePath);
    } else {
      pendingBoard = filePath;
    }
  });

  app.whenReady().then(async () => {
    store = new Store({ defaults: { recent: [], alwaysOnTop: true } });
    playerServer = await startPlayerServer();
    playerOrigin = 'http://127.0.0.1:' + playerServer.address().port;
    registerMediaProtocol();
    registerIPC();
    Menu.setApplicationMenu(null);
    createWindow();
    app.on('activate', () => { if (!mainWindow) createWindow(); });
  }).catch(error => {
    dialog.showErrorBox('Frame could not start', error.message);
    app.quit();
  });

  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('will-quit', () => playerServer?.closeAllConnections());

  function createWindow() {
    dirty = false;
    closing = false;
    mainWindow = new BrowserWindow({
      title: 'Frame',
      width: 1120,
      height: 760,
      minWidth: 520,
      minHeight: 440,
      backgroundColor: '#141512',
      frame: false,
      show: false,
      alwaysOnTop: store.get('alwaysOnTop'),
      icon: path.join(__dirname, 'images', 'frame.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const win = mainWindow;
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.on('dom-ready', closeTikTokPlayers);
    win.once('ready-to-show', () => win.show());
    win.webContents.on('did-finish-load', () => {
      if (pendingBoard) {
        win.webContents.send('frame:command', 'open-path', pendingBoard);
        pendingBoard = null;
      }
    });
    for (const event of ['maximize', 'unmaximize', 'always-on-top-changed']) {
      win.on(event, () => win.webContents.send('frame:window-state', windowState()));
    }
    win.on('close', async event => {
      if (closing || !dirty) return;
      event.preventDefault();
      if (await discard('Close Frame', 'Close without saving')) {
        closing = true;
        win.close();
      }
    });
    win.on('closed', () => {
      closeTikTokPlayers();
      mainWindow = null;
      mediaPaths.clear();
      mediaTokens.clear();
    });
    win.loadFile(path.join(__dirname, 'index.html'));
  }

  function registerMediaProtocol() {
    protocol.handle('frame-media', request => {
      const token = new URL(request.url).pathname.split('/')[1];
      const localPath = mediaPaths.get(token);
      if (!localPath) return new Response(null, { status: 404 });
      return net.fetch(pathToFileURL(localPath).href, { headers: request.headers }).catch(() =>
        new Response(null, { status: 404 }));
    });
  }

  function playable(media) {
    if (!media || media.src || ['text', 'drawing', 'youtube', 'tiktok'].includes(media.type)) return media;
    const token = mediaTokens.get(media.path) || randomUUID();
    mediaTokens.set(media.path, token);
    mediaPaths.set(token, media.path);
    return { ...media, src: 'frame-media://local/' + token + '/' + encodeURIComponent(media.name) };
  }

  function remember(filePath) {
    const recent = store.get('recent').filter(file => file !== filePath);
    store.set('recent', [filePath, ...recent].slice(0, 8));
  }

  function windowState() {
    return { pinned: mainWindow.isAlwaysOnTop(), maximized: mainWindow.isMaximized() };
  }

  function closeTikTokPreview() {
    const preview = tiktokPreview;
    if (!preview) return;
    tiktokPreview = null;
    if (!preview.win.isDestroyed()) {
      preview.win.contentView.removeChildView(preview.view);
      preview.win.webContents.focus();
    }
    if (!preview.view.webContents.isDestroyed()) preview.view.webContents.close();
  }

  function setTikTokPreviewBounds(bounds) {
    if (!tiktokPreview || !bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)) return;
    const [width, height] = tiktokPreview.win.getContentSize();
    const clip = (value, limit) => Math.min(limit, Math.max(0, Math.round(value)));
    const x = clip(bounds.x, width);
    const y = clip(bounds.y, height);
    tiktokPreview.view.setBounds({ x, y, width: clip(bounds.width, width - x), height: clip(bounds.height, height - y) });
  }

  function tikTokSession() {
    if (!tiktokPreviewSession) {
      tiktokPreviewSession = session.fromPartition('frame-tiktok-preview');
      tiktokPreviewSession.setPermissionCheckHandler(() => false);
      tiktokPreviewSession.setPermissionRequestHandler((_, __, callback) => callback(false));
      tiktokPreviewSession.on('will-download', event => event.preventDefault());
    }
    return tiktokPreviewSession;
  }

  function startTikTokCanvas(id, link, playing, time, muted) {
    if (!Number.isSafeInteger(id) || id < 1) return;
    const existing = tiktokCanvases.get(id);
    if (existing) {
      existing.setVisible(true);
      return;
    }
    const win = mainWindow;
    const send = (channel, payload) => {
      if (!win.isDestroyed() && tiktokCanvases.has(id)) win.webContents.send(channel, id, payload);
    };
    tiktokCanvases.set(id, createTikTokCanvas({
      url: tikTokVideoURL(link),
      session: tikTokSession(),
      allowNavigation: allowTikTokNavigation,
      playing: playing === true,
      time: Number.isFinite(time) ? Math.max(0, time) : 0,
      muted: muted !== false,
      onFrame: image => send('frame:tiktok-canvas-frame', image),
      onStatus: status => send('frame:tiktok-canvas-status', status),
    }));
  }

  function closeTikTokCanvas(id) {
    const canvas = tiktokCanvases.get(id);
    tiktokCanvases.delete(id);
    canvas?.close();
  }

  function closeTikTokPlayers() {
    closeTikTokPreview();
    for (const id of tiktokCanvases.keys()) closeTikTokCanvas(id);
  }

  function openTikTokPreview(link, bounds) {
    const url = tikTokVideoURL(link);
    closeTikTokPreview();
    const view = new WebContentsView({
      webPreferences: { session: tikTokSession(), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const contents = view.webContents;
    const win = mainWindow;
    const preview = { view, win };
    tiktokPreview = preview;
    view.setVisible(false);
    win.contentView.addChildView(view);
    setTikTokPreviewBounds(bounds);

    const notify = (state, message) => {
      if (tiktokPreview !== preview || win.isDestroyed()) return;
      view.setVisible(state === 'ready');
      win.webContents.send('frame:tiktok-preview', { state, message });
    };
    allowTikTokNavigation(contents);
    contents.on('did-navigate', (_, __, code) => {
      if (code >= 400) notify('error', 'TikTok could not load this page (HTTP ' + code + ').');
      else notify('ready');
    });
    contents.on('render-process-gone', () => notify('error', 'The TikTok preview stopped. Try reloading it.'));
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && tiktokPreview === preview) {
        event.preventDefault();
        win.webContents.send('frame:tiktok-preview', { state: 'close' });
        closeTikTokPreview();
      }
    });
    contents.loadURL(url.href).catch(() => notify('error', 'TikTok could not load this page. Try reloading it.'));
  }

  async function discard(title, action) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', title, message: 'This board has unsaved changes.',
      buttons: ['Keep editing', action], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1;
  }

  async function openBoard(filePath) {
    if (!isBoardPath(filePath)) throw new Error('Choose a .frame or .purgif board.');
    const absolutePath = path.resolve(filePath);
    let data;
    try {
      data = JSON.parse(await fs.readFile(absolutePath, 'utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error('This board file could not be read.');
      throw error;
    }
    const scene = readScene(data, path.dirname(absolutePath));
    remember(absolutePath);
    return { scene: { ...scene, elements: scene.elements.map(playable) }, filePath: absolutePath };
  }

  async function saveBoard(filePath, scene, saveAs) {
    if (saveAs || !filePath || !filePath.toLowerCase().endsWith('.frame')) {
      const suggested = filePath ? path.parse(filePath) : { dir: '', name: 'Untitled board' };
      const result = await dialog.showSaveDialog(mainWindow, {
        title: 'Save board', defaultPath: path.join(suggested.dir, suggested.name + '.frame'),
        filters: [{ name: 'Frame board', extensions: ['frame'] }],
      });
      if (result.canceled || !result.filePath) return null;
      filePath = result.filePath;
      if (!filePath.toLowerCase().endsWith('.frame')) filePath += '.frame';
    }
    const temp = path.join(path.dirname(filePath), '.' + randomUUID() + '.tmp');
    try {
      await fs.writeFile(temp, JSON.stringify(scene), { flag: 'wx' });
      await fs.rename(temp, filePath);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
    remember(filePath);
    return filePath;
  }

  function registerIPC() {
    const trusted = event => mainWindow && event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame && event.senderFrame.url === indexURL;
    const handle = (channel, action) => ipcMain.handle('frame:' + channel, (event, ...args) => {
      if (!trusted(event)) throw new Error('Unavailable outside the Frame workspace.');
      return action(...args);
    });

    handle('window-state', windowState);
    handle('report-bug', () => {
      const url = new URL('https://github.com/youngmin2k/Frame/issues/new');
      url.searchParams.set('body', '### Steps to reproduce\n\n1. \n2. \n\n### Expected behavior\n\n\n### What happened\n\n\n### Frame version\n\n' +
        app.getVersion() + '\n\n### Screenshots or logs (optional)\n');
      return shell.openExternal(url.href);
    });
    handle('window-action', action => {
      if (action === 'minimize') mainWindow.minimize();
      if (action === 'maximize') {
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        else mainWindow.maximize();
      }
      if (action === 'close') mainWindow.close();
      if (action === 'pin') {
        const pinned = !mainWindow.isAlwaysOnTop();
        mainWindow.setAlwaysOnTop(pinned);
        store.set('alwaysOnTop', pinned);
      }
    });
    handle('dirty', value => { dirty = value === true; });
    handle('discard', action => discard('Unsaved board', action));
    handle('player-origin', () => playerOrigin);
    handle('select-board', async () => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Open board', properties: ['openFile'],
        filters: [{ name: 'Frame and AnimRef boards', extensions: boardExtensions }],
      });
      return result.canceled ? null : openBoard(result.filePaths[0]);
    });
    handle('open-board', openBoard);
    handle('save-board', saveBoard);
    handle('select-media', async () => {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Add media', properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images, GIFs and video', extensions: mediaExtensions }],
      });
      return result.canceled ? [] : result.filePaths.map(file => playable(describeMedia(file))).filter(Boolean);
    });
    handle('drop-files', files => {
      const board = files.find(isBoardPath);
      const items = files.filter(file => !isBoardPath(file)).map(file => playable(describeMedia(file))).filter(Boolean);
      return { board, items, skipped: files.length - items.length - Number(Boolean(board)) };
    });
    handle('resolve-link', resolveMediaLink);
    handle('open-website', link => {
      const url = webURL(link);
      if (!url) throw new Error('Enter a valid website URL.');
      return shell.openExternal(url.href);
    });
    handle('preview-tiktok', openTikTokPreview);
    handle('preview-tiktok-bounds', setTikTokPreviewBounds);
    handle('preview-tiktok-close', closeTikTokPreview);
    handle('tiktok-canvas-start', startTikTokCanvas);
    handle('tiktok-canvas-hide', id => tiktokCanvases.get(id)?.setVisible(false));
    handle('tiktok-canvas-close', closeTikTokCanvas);
    handle('tiktok-canvas-control', (id, type, value) => tiktokCanvases.get(id)?.control(type, value));
    handle('copy', elements => {
      clipboard.writeBuffer(boardClipboard, Buffer.from(JSON.stringify({ format: 'frame', elements })));
    });
    handle('paste', () => {
      const rawItems = clipboard.readBuffer(boardClipboard);
      if (rawItems.length) {
        try {
          return { items: readScene(JSON.parse(rawItems.toString('utf8'))).elements.map(playable) };
        } catch {
          return null;
        }
      }
      const raw = clipboard.read('FileNameW');
      if (raw) {
        const media = describeMedia(raw.replace(/\0/g, ''));
        if (media) return playable(media);
      }
      const image = clipboard.readImage();
      if (!image.isEmpty()) return describeMedia(image.toDataURL());
      const text = clipboard.readText();
      return webURL(text.trim()) ? resolveMediaLink(text) : describeMedia(text, 'text');
    });
    handle('menu', (kind, options) => {
      const command = (label, id, extra = {}) => ({
        label, click: () => mainWindow.webContents.send('frame:command', id), ...extra,
      });
      const divider = { type: 'separator' };
      const recent = store.get('recent').map(file => command(path.basename(file), 'open-path', {
        sublabel: file,
        click: () => mainWindow.webContents.send('frame:command', 'open-path', file),
      }));
      const boardMenu = [
        command('New board', 'new'), command('Open board…', 'open'),
        { label: 'Open recent', submenu: recent, enabled: recent.length > 0 },
        divider, command('Undo', 'undo', { enabled: options.canUndo === true }),
        command('Redo', 'redo', { enabled: options.canRedo === true }),
        divider, command('Save board', 'save'), command('Save board as…', 'save-as'),
        divider, command('Organize board…', 'organize'), command('Board Health…', 'board-health'),
        command('Keyboard shortcuts…', 'help'),
      ];
      const itemMenu = [
        command('Paste', 'paste'),
        command('Copy references', 'copy', { enabled: options.selected === true }),
        command('Duplicate references', 'duplicate', { enabled: options.selected === true }),
        command('Add media…', 'media'),
        command('Add link…', 'link'),
        command('Replace with link…', 'replace-link', { visible: options.replace === true }),
        command('Open original in browser', 'open-original', { visible: options.openOriginal === true }),
        command('Arrange…', 'arrange-selection', { visible: options.canArrange === true }),
        command('Edit tags…', 'tag-selection', { visible: options.selected === true }),
        command(options.unlockSelection ? 'Unlock position' : 'Lock position', 'lock-selection', { visible: options.canLock === true }),
        command(options.offlineSaved ? 'Remove offline preview' : 'Save offline preview', 'context-offline-reference', { visible: options.offlineAvailable === true }),
        command('Add note…', 'note'),
        divider,
        command('Edit video loop…', 'trim', { visible: options.video === true }),
        command('Edit note…', 'note-edit', { visible: options.note === true }),
        command(options.sectionSelected ? 'Delete section' : 'Delete reference', 'delete', {
          enabled: options.sectionSelected === true || options.selected === true,
        }),
        command('Fit board to window', 'fit'),
      ];
      Menu.buildFromTemplate(kind === 'board' ? boardMenu : itemMenu).popup({
        window: mainWindow, x: Math.round(options.x), y: Math.round(options.y),
      });
    });
  }
}

function isBoardPath(filePath) {
  return typeof filePath === 'string' && boardExtensions.includes(path.extname(filePath).slice(1).toLowerCase());
}

function tikTokVideoURL(link) {
  const media = describeMedia(link);
  if (media?.type !== 'tiktok') throw new Error('Choose a TikTok video.');
  const original = new URL(media.path);
  return new URL(/^\/@[^/]+\/video\//.test(original.pathname) ?
    original.pathname : '/@_/video/' + media.videoId, 'https://www.tiktok.com');
}

function allowTikTokNavigation(contents) {
  const allowTikTok = (event, target) => {
    const destination = webURL(event.url || target);
    if (destination?.protocol !== 'https:' || !['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(destination.hostname)) {
      event.preventDefault();
    }
  };
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', allowTikTok);
  contents.on('will-redirect', (event, target, _, isMainFrame) => {
    if (event.isMainFrame ?? isMainFrame) allowTikTok(event, target);
  });
}

async function resolveMediaLink(value, hint) {
  const url = webURL(value.trim());
  if (!url) return null;
  const direct = describeMedia(url.href);
  if (direct) return direct;
  if (isTikTokShortLink(url)) return resolveTikTokShortLink(url);

  if (hint === 'video' || hint === 'image') return describeMedia(url.href, hint);
  const signal = AbortSignal.timeout(6000);
  try {
    const head = await net.fetch(url.href, { method: 'HEAD', signal });
    let contentType = head.ok ? head.headers.get('content-type') : null;
    if (!contentType || /^application\/octet-stream/i.test(contentType)) {
      const probe = await net.fetch(url.href, { headers: { Range: 'bytes=0-0' }, signal });
      contentType = probe.ok ? probe.headers.get('content-type') : null;
      await probe.body?.cancel();
    }
    const type = /^(image|video)\//i.exec(contentType || '')?.[1].toLowerCase();
    return type ? describeMedia(url.href, type) : null;
  } catch {
    return null;
  }
}

async function resolveTikTokShortLink(url) {
  const signal = AbortSignal.timeout(6000);
  try {
    for (let hop = 0; hop < 5; hop++) {
      const location = await readRedirect(url, signal);
      if (!location) break;
      url = new URL(location, url);
      if (url.protocol !== 'https:') break;
      const media = describeMedia(url.href);
      if (media?.type === 'tiktok') return media;
      if (!isTikTokShortLink(url)) break;
    }
  } catch {
    // The full video URL can still be used when the share redirect fails.
  }
  throw new Error('Could not resolve the TikTok share link. Open it in your browser and copy the full TikTok video URL.');
}

async function readRedirect(url, signal) {
  signal.throwIfAborted();
  const request = net.request({ url: url.href, redirect: 'manual' });
  let onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      request.once('redirect', (_, __, location) => resolve(location));
      request.once('response', () => resolve(null));
      request.once('error', reject);
      request.end();
    });
  } finally {
    signal.removeEventListener('abort', onAbort);
    request.abort();
  }
}

async function startPlayerServer() {
  const assets = new Map(await Promise.all([
    ['/youtube.html', 'text/html'],
    ['/youtube.js', 'text/javascript'],
    ['/youtube.css', 'text/css'],
  ].map(async ([route, type]) => [route, { type, body: await fs.readFile(path.join(__dirname, route.slice(1))) }])));
  const server = http.createServer((request, response) => {
    const route = request.url?.split('?')[0];
    const asset = assets.get(route);
    if (request.method !== 'GET' || !asset || request.headers.host !== '127.0.0.1:' + server.address().port) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': asset.type + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' https://www.youtube.com https://s.ytimg.com; style-src 'self'; frame-src https://www.youtube.com; base-uri 'none'",
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
    }).end(asset.body);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.unref();
}
