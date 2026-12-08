'use strict';

const referenceTagLimit = 20;
const offlinePreviewLimit = 1024 * 1024;
const sectionCardGap = 12;
const sectionCardPadding = 24;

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
  if (mode === 'masonry') {
    const { left, top } = boundsOf(cards);
    const { positions } = masonryLayout(cards, gap);
    return positions.map(({ item, x, y }) => ({ item, x: left + x, y: top + y }));
  }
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

function masonryOrder(cards) {
  return [...cards].sort((a, b) => a.y - b.y || a.x - b.x);
}

function packMasonry(cards, width, gap) {
  // Each span records the first clear y coordinate across that part of the row.
  const skyline = [{ left: 0, right: width + gap, bottom: 0 }];
  let right = 0;
  let bottom = 0;
  const positions = cards.map(item => {
    const spanWidth = item.width + gap;
    let index = 0;
    let end = 0;
    let y = Infinity;
    for (let i = 0; i < skyline.length && skyline[i].left + spanWidth <= width + gap + 1e-8; i++) {
      const edge = skyline[i].left + spanWidth;
      let depth = skyline[i].bottom;
      let j = i;
      while (skyline[j].right < edge - 1e-8 && depth < y) {
        j++;
        depth = Math.max(depth, skyline[j].bottom);
      }
      if (depth >= y) continue;
      index = i;
      end = j;
      y = depth;
      if (y === 0) break;
    }
    const x = skyline[index].left;
    const edge = Math.min(width + gap, x + spanWidth);
    const covered = skyline[end];
    const occupied = { left: x, right: edge, bottom: y + item.height + gap };
    const tail = covered.right - edge > 1e-8 ? [{ left: edge, right: covered.right, bottom: covered.bottom }] : [];
    skyline.splice(index, end - index + 1, occupied, ...tail);
    right = Math.max(right, x + item.width);
    bottom = Math.max(bottom, y + item.height);
    return { item, x, y };
  });
  return { positions, width: right, height: bottom };
}

function masonryLayout(cards, gap) {
  const ordered = masonryOrder(cards);
  const area = cards.reduce((sum, item) => sum + (item.width + gap) * (item.height + gap), 0);
  const minWidth = cards.reduce((max, item) => Math.max(max, item.width), 0);
  const oneRow = cards.reduce((sum, item) => sum + item.width + gap, -gap);
  const target = Math.sqrt(area * 1.25);
  let best;
  let lowest = Infinity;
  for (const factor of [.8, 1, 1.25, 1.6]) {
    const layout = packMasonry(ordered, Math.max(minWidth, Math.min(oneRow, target * factor)), gap);
    const cost = layout.width * layout.height * (1 + .4 * Math.abs(Math.log(layout.width / layout.height / 1.25)));
    if (cost >= lowest) continue;
    best = layout;
    lowest = cost;
  }
  return best;
}

function fitMasonry(cards, box, gap) {
  const padding = Math.min(sectionCardPadding, box.width / 6, box.height / 6);
  const width = box.width - 2 * padding;
  const height = box.height - 2 * padding;
  const widest = cards.reduce((max, item) => Math.max(max, item.width), 0);
  const stack = cards.reduce((sum, item) => sum + item.height + gap, -gap);
  const maxScale = Math.min(1, width / widest);
  let low = Math.min(maxScale, height / stack);
  let high = maxScale;
  let layout = packMasonry(cards, Math.max(widest, width / high), gap);
  if (layout.height * high > height + 1e-8) {
    layout = packMasonry(cards, width / low, gap);
    for (let attempt = 0; attempt < 10 && high - low > .0001; attempt++) {
      const scale = (low + high) / 2;
      const trial = packMasonry(cards, width / scale, gap);
      if (trial.height * scale <= height + 1e-8) {
        low = scale;
        layout = trial;
      } else high = scale;
    }
  } else low = high;
  return layout.positions.map(({ item, x, y }) => ({ start: item.start, scale: low,
    x: box.x + padding + x * low, y: box.y + padding + y * low }));
}

function sectionMasonry(cards, box, fixed, gap = sectionCardGap) {
  if (!cards.length) return [];
  const dimensions = cards.map(start => {
    const scale = start.sectionScale || 1;
    return { start, width: start.width / scale, height: start.height / scale };
  });
  const fit = room => fitMasonry(dimensions, room, gap);
  if (!fixed) return fit(box);
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const rooms = [
    { ...box, height: fixed.top - box.y },
    { ...box, y: fixed.bottom, height: bottom - fixed.bottom },
    { ...box, width: fixed.left - box.x },
    { ...box, x: fixed.right, width: right - fixed.right },
  ];
  let best = [];
  for (const room of rooms) {
    if (room.width <= 0 || room.height <= 0) continue;
    const layout = fit(room);
    if (!best.length || layout[0].scale > best[0].scale) best = layout;
  }
  return best;
}
