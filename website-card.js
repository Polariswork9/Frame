'use strict';

function createWebsiteCards({ api, setIcon, canInteract, isPinterestLink, isXPostLink, notify }) {
  const width = 960;
  const height = 540;
  const queue = new Set();
  const snapshots = new Map();
  let capturing = false;
  let hovered;
  let hoverTimer;
  let idleTimer;
  let active;
  let nextSession = 0;
  let switching = Promise.resolve();
  let requested;
  let opening;

  function mount(item) {
    const url = new URL(item.path);
    const pin = isPinterestLink(item.path);
    const canCapture = api.captureWebsite && url.protocol === 'https:' && !pin && !isXPostLink(item.path);
    item.media.className = 'ui-card mixed-card website-card';
    const preview = document.createElement('div');
    preview.className = 'website-preview';
    item.websitePreview = preview;
    const icon = document.createElement('i');
    setIcon(icon, 'website');
    icon.firstElementChild.classList.add('ui-icon--lg');
    preview.append(icon);
    if (item.thumbnail) {
      const thumbnail = document.createElement('img');
      thumbnail.alt = '';
      thumbnail.loading = 'lazy';
      thumbnail.hidden = true;
      thumbnail.decoding = 'async';
      thumbnail.referrerPolicy = 'no-referrer';
      thumbnail.addEventListener('load', () => { thumbnail.hidden = false; }, { once: true });
      thumbnail.addEventListener('error', () => thumbnail.remove(), { once: true });
      thumbnail.src = item.thumbnail;
      preview.append(thumbnail);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost website-open';
    button.title = pin ? 'Open Pin' : 'Open link in browser';
    button.setAttribute('aria-label', button.title);
    const arrow = document.createElement('i');
    setIcon(arrow, 'open-link');
    button.append(arrow);
    button.addEventListener('click', () => api.openWebsite(item.path).catch(error => notify(String(error))));
    item.media.append(preview, button);
    if (item.offlinePreview) showSnapshot(item, item.offlinePreview);
    if (canCapture && api.openWebsiteSession) bindInput(item);
    return Boolean(canCapture);
  }

  function showSnapshot(item, source) {
    const preview = item.websitePreview;
    let image = preview.querySelector('.website-snapshot');
    if (!image) {
      image = document.createElement('img');
      image.alt = 'Preview of ' + item.name;
      image.className = 'website-snapshot';
      preview.prepend(image);
    }
    image.src = source;
    image.toggleAttribute('data-offline', source === item.offlinePreview);
    // Place the page over the logo/thumbnail and below the live canvas.
    preview.querySelector('i[data-icon="website"]')?.setAttribute('hidden', '');
    for (const thumbnail of preview.querySelectorAll('img:not(.website-snapshot)')) thumbnail.remove();
  }

  function visibility(item, visible) {
    if (visible && !item.websiteAttempted && !item.offlinePreview) queue.add(item);
    else queue.delete(item);
    if (!visible && hovered === item) leave(item);
  }

  function offlineChanged(item) {
    const snapshot = item.websitePreview.querySelector('.website-snapshot');
    if (item.offlinePreview) {
      queue.delete(item);
      showSnapshot(item, item.offlinePreview);
    } else if (snapshot?.hasAttribute('data-offline')) {
      const current = item.websiteFrameURL || snapshots.get(item.path);
      if (current) showSnapshot(item, current);
      else {
        snapshot.remove();
        item.websitePreview.querySelector('i[data-icon="website"]').hidden = false;
        if (api.captureWebsite && item.path.startsWith('https:') && !isPinterestLink(item.path) && !isXPostLink(item.path)) {
          item.websiteAttempted = false;
          queue.add(item);
          void flush();
        }
      }
    }
  }

  async function flush() {
    if (!queue.size || capturing || document.hidden || hovered) return;
    capturing = true;
    try {
      for (const item of queue) {
        if (document.hidden || hovered) break;
        queue.delete(item);
        if (!item.node.isConnected || item.node.hidden || item.websiteAttempted || item.offlinePreview) continue;
        item.websiteAttempted = true;
        const preview = item.websitePreview;
        preview.setAttribute('aria-busy', 'true');
        try {
          let source = snapshots.get(item.path);
          if (!source) source = 'data:image/jpeg;base64,' + await api.captureWebsite(item.path);
          snapshots.delete(item.path);
          snapshots.set(item.path, source);
          if (snapshots.size > 32) snapshots.delete(snapshots.keys().next().value);
          if (item.node.isConnected && !item.offlinePreview && !item.websiteFrameURL && active?.item !== item) showSnapshot(item, source);
        } catch {
          preview.title = 'Page preview unavailable';
        } finally {
          preview.removeAttribute('aria-busy');
        }
      }
    } finally {
      capturing = false;
    }
  }

  const eligible = item => hovered === item && item.node.isConnected && !item.node.hidden && canInteract();

  async function closeSession(current) {
    if (!current) return;
    if (active === current) active = null;
    pause(current);
    await api.controlWebsiteSession(current.id, 'close').catch(() => {});
  }

  function start(item) {
    if (!eligible(item) || item.websiteSessionFailed) return Promise.resolve(null);
    if (active?.item === item && active.running) return Promise.resolve(active);
    if (requested === item) return opening;
    requested = item;
    const connect = switching.then(async () => {
      if (!eligible(item)) return null;
      clearTimeout(idleTimer);
      if (active?.item !== item) {
        await closeSession(active);
        if (!eligible(item)) return null;
        const current = { id: ++nextSession, item, input: Promise.resolve() };
        active = current;
        item.websitePreview.setAttribute('aria-busy', 'true');
        try {
          await api.openWebsiteSession(current.id, item.path);
        } catch {
          if (active === current) active = null;
          item.websiteSessionFailed = true;
          item.websitePreview.title = 'Live preview unavailable';
          return null;
        } finally {
          item.websitePreview.removeAttribute('aria-busy');
        }
        if (!eligible(item) || active !== current) {
          await closeSession(current);
          return null;
        }
        item.websitePreview.removeAttribute('title');
      } else {
        await api.controlWebsiteSession(active.id, 'resume');
        if (!eligible(item)) {
          pause(active);
          return null;
        }
      }
      active.running = true;
      void draw(active);
      return active;
    });
    opening = connect.catch(() => null).finally(() => { if (requested === item) requested = null; });
    switching = opening;
    return opening;
  }

  function pause(current) {
    if (!current) return;
    current.running = false;
    clearTimeout(current.repaint);
    current.canvas?.remove();
    current.canvas = null;
    if (current.lastImage && current.item.node.isConnected) {
      const item = current.item;
      if (item.websiteFrameURL) URL.revokeObjectURL(item.websiteFrameURL);
      item.websiteFrameURL = URL.createObjectURL(current.lastImage);
      showSnapshot(item, item.websiteFrameURL);
      current.lastImage = null;
    }
    void api.controlWebsiteSession(current.id, 'pause').catch(() => {});
  }

  function leave(item) {
    if (hovered !== item) return;
    hovered = null;
    clearTimeout(hoverTimer);
    if (document.activeElement === item.websitePreview) item.node.closest('.board')?.focus({ preventScroll: true });
    if (active?.item === item) {
      const current = active;
      pause(current);
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        switching = switching.then(() => {
          if (active === current && !current.running && hovered !== item) return closeSession(current);
        });
      }, 8000);
    }
    void flush();
  }

  async function draw(current) {
    if (current.painting || !current.running) return;
    if (!eligible(current.item)) { leave(current.item); return; }
    current.painting = true;
    try {
      const bytes = await api.websiteSessionFrame(current.id);
      if (!current.running || !eligible(current.item)) return;
      const blob = new Blob([bytes], { type: 'image/jpeg' });
      const bitmap = await createImageBitmap(blob);
      try {
        if (!current.running || !eligible(current.item)) return;
        const canvas = current.canvas ??= document.createElement('canvas');
        if (!canvas.isConnected) {
          canvas.className = 'website-live';
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          current.item.websitePreview.append(canvas);
        }
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        current.lastImage = blob;
      } finally {
        bitmap.close();
      }
    } catch {
      return;
    } finally {
      current.painting = false;
      if (current.running) {
        current.repaint = setTimeout(() => void draw(current), performance.now() < (current.inputUntil || 0) ? 45 : 220);
      }
    }
  }

  function send(item, type, value) {
    void start(item).then(current => {
      if (!current) return;
      current.inputUntil = performance.now() + 350;
      current.input = current.input.then(async () => {
        if (!current.running || !eligible(item)) return;
        await api.controlWebsiteSession(current.id, type, value);
        clearTimeout(current.repaint);
        void draw(current);
      }).catch(() => {});
    });
  }

  function bindInput(item) {
    const preview = item.websitePreview;
    preview.tabIndex = -1;
    preview.setAttribute('aria-label', 'Interactive preview of ' + item.name);
    preview.dataset.interactive = '';
    const enter = () => {
      if (!canInteract() || hovered === item) return;
      if (hovered) leave(hovered);
      hovered = item;
      item.websiteSessionFailed = false;
      hoverTimer = setTimeout(() => void start(item), 110);
    };
    item.node.addEventListener('pointerenter', enter);
    item.node.addEventListener('pointerleave', () => leave(item));
    const modifiers = event => +event.altKey + 2 * event.ctrlKey + 4 * event.metaKey + 8 * event.shiftKey;
    const point = event => {
      const rect = preview.getBoundingClientRect();
      const scale = Math.min(rect.width / width, rect.height / height);
      return { x: (event.clientX - rect.left - (rect.width - width * scale) / 2) / scale,
        y: (event.clientY - rect.top - (rect.height - height * scale) / 2) / scale };
    };
    let pressed;
    let lastMove = -Infinity;
    const mouse = (event, type, extra) => send(item, 'mouse', { type, ...point(event), buttons: event.buttons,
      modifiers: modifiers(event), ...extra });
    preview.addEventListener('pointerdown', event => {
      const { top, left, right, bottom } = preview.getBoundingClientRect();
      const edge = Math.min(event.clientX - left, right - event.clientX, event.clientY - top, bottom - event.clientY);
      if (event.button !== 0 || modifiers(event) || edge < 6 || !canInteract()) return;
      const { x, y } = point(event);
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      enter();
      preview.focus({ preventScroll: true });
      preview.setPointerCapture(event.pointerId);
      pressed = event.pointerId;
      event.preventDefault();
      event.stopPropagation();
      mouse(event, 'mousePressed', { button: 'left', clickCount: 1 });
    });
    preview.addEventListener('pointermove', event => {
      if (!canInteract() || event.timeStamp - lastMove < 40) return;
      enter();
      lastMove = event.timeStamp;
      if (active?.running || pressed === event.pointerId) mouse(event, 'mouseMoved');
    });
    const release = event => {
      if (pressed !== event.pointerId) return;
      pressed = undefined;
      event.stopPropagation();
      mouse(event, 'mouseReleased', { button: 'left', clickCount: 1 });
    };
    preview.addEventListener('pointerup', release);
    preview.addEventListener('pointercancel', release);
    preview.addEventListener('wheel', event => {
      if (!canInteract() || event.ctrlKey || event.metaKey) return;
      enter();
      event.preventDefault();
      event.stopPropagation();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
      mouse(event, 'mouseWheel', { deltaX: event.deltaX * unit, deltaY: event.deltaY * unit });
    }, { passive: false });
    const key = event => {
      if (hovered !== item || !canInteract()) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        leave(item);
        item.node.closest('.board').focus({ preventScroll: true });
        return;
      }
      const down = event.type === 'keydown';
      const text = down && !event.ctrlKey && !event.metaKey && !event.altKey && [...event.key].length === 1 ? event.key : undefined;
      send(item, 'key', { type: down ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp', key: event.key, code: event.code,
        windowsVirtualKeyCode: event.keyCode, modifiers: modifiers(event), autoRepeat: event.repeat, text });
    };
    preview.addEventListener('keydown', key);
    preview.addEventListener('keyup', key);
  }

  function remove(item) {
    queue.delete(item);
    leave(item);
    if (active?.item === item) {
      const current = active;
      switching = switching.then(() => closeSession(current));
    }
    if (item.websiteFrameURL) URL.revokeObjectURL(item.websiteFrameURL);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && hovered) leave(hovered);
    else void flush();
  });
  window.addEventListener('blur', () => { if (hovered) leave(hovered); });
  return { mount, visibility, flush, remove, offlineChanged };
}
