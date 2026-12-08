const path = require('node:path');
const { fileURLToPath } = require('node:url');

const boardExtensions = ['frame', 'purgif'];
const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico', 'apng', 'jfif'];
const videoExtensions = ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'ogg'];
const mediaExtensions = [...imageExtensions, ...videoExtensions];

function mediaType(location) {
  const extension = path.extname(location).slice(1).toLowerCase();
  if (imageExtensions.includes(extension)) return 'image';
  if (videoExtensions.includes(extension)) return 'video';
  return null;
}

function webURL(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function youtubeID(url) {
  if (!url) return null;
  const host = url.hostname.replace(/^(www|m)\./, '');
  const parts = url.pathname.split('/');
  let id;
  if (host === 'youtu.be') id = parts[1];
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = parts[1] === 'watch' ? url.searchParams.get('v') : parts[2];
  }
  return /^[\w-]{11}$/.test(id || '') ? id : null;
}

function tiktokID(url) {
  if (!['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'].includes(url.hostname)) return null;
  return url.pathname.match(
    /^\/(?:@[^/]+\/video|video|player\/v1|embed\/v2)\/(\d{15,22})\/?$/,
  )?.[1] || null;
}

function isTikTokShortLink(url) {
  return ['vm.tiktok.com', 'vt.tiktok.com'].includes(url.hostname) ||
    (['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(url.hostname) && url.pathname.startsWith('/t/'));
}

function loopRanges(value) {
  if (!Array.isArray(value)) return [[0, 100]];
  const ranges = value.filter(pair => Array.isArray(pair) && pair.length === 2 &&
    pair.every(number => Number.isFinite(number) && number >= 0 && number <= 100) && pair[0] < pair[1]);
  return ranges.length ? ranges : [[0, 100]];
}

function describeMedia(value, explicitType, directory) {
  if (typeof value !== 'string' || !value.trim()) return null;
  if (explicitType === 'text') return { type: 'text', path: value, name: 'Note' };
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(value)) {
    return { type: 'image', path: value, src: value, name: 'Pasted image' };
  }
  const url = webURL(value);
  if (url) {
    const videoId = youtubeID(url);
    if (videoId) return { type: 'youtube', path: url.href, videoId, name: 'YouTube video' };
    const postId = tiktokID(url);
    if (postId) return { type: 'tiktok', path: url.href, videoId: postId, name: 'TikTok video' };
    const type = mediaType(url.pathname);
    if (!type && !explicitType) return null;
    if (explicitType === 'youtube' || explicitType === 'tiktok') return null;
    return { type: type || (explicitType === 'video' ? 'video' : 'image'), path: url.href,
      src: url.href, name: path.posix.basename(url.pathname) || url.hostname };
  }
  try {
    const localPath = value.startsWith('file:') ? fileURLToPath(value) :
      path.isAbsolute(value) ? value : directory && path.resolve(directory, value);
    const type = localPath && (mediaType(localPath) || (explicitType === 'video' ? 'video' : null));
    return type ? { type, path: localPath, name: path.basename(localPath) } : null;
  } catch {
    return null;
  }
}

function readScene(data, directory) {
  if (!data || !Array.isArray(data.elements) || (data.format && data.format !== 'frame')) {
    throw new Error('This file is not a Frame or AnimRef board.');
  }
  if (data.version > 1) throw new Error('This board requires a newer version of Frame.');

  const elements = data.elements.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const media = item.type === 'drawing' ? readDrawing(item) : describeMedia(item.path, item.type, directory);
    if (!media) return [];
    const loopPairs = loopRanges(item.loopPairs);
    const sourceUrl = webURL(item.sourceUrl)?.href;
    const offlinePreview = typeof item.offlinePreview === 'string' && item.offlinePreview.length <= 1024 * 1024 &&
      /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(item.offlinePreview) ? item.offlinePreview : undefined;
    return [{
      ...media,
      ...(sourceUrl && { sourceUrl }),
      ...(item.locked === true && { locked: true }),
      ...(offlinePreview && { offlinePreview }),
      ...(Array.isArray(item.tags) && { tags: item.tags.filter(tag => typeof tag === 'string') }),
      x: Number.isFinite(item.x) ? item.x : 0,
      y: Number.isFinite(item.y) ? item.y : 0,
      width: Number.isFinite(item.width) && item.width > 0 ? item.width : null,
      height: Number.isFinite(item.height) && item.height > 0 ? item.height : null,
      ...(['text', 'drawing'].includes(media.type) && {
        textSize: Number.isFinite(item.textSize) && item.textSize > 0 ? item.textSize : undefined,
        textColor: /^#[0-9a-f]{6}$/i.test(item.textColor) ? item.textColor : undefined,
        textBold: typeof item.textBold === 'boolean' ? item.textBold : undefined,
        textAlign: ['left', 'center', 'right'].includes(item.textAlign) ? item.textAlign : undefined,
      }),
      ...(media.type === 'text' && /^#[0-9a-f]{6}$/i.test(item.noteFill) && { noteFill: item.noteFill }),
      ...(typeof item.groupId === 'string' && { groupId: item.groupId }),
      ...(typeof item.sectionId === 'string' && { sectionId: item.sectionId }),
      ...(Number.isFinite(item.sectionScale) && item.sectionScale >= 0.000001 && item.sectionScale < 1 && { sectionScale: item.sectionScale }),
      loopPairs,
      activeLoopPair: Number.isInteger(item.activeLoopPair) && loopPairs[item.activeLoopPair] ?
        item.activeLoopPair : 0,
      loopEnabled: item.loopEnabled !== false,
      videoNotes: Array.isArray(item.videoNotes) ? item.videoNotes : undefined,
    }];
  });
  return {
    currentScale: Number.isFinite(data.currentScale) ? Math.min(8, Math.max(0.01, data.currentScale)) : 1,
    translate: {
      translateX: Number.isFinite(data.translate?.translateX) ? data.translate.translateX : 0,
      translateY: Number.isFinite(data.translate?.translateY) ? data.translate.translateY : 0,
    },
    elements,
    sections: Array.isArray(data.sections) ? data.sections : [],
    savedViews: Array.isArray(data.savedViews) ? data.savedViews : [],
    skipped: data.elements.length - elements.length,
  };
}

function readDrawing(item) {
  if (!Array.isArray(item.points)) return null;
  const points = item.points.filter(point => Array.isArray(point) && point.length === 2 &&
    point.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  if (!points.length) return null;
  return {
    type: 'drawing',
    name: 'Drawing',
    points,
    stroke: /^#[\da-f]{6}$/i.test(item.stroke || '') ? item.stroke : '#d8fa75',
    lineWidth: Number.isFinite(item.lineWidth) && item.lineWidth > 0 ? Math.min(1, item.lineWidth) : 0.02,
    opacity: Number.isFinite(item.opacity) ? Math.max(0, Math.min(1, item.opacity)) : 1,
    shape: item.shape === null || ['rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'arrow'].includes(item.shape) ? item.shape : undefined,
    shapeLabel: typeof item.shapeLabel === 'string' ? item.shapeLabel.slice(0, 500) : undefined,
    fill: /^#[\da-f]{6}$/i.test(item.fill || '') ? item.fill : null,
    outline: item.outline !== false,
  };
}

module.exports = { boardExtensions, mediaExtensions, webURL, isTikTokShortLink, describeMedia, readScene };
