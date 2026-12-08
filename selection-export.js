'use strict';

function createFrameSelectionExporter(dialog, { captureVideo, encodeCanvas, save, notify }) {
  const form = dialog.querySelector('form');
  const paddingField = dialog.querySelector('#selection-export-padding');
  const background = dialog.querySelector('#selection-export-background');
  const format = dialog.querySelector('#selection-export-format');
  const dimensions = dialog.querySelector('#selection-export-size');
  const errorLabel = dialog.querySelector('#selection-export-error');
  const submit = dialog.querySelector('#selection-export-submit');
  let selection;
  let exporting = false;

  function options() {
    const padding = paddingField.valueAsNumber;
    const { left, top, right, bottom } = selection.bounds;
    return { padding, width: Math.ceil(right - left) + 2 * padding, height: Math.ceil(bottom - top) + 2 * padding,
      format: format.value, white: background.value === 'white' || format.value === 'jpg' };
  }

  function update() {
    if (!selection) return;
    background.options[0].disabled = format.value === 'jpg';
    if (format.value === 'jpg') background.value = 'white';
    const { width, height } = options();
    const validPadding = paddingField.validity.valid;
    const fits = width <= 16384 && height <= 16384 && width * height <= 64000000;
    dimensions.textContent = validPadding ? `${width} × ${height} px` : 'Enter a padding from 0 to 4096 px.';
    errorLabel.hidden = !validPadding || fits;
    errorLabel.textContent = 'The selection is too large. Reduce the padding or resize the selection.';
    submit.disabled = exporting || !validPadding || !fits;
  }

  form.addEventListener('input', update);
  dialog.addEventListener('close', () => { if (!dialog.open) selection = null; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selection || submit.disabled || exporting) return;
    const current = selection;
    const config = options();
    exporting = true;
    let failure;
    update();
    dimensions.textContent = 'Rendering selection…';
    try {
      const theme = getComputedStyle(dialog);
      const { canvas, placeholders } = await drawSelection(current, { ...config, surface: theme.backgroundColor, foreground: theme.color },
        captureVideo, () => selection !== current || !dialog.open);
      if (selection !== current || !dialog.open) return;
      const blob = await encodeCanvas(canvas, config.format);
      if (selection !== current || !dialog.open) return;
      const path = await save(blob, config.format);
      if (path && selection === current && dialog.open) {
        dialog.close();
        notify(placeholders ? `Selection exported · ${placeholders} unavailable ${placeholders === 1 ? 'preview' : 'previews'} shown as cards` :
          `Selection exported · ${config.width} × ${config.height}`);
      }
    } catch (error) {
      failure = String(error.message || error);
    } finally {
      exporting = false;
      if (selection === current && dialog.open) {
        update();
        if (failure) {
          errorLabel.textContent = failure;
          errorLabel.hidden = false;
        }
      }
    }
  });

  return {
    open(items, bounds, scale) {
      if (exporting || !items.length) return;
      selection = { bounds, scale, cards: items.map(item => ({ item, x: item.x, y: item.y, width: item.width, height: item.height })) };
      update();
      dialog.showModal();
    },
  };
}

async function drawSelection(selection, options, captureVideo, cancelled) {
  const canvas = document.createElement('canvas');
  canvas.width = options.width;
  canvas.height = options.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The selection is too large to render.');
  if (options.white) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  await document.fonts.ready;
  const probe = document.createElement('canvas');
  probe.width = probe.height = 1;
  const test = probe.getContext('2d', { willReadFrequently: true });
  let placeholders = 0;
  for (const card of selection.cards) {
    if (cancelled()) break;
    const { item, width, height } = card;
    const x = options.padding + card.x - selection.bounds.left;
    const y = options.padding + card.y - selection.bounds.top;
    const style = getComputedStyle(item.media);
    const radius = item.type === 'drawing' ? 0 : (parseFloat(getComputedStyle(item.node).borderTopLeftRadius) || 0) * selection.scale;
    context.save();
    try {
      context.translate(x, y);
      context.beginPath();
      context.roundRect(0, 0, width, height, Math.min(radius, width / 2, height / 2));
      context.clip();
      if (item.type === 'text') {
        context.fillStyle = item.noteFill || unselectedNoteColor(item.media);
        context.fillRect(0, 0, width, height);
        drawExportText(context, item.path, style, width, height);
        continue;
      }
      if (item.type === 'drawing') {
        context.save();
        context.globalAlpha = item.opacity ?? 1;
        context.drawImage(item.media, 0, 0, width, height);
        context.restore();
        if (item.shapeLabel && item.labelNode) {
          const label = item.labelNode.getBoundingClientRect();
          const cardBounds = item.node.getBoundingClientRect();
          context.translate((label.left - cardBounds.left) / selection.scale, (label.top - cardBounds.top) / selection.scale);
          drawExportText(context, item.shapeLabel, getComputedStyle(item.labelNode), label.width / selection.scale, label.height / selection.scale, true);
        }
        continue;
      }
      const source = await exportCardSource(item, captureVideo, test);
      if (cancelled()) {
        if (source instanceof ImageBitmap) source.close();
        break;
      }
      if (!source) {
        if (!['file', 'audio'].includes(item.type)) placeholders++;
        drawExportCardLabel(context, item, width, height, options);
        continue;
      }
      try {
        if (item.type === 'model' || item.type === 'website') {
          context.fillStyle = item.type === 'website' ? getComputedStyle(item.websitePreview).backgroundColor : style.backgroundColor;
          context.fillRect(0, 0, width, height);
        }
        const [naturalWidth, naturalHeight] = exportSourceSize(source);
        const fit = item.type === 'website' && source.matches?.('img:not(.website-snapshot)') ? Math.max : Math.min;
        const scale = fit(width / naturalWidth, height / naturalHeight);
        const drawnWidth = naturalWidth * scale;
        const drawnHeight = naturalHeight * scale;
        context.drawImage(source, (width - drawnWidth) / 2, (height - drawnHeight) / 2, drawnWidth, drawnHeight);
      } finally {
        if (source instanceof ImageBitmap) source.close();
      }
    } finally {
      context.restore();
    }
  }
  return { canvas, placeholders };
}

function unselectedNoteColor(media) {
  const probe = document.createElement('span');
  probe.style.backgroundColor = 'var(--note-background)';
  media.append(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}

function exportSourceSize(source) {
  return [source.naturalWidth ?? source.videoWidth ?? source.width, source.naturalHeight ?? source.videoHeight ?? source.height];
}

function isExportable(source, test) {
  if (!source || exportSourceSize(source).some(size => !size) || source instanceof HTMLVideoElement && source.readyState < 2) return false;
  test.canvas.width = 1;
  try {
    test.drawImage(source, 0, 0, 1, 1);
    test.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

async function exportCardSource(item, captureVideo, test) {
  if (item.type === 'image') {
    if (isExportable(item.media, test)) return item.media;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.src = item.src;
    try {
      await Promise.race([image.decode(), new Promise((_, reject) => setTimeout(reject, 5000))]);
      return isExportable(image, test) ? image : null;
    } catch {
      image.removeAttribute('src');
      return null;
    }
  }
  if (item.type === 'website') {
    return [...item.websitePreview.querySelectorAll('canvas, img:not([hidden])')].reverse().find(source => isExportable(source, test));
  }
  if (item.type === 'model') return item.disposeMedia && isExportable(item.media, test) ? item.media : null;
  const hasWebFrame = item.videoHasFrame && item.media instanceof HTMLCanvasElement;
  if (hasWebFrame || item.media instanceof HTMLVideoElement) {
    if (isExportable(item.media, test)) return item.media;
  }
  if (['video', 'youtube', 'webvideo', 'tiktok'].includes(item.type)) {
    const still = item.node.querySelector('.native-video-still, .offline-video-poster:not([hidden])');
    if (isExportable(still, test)) return still;
    try { return await captureVideo(item); } catch { /* Try the card's poster. */ }
    if (isExportable(item.poster, test)) return item.poster;
  }
  return null;
}

function drawExportCardLabel(context, item, width, height, { surface, foreground }) {
  const style = getComputedStyle(item.media);
  context.fillStyle = surface;
  context.fillRect(0, 0, width, height);
  context.fillStyle = foreground;
  context.font = `500 14px ${style.fontFamily}`;
  context.textBaseline = 'top';
  const title = (item.name || item.type).slice(0, 90);
  if (width > 24 && height > 24) context.fillText(title, 12, 12, width - 24);
  if (item.type === 'file' || item.type === 'audio') {
    context.font = `400 12px ${style.fontFamily}`;
    if (width > 24 && height > 45) context.fillText(item.type === 'audio' ? 'Audio' : 'File', 12, 33, width - 24);
  }
}

function drawExportText(context, text, style, width, height, verticallyCentered = false) {
  const paddingX = parseFloat(style.paddingLeft) || 0;
  const paddingY = parseFloat(style.paddingTop) || 0;
  const lineWidth = width - paddingX * 2;
  if (lineWidth <= 0) return;
  context.save();
  context.beginPath();
  context.rect(0, 0, width, height);
  context.clip();
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.fillStyle = style.color;
  context.textAlign = style.textAlign === 'center' ? 'center' : ['right', 'end'].includes(style.textAlign) ? 'right' : 'left';
  context.textBaseline = 'middle';
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.35;
  const lines = [];
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const token of paragraph.match(/\S+|\s+/gu) || []) {
      if (line && context.measureText(line + token).width > lineWidth && token.trim()) {
        lines.push(line.trimEnd());
        line = '';
      }
      if (context.measureText(token).width <= lineWidth || !token.trim()) {
        line += token;
      } else {
        for (const { segment } of segmenter.segment(token)) {
          if (line && context.measureText(line + segment).width > lineWidth) {
            lines.push(line);
            line = '';
          }
          line += segment;
        }
      }
    }
    lines.push(line.trimEnd());
  }
  const start = verticallyCentered ? Math.max(0, (height - lines.length * lineHeight) / 2) : paddingY;
  const x = context.textAlign === 'center' ? width / 2 : context.textAlign === 'right' ? width - paddingX : paddingX;
  for (const [index, line] of lines.entries()) {
    const y = start + (index + .5) * lineHeight;
    if (y > height) break;
    context.fillText(line, x, y);
  }
  context.restore();
}
