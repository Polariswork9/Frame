'use strict';

function createFrameColorPicker(dialog, copyColor, pickScreenColor) {
  const form = dialog.querySelector('form');
  const title = dialog.querySelector('h2');
  const area = dialog.querySelector('#picker-area');
  const thumb = area.firstElementChild;
  const hue = dialog.querySelector('#picker-hue');
  const hex = dialog.querySelector('#picker-hex');
  const applyButton = dialog.querySelector('#picker-apply');
  const noneButton = dialog.querySelector('#picker-none');
  const noneHint = dialog.querySelector('#picker-none-hint');
  const eyedropper = dialog.querySelector('#picker-eyedropper');
  const sampleStatus = dialog.querySelector('#picker-sample-status');
  eyedropper.hidden = !pickScreenColor && typeof window.EyeDropper !== 'function';
  let session;
  let sampling;
  let color;
  let h = 0;
  let s = 0;
  let v = 0;

  function normalize(value) {
    const digits = value.replace(/^#/, '').toLowerCase();
    if (/^[a-f0-9]{6}$/.test(digits)) return '#' + digits;
    if (/^[a-f0-9]{3}$/.test(digits)) return '#' + [...digits].map(digit => digit.repeat(2)).join('');
    return null;
  }

  function readHex(value) {
    const [r, g, b] = [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16) / 255);
    v = Math.max(r, g, b);
    const delta = v - Math.min(r, g, b);
    s = v ? delta / v : 0;
    if (!delta) return;
    const sector = v === r ? (g - b) / delta : v === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    h = ((sector * 60) + 360) % 360;
  }

  function toHex() {
    const chroma = v * s;
    const sector = h / 60;
    const second = chroma * (1 - Math.abs(sector % 2 - 1));
    const rgb = [[chroma, second, 0], [second, chroma, 0], [0, chroma, second],
      [0, second, chroma], [second, 0, chroma], [chroma, 0, second]][Math.floor(sector)];
    return '#' + rgb.map(value => Math.round((value + v - chroma) * 255).toString(16).padStart(2, '0')).join('');
  }

  function render() {
    area.style.setProperty('--color-area-background',
      `linear-gradient(transparent, #000), linear-gradient(90deg, #fff, hsl(${h} 100% 50%))`);
    thumb.style.left = `${s * 100}%`;
    thumb.style.top = `${(1 - v) * 100}%`;
    dialog.style.setProperty('--color-picker-color', color);
    hue.value = Math.min(359, Math.round(h));
  }

  function updateFromArea() {
    color = toHex();
    hex.value = color.toUpperCase();
    applyButton.disabled = false;
    render();
    session.preview?.(color);
  }

  function updatePointer(event) {
    const bounds = area.getBoundingClientRect();
    s = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    v = Math.max(0, Math.min(1, 1 - (event.clientY - bounds.top) / bounds.height));
    updateFromArea();
  }

  area.addEventListener('pointerdown', event => {
    if (!session || !event.isPrimary || event.button !== 0) return;
    area.setPointerCapture(event.pointerId);
    updatePointer(event);
  });
  area.addEventListener('pointermove', event => {
    if (session && area.hasPointerCapture(event.pointerId)) updatePointer(event);
  });
  area.addEventListener('keydown', event => {
    if (!session || !['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? .1 : .01;
    s = Math.max(0, Math.min(1, s + ({ ArrowRight: step, ArrowLeft: -step }[event.key] || 0)));
    v = Math.max(0, Math.min(1, v + ({ ArrowUp: step, ArrowDown: -step }[event.key] || 0)));
    updateFromArea();
  });
  hue.addEventListener('input', () => {
    if (!session) return;
    h = hue.valueAsNumber;
    updateFromArea();
  });
  function updateFromHex() {
    if (!session) return;
    const valid = normalize(hex.value);
    applyButton.disabled = !valid;
    if (!valid) return;
    color = valid;
    readHex(color);
    render();
    session.preview?.(color);
  }
  hex.addEventListener('input', updateFromHex);
  hex.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (!applyButton.disabled) form.requestSubmit();
  });

  eyedropper.addEventListener('click', async () => {
    if (!session || sampling) return;
    const current = session;
    sampling = new AbortController();
    eyedropper.disabled = true;
    reportSample('Click a color on screen. Press Esc to cancel.');
    document.body.classList.add('screen-sampling');
    try {
      const signal = sampling.signal;
      const value = pickScreenColor ? await pickScreenColor(signal) : (await new window.EyeDropper().open({ signal })).sRGBHex;
      if (session !== current) return;
      if (!value || signal.aborted) {
        sampleStatus.hidden = true;
        place();
        return;
      }
      const picked = value.toUpperCase();
      hex.value = picked;
      updateFromHex();
      hex.focus({ preventScroll: true });
      try {
        await copyColor(picked);
        if (session === current) reportSample('Copied ' + picked);
      } catch {
        if (session === current) reportSample('Color sampled. Could not copy the HEX value.', true);
      }
    } catch (error) {
      if (session === current && error.name !== 'AbortError') reportSample('Could not pick a screen color.', true);
      else if (session === current) { sampleStatus.hidden = true; place(); }
    } finally {
      sampling = null;
      eyedropper.disabled = false;
      document.body.classList.remove('screen-sampling');
    }
  });

  function reportSample(message, failed = false) {
    sampleStatus.textContent = message;
    sampleStatus.toggleAttribute('data-error', failed);
    sampleStatus.hidden = false;
    place();
  }

  function finish(commit, selection = color) {
    if (!session) return;
    const { apply, cancel } = session;
    session = null;
    sampling?.abort();
    if (dialog.open) dialog.close();
    if (commit) apply(selection);
    else cancel?.();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const selected = normalize(hex.value);
    if (selected) {
      color = selected;
      finish(true);
    }
  });
  dialog.querySelector('#picker-cancel').addEventListener('click', () => finish(false));
  noneButton.addEventListener('click', () => finish(true, null));
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (sampling) sampling.abort();
    else finish(false);
  });
  dialog.addEventListener('close', () => { if (!dialog.open) finish(false); });

  function place() {
    const { top, bottom, left } = session.anchor.getBoundingClientRect();
    const edge = 8;
    const x = Math.min(Math.max(edge, left), innerWidth - dialog.offsetWidth - edge);
    const above = top - dialog.offsetHeight - edge;
    const y = above >= edge ? above : Math.min(bottom + edge, innerHeight - dialog.offsetHeight - edge);
    dialog.style.setProperty('--picker-left', `${Math.max(edge, x)}px`);
    dialog.style.setProperty('--picker-top', `${Math.max(edge, y)}px`);
  }
  window.addEventListener('resize', () => { if (session && dialog.open) place(); });

  return {
    open(options) {
      if (session) finish(false);
      session = options;
      h = 0;
      color = normalize(options.anchor.value) || '#000000';
      readHex(color);
      title.textContent = options.title;
      noneButton.hidden = !options.none;
      noneButton.disabled = Boolean(options.none?.reason);
      noneHint.textContent = options.none?.reason || '';
      noneHint.hidden = !options.none?.reason;
      sampleStatus.hidden = true;
      hex.value = color.toUpperCase();
      applyButton.disabled = false;
      render();
      dialog.showModal();
      place();
    },
  };
}
