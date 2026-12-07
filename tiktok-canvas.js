'use strict';

const { BrowserWindow } = require('electron');

const pageWidth = 940;
const pageHeight = 700;
const sampleInterval = 180;
const initialTimeout = 25000;
const worldId = 1001;
const videoOnlyStyles = `
  [data-e2e="feed-video"] :is([class*="--DivMediaCardOverlay"], [class*="--DivVideoProgressContainer"]) {
    display: none !important;
  }
`;

function sampleVideo(settings) {
  if (!location.pathname.split('/').includes(settings.postId)) return null;
  const candidates = [...document.querySelectorAll('video')].flatMap(video => {
    const rect = video.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(innerWidth, rect.right);
    const bottom = Math.min(innerHeight, rect.bottom);
    if (right - left < 60 || bottom - top < 100 || !video.checkVisibility()) return [];
    return [{ video, rect, area: (right - left) * (bottom - top) }];
  });
  const candidate = candidates.sort((a, b) => b.area - a.area)[0];
  if (!candidate) return null;

  const { video, rect } = candidate;
  if (video.muted !== settings.muted) video.muted = settings.muted;
  if (!settings.playing && !video.paused) video.pause();
  if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration) || video.duration <= 0) return null;

  const [start, end] = settings.range.map(percent => percent * video.duration / 100);
  if (Number.isFinite(settings.seek)) {
    video.currentTime = settings.seek * video.duration / 100;
  } else if (settings.playing && settings.loop && !video.seeking &&
      (video.currentTime < start - 0.12 || video.currentTime >= end || video.ended)) {
    video.currentTime = start;
  }
  if (settings.playing && video.paused && !video.ended) {
    video.play().catch(() => {});
  }

  const width = video.videoWidth;
  const height = video.videoHeight;
  const fit = getComputedStyle(video).objectFit;
  const scale = Math.min(rect.width / width, rect.height / height);
  const displayWidth = fit === 'contain' || fit === 'scale-down' ? width * scale : rect.width;
  const displayHeight = fit === 'contain' || fit === 'scale-down' ? height * scale : rect.height;
  const left = rect.left + (rect.width - displayWidth) / 2;
  const top = rect.top + (rect.height - displayHeight) / 2;
  return {
    bounds: { left, top, right: left + displayWidth, bottom: top + displayHeight },
    width, height, duration: video.duration, time: video.currentTime, paused: video.paused, ended: video.ended,
  };
}

function createTikTokCanvas({ url, session, allowNavigation, onFrame, onStatus, playing, time, muted }) {
  const window = new BrowserWindow({
    width: pageWidth, height: pageHeight, frame: false, useContentSize: true,
    show: false, focusable: false, skipTaskbar: true,
    webPreferences: {
      session, offscreen: true, backgroundThrottling: false,
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  const contents = window.webContents;
  const settings = { postId: url.pathname.split('/').filter(Boolean).at(-1), playing, muted, range: [0, 100], loop: true, seek: null };
  let restoreTime = time;
  let captureBounds;
  let timer;
  let active = true;
  let loaded = false;
  let destroyed = false;
  let ticking = false;
  let ended = false;
  let deadline = Date.now() + initialTimeout;

  contents.setAudioMuted(muted);
  contents.setFrameRate(20);
  allowNavigation(contents);

  function execute(settings) {
    const code = '(' + sampleVideo.toString() + ')(' + JSON.stringify(settings) + ')';
    return contents.executeJavaScriptInIsolatedWorld(worldId, [{ code }]);
  }

  function close() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer);
    if (!window.isDestroyed()) window.destroy();
  }

  function fail(message) {
    if (destroyed) return;
    close();
    onStatus({ state: 'error', message });
  }

  function schedule(delay = sampleInterval) {
    if (timer || ticking || !loaded || !active || destroyed) return;
    timer = setTimeout(tick, delay);
  }

  async function tick() {
    timer = null;
    ticking = true;
    const seek = settings.seek;
    try {
      const result = await execute(settings);
      if (!active || destroyed) return;
      if (result) {
        if (restoreTime > 0 && seek === null) {
          settings.seek = Math.min(100, restoreTime / result.duration * 100);
          restoreTime = 0;
        } else if (seek !== null && settings.seek === seek) {
          settings.seek = null;
          restoreTime = 0;
        }
        const first = !captureBounds;
        captureBounds = result.bounds;
        ended = result.ended && !settings.loop;
        if (ended) settings.playing = false;
        onStatus({ state: 'video', width: result.width, height: result.height, duration: result.duration, time: result.time, ended });
        if (first || result.paused) contents.invalidate();
      } else if (!captureBounds && Date.now() > deadline) {
        fail('TikTok has not made this video available here.');
      }
    } catch {
      if (active && Date.now() > deadline) fail('TikTok could not load this video.');
    } finally {
      ticking = false;
      schedule();
    }
  }

  contents.on('paint', (_, __, image) => {
    if (!active || destroyed || !captureBounds || image.isEmpty()) return;
    const { width, height } = image.getSize();
    const xScale = width / pageWidth;
    const yScale = height / pageHeight;
    const clip = (position, limit) => Math.max(0, Math.min(limit, Math.round(position)));
    const x = clip(captureBounds.left * xScale, width);
    const y = clip(captureBounds.top * yScale, height);
    const right = clip(captureBounds.right * xScale, width);
    const bottom = clip(captureBounds.bottom * yScale, height);
    if (right <= x || bottom <= y) return;
    onFrame(image.crop({ x, y, width: right - x, height: bottom - y }).toJPEG(78));
  });

  contents.on('dom-ready', async () => {
    if (destroyed) return;
    loaded = false;
    captureBounds = null;
    try {
      await contents.insertCSS(videoOnlyStyles, { cssOrigin: 'user' });
      if (destroyed) return;
      loaded = true;
      schedule(0);
    } catch {
      fail('TikTok could not prepare the video preview.');
    }
  });
  contents.on('did-navigate', (_, __, code) => {
    if (code >= 400) fail('TikTok could not load this video (HTTP ' + code + ').');
  });
  contents.on('render-process-gone', () => fail('The TikTok player stopped.'));
  contents.loadURL(url.href).catch(() => fail('TikTok could not load this video.'));

  return {
    close,
    setVisible(visible) {
      if (destroyed || active === visible) return;
      active = visible;
      if (active) {
        deadline = Date.now() + initialTimeout;
        contents.startPainting();
        schedule(0);
      } else {
        clearTimeout(timer);
        timer = null;
        contents.stopPainting();
        if (loaded) execute({ ...settings, seek: null, playing: false }).catch(() => {});
      }
    },
    control(type, value) {
      if (destroyed) return;
      if (type === 'play') {
        settings.playing = value === true;
        if (settings.playing && ended && settings.seek === null) settings.seek = 0;
      }
      if (type === 'seek' && Number.isFinite(value)) settings.seek = Math.max(0, Math.min(100, value));
      if (type === 'mute') {
        settings.muted = value !== false;
        contents.setAudioMuted(settings.muted);
      }
      if (type === 'loop' && Array.isArray(value?.range) && value.range.length === 2 &&
        value.range.every(percent => Number.isFinite(percent) && percent >= 0 && percent <= 100)) {
        settings.range = value.range;
        settings.loop = value.enabled === true;
      }
      schedule(0);
    },
  };
}

module.exports = { createTikTokCanvas };
