'use strict';

const referenceTagLimit = 20;
const offlinePreviewLimit = 1024 * 1024;

function validOfflinePreview(value) {
  return typeof value === 'string' && value.length <= offlinePreviewLimit &&
    /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

async function encodeOfflinePreview(source) {
  const [width, height] = exportSourceSize(source);
  if (!width || !height) throw new Error('Wait for the preview to load first.');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This preview could not be encoded.');
  let scale = Math.min(1, 1600 / Math.max(width, height));
  for (let attempt = 0; attempt < 4; attempt++) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .88));
    if (!blob || blob.type !== 'image/webp') throw new Error('This preview could not be encoded.');
    if (blob.size <= (offlinePreviewLimit - 32) * 0.75) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    }
    scale *= .72;
  }
  throw new Error('This preview is too large to store offline.');
}

function normalizeReferenceTags(tags) {
  if (!Array.isArray(tags)) return [];
  const unique = new Map();
  for (const value of tags) {
    if (typeof value !== 'string') continue;
    const tag = Array.from(value.trim().replace(/\s+/gu, ' ')).slice(0, 40).join('');
    if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
  }
  return [...unique.values()];
}

function arrangedReferencePositions(cards, mode, gap) {
  if (mode === 'horizontal' || mode === 'vertical') {
    const axis = mode === 'horizontal' ? 'x' : 'y';
    const size = mode === 'horizontal' ? 'width' : 'height';
    const ordered = [...cards].sort((a, b) => a[axis] - b[axis]);
    const start = ordered[0][axis];
    const end = ordered.reduce((right, item) => Math.max(right, item[axis] + item[size]), start);
    const total = ordered.reduce((sum, item) => sum + item[size], 0);
    const spacing = Math.max(0, (end - start - total) / (ordered.length - 1));
    let cursor = start;
    return ordered.map(item => {
      const position = { item, x: item.x, y: item.y, [axis]: cursor };
      cursor += item[size] + spacing;
      return position;
    });
  }

  const { left, top } = boundsOf(cards);
  const ordered = [...cards].sort(mode === 'row' ? (a, b) => a.x - b.x || a.y - b.y : (a, b) => a.y - b.y || a.x - b.x);
  const columns = mode === 'row' ? cards.length : mode === 'column' ? 1 : Math.ceil(Math.sqrt(cards.length));
  const widths = Array(columns).fill(0);
  const heights = Array(Math.ceil(cards.length / columns)).fill(0);
  ordered.forEach((item, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    widths[column] = Math.max(widths[column], item.width);
    heights[row] = Math.max(heights[row], item.height);
  });
  const offsets = (sizes, origin) => sizes.map(size => {
    const position = origin;
    origin += size + gap;
    return position;
  });
  const x = offsets(widths, left);
  const y = offsets(heights, top);
  return ordered.map((item, index) => ({ item, x: x[index % columns], y: y[Math.floor(index / columns)] }));
}
