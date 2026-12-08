'use strict';

const api = window.frame;
const element = id => document.getElementById(id);
const board = element('board');
const world = element('world');
const selectionFrame = element('selection-frame');
const empty = element('empty');
const marquee = element('marquee');
const [verticalGuide, horizontalGuide] = element('snap-guides').children;
const inkPreview = element('ink-preview');
const boardName = element('board-name');
const dialog = element('editor');
const searchDialog = element('board-search');
const shapeDialog = element('shape-style');
const videoNoteDialog = element('video-note-editor');
const videoNoteMenu = element('video-note-menu');
const videoDialog = element('video-preview');
const videoSurface = element('video-preview-surface');
const shelf = element('tool-shelf');
const shelfTools = element('shelf-tools');
const canvasToggle = element('canvas-only');
const selectionMenu = element('selection-menu');
const selectionStyle = element('selection-style');
const shapePicker = element('shape-picker');
const shapeSearch = element('shape-search');
const loopPanel = element('loop-panel');
const slider = element('loop-slider');
const isMac = navigator.platform.startsWith('Mac');
const view = { x: 0, y: 0, scale: 1 };
const items = [];
let selected = new Set();
let selectedSection = null;
let selectionFrameUpdate = 0;
let lastRepeatableEdit;
let boardPath = null;
let revision = 0;
let revisionCounter = 0;
let savedRevision = 0;
const undoStack = [];
const redoStack = [];
let tool = 'select';
let inkTool = 'pen';
let shape = 'rectangle';
let shapeStyle = { stroke: '#d8fa75', width: 3, fill: null, outline: true };
const shapeNames = { rectangle: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', triangle: 'Triangle', line: 'Line', arrow: 'Arrow' };
const textSizes = { small: 0.05, medium: 1 / 14, large: 0.10 };
const noteMinimum = { width: 64, height: 32, text: 10 };
let stylePositionFrame = 0;
let shapePickerTarget;
let styledShape;
let eraseContext;
let orbitItem;
let editedVideoNote;
let shelfOptions;
let shelfDrag;
let shelfPosition;
const inkColors = { pen: '#d8fa75', marker: '#d8fa75' };
const inkWidths = { pen: 3, marker: 16 };
const inkWidthInput = element('ink-width');
const noteColors = {};
const notePickers = { textColor: element('text-color'), noteFill: element('note-fill') };
const defaultNoteColors = Object.fromEntries(Object.entries(notePickers).map(([field, picker]) => [field, picker.value]));
const colorPicker = createFrameColorPicker(element('color-dialog'),
  color => api.copyColor ? api.copyColor(color) : navigator.clipboard.writeText(color), api.pickScreenColor);
let noteColorPreview;
let gesture;
const dragReleases = new WeakSet();
let windowGesture;
let suppressContextMenu = false;
let contextReference;
let space = false;
let busy = false;
let capturingFrame = false;
let exportingImage = false;
let savingOfflinePreview = false;
let editingNote;
let previewItem;
let resumeInlinePreview = false;
let nextID = 0;
let nextVideoID = 0;
let loopItem;
let toastTimer;
let clipboardOffset = 0;
let dragDepth = 0;
const playerOrigin = api.getPlayerOrigin();
const setIcon = frameIcons.mount;
const websiteCards = createWebsiteCards({ api, setIcon, isPinterestLink, isXPostLink, notify: toast,
  canInteract: () => tool === 'select' && !space && !gesture && !document.hidden && !document.querySelector('dialog[open], .status-menu:popover-open'),
});
const boardSearch = createBoardSearch(searchDialog, { getItems: () => items, getSections: () => organization.getData().sections,
  getSource: originalReferenceLink, formatTime: timeLabel, onJump: jumpToSearchResult, setIcon,
  recognizeText: api.recognizeCardText, loadPinterestImage: api.pinterestSearchImage });
const organizer = element('organizer');
const organization = createBoardOrganization({
  panel: organizer, layer: element('section-layer'), exitButton: element('exit-isolation'),
  view, getItems: () => items, getSelection: () => selected, getSelectedSection: () => selectedSection, select: setSelection,
  fit, center: boardCenter, renderView, history: historyState, changed, chooseColor: options => colorPicker.open(options),
});
const motionReview = createMotionReview(element('motion-review'), timeLabel);
const healthDialog = element('board-health');
const boardHealth = createBoardHealth(healthDialog, {
  inspect: api.inspectBoard, getPath: () => boardPath, snapshot: sceneSnapshot, formatSize: fileSize,
});
const boardRecovery = createBoardRecovery(element('recovery-dialog'), {
  api, getRevision: () => revision, isDirty: () => revision !== savedRevision,
  snapshot: sceneSnapshot, title: () => boardName.textContent,
  finishRestore: recoverBoard, onError: toast,
});

document.querySelectorAll('[data-icon]').forEach(icon => setIcon(icon, icon.dataset.icon));
const shortcuts = createFrameShortcuts(element('help'), { isMac, onChange: refreshShortcutHints, setIcon });
const selectionExporter = createFrameSelectionExporter(element('selection-export-dialog'), {
  captureVideo: selectionVideoFrame,
  encodeCanvas,
  save: (blob, format) => api.exportImage(blob, imageFilename(boardName.textContent, ' - selection', format)),
  notify: toast,
});
refreshShortcutHints();

function setShortcutTip(button, label, action) {
  button.title = button.dataset.tip = label + ' (' + shortcuts.label(action) + ')';
  button.setAttribute('aria-keyshortcuts', shortcuts.aria(action));
}

function refreshShortcutHints() {
  for (const [id, action] of [['paste', 'paste'], ['duplicate', 'duplicate'], ['group', 'group'],
    ['ungroup', 'ungroup'], ['layer-front', 'layer-front'], ['layer-back', 'layer-back'],
    ['repeat', 'repeat-action'], ['fit', 'fit'], ['section', 'section-tool']]) {
    const key = element(id + '-key');
    key.textContent = shortcuts.label(action);
    key.closest('button')?.setAttribute('aria-keyshortcuts', shortcuts.aria(action));
  }
  for (const [id, label, action] of [
    ['ink-tool', element('ink-tool').getAttribute('aria-label'), inkTool], ['shape-tool', 'Shape', 'shape-tool'],
    ['text-tool', 'Text note', 'note'], ['section-tool', 'Section', 'section-tool'],
    ['find-on-canvas', 'Find on canvas', 'find'],
  ]) setShortcutTip(element(id), label, action);
  for (const button of element('ink-modes').querySelectorAll('button')) {
    setShortcutTip(button, button.getAttribute('aria-label'), button.dataset.action);
  }
  refreshCanvasToggleHint();
}

function refreshCanvasToggleHint() {
  setShortcutTip(canvasToggle, document.body.classList.contains('canvas-only') ? 'Show interface' : 'Canvas only', 'canvas-only');
}

function toast(message, timeout = 3900) {
  const node = element('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  if (timeout) toastTimer = setTimeout(() => { node.hidden = true; }, timeout);
}

function rememberEdit(label, accepts, apply) {
  lastRepeatableEdit = { accepts, apply };
  element('repeat-label').textContent = 'Repeat ' + label;
  refreshStatus();
}

function refreshStatus() {
  const name = boardPath ? boardPath.split(/[\\/]/).pop().replace(/\.(frame|purgif)$/i, '') : 'Untitled board';
  boardName.textContent = name;
  document.title = name + ' · Frame';
  element('dirty').hidden = revision === savedRevision;
  const drawingHint = { pen: 'Draw on the canvas', marker: 'Highlight on the canvas', eraser: 'Drag over drawings to erase',
    shape: 'Drag to draw a ' + shape, note: 'Click the canvas to add a note', section: 'Drag to draw a section' }[tool];
  const movable = [...selected].filter(item => !isPositionLocked(item));
  const lockedCount = selected.size - movable.length;
  element('board-status').textContent = drawingHint || (selectedSection ? organization.sectionLocked(selectedSection) ? 'Section locked' : 'Section selected' :
    selected.size ? selected.size + ' selected' + (lockedCount ? ` · ${lockedCount} locked` : '') :
    items.length ? items.length + (items.length === 1 ? ' reference' : ' references') : '');
  element('selection-delete-label').textContent = selectedSection ? 'Delete section' : 'Delete selection';
  element('selection-actions').hidden = !selected.size;
  if (!selected.size && selectionMenu.matches(':popover-open')) selectionMenu.hidePopover();
  const single = selected.size === 1 ? selected.values().next().value : null;
  element('open-loop').hidden = !isVideo(single);
  element('add-video-note').hidden = !isVideo(single);
  element('capture-video-frame').hidden = !canCaptureFrame(single);
  element('review-motion').hidden = selected.size !== 2 || ![...selected].every(canReview);
  element('review-single-motion').hidden = !canReview(single);
  element('edit-shape-style').hidden = !single?.shape;
  const paletteButton = element('extract-palette');
  paletteButton.hidden = single?.type !== 'image';
  const paletteLabel = single?.palette?.length ? 'Image palette' : 'Extract color palette';
  paletteButton.title = paletteButton.dataset.tip = paletteLabel;
  paletteButton.setAttribute('aria-label', paletteLabel);
  element('compress-video').hidden = !canCompress(single);
  for (const id of ['export-image-png', 'export-image-jpg']) {
    element(id).hidden = !api.exportImage || single?.type !== 'image';
  }
  element('export-selection').hidden = !api.exportImage || !selected.size;
  element('arrange-selection').hidden = movable.length < 2 || Boolean(selectedSection && !organization.sectionBox(selectedSection));
  element('tag-selection').hidden = !selected.size;
  const offlineButton = element('offline-reference');
  offlineButton.hidden = !canSaveOfflinePreview(single);
  offlineButton.disabled = savingOfflinePreview;
  offlineButton.querySelector('span').textContent = single?.offlinePreview ? 'Remove offline preview' : 'Save offline preview';
  const lockButton = element('lock-selection');
  lockButton.hidden = !canTogglePositionLock();
  const unlock = unlocksPosition();
  lockButton.querySelector('span').textContent = unlock ? 'Unlock position' : 'Lock position';
  setIcon(lockButton.querySelector('i'), unlock ? 'unlock' : 'lock');
  element('replace-selection').hidden = !single;
  element('repeat-selection').hidden = !lastRepeatableEdit?.accepts(single);
  element('group-selection').hidden = !canGroup(selected);
  element('ungroup-selection').hidden = ![...selected].some(item => item.groupId);
  empty.hidden = items.length > 0 || organization.hasFixedSections() || Boolean(drawingHint);
  refreshSelectionStyle();
}

function setToolSwatch(picker, color) {
  picker.value = color;
  picker.style.setProperty('--tool-swatch', color);
}

function refreshInkOptions() {
  const current = inkColors[inkTool] || inkColors.pen;
  const erasing = inkTool === 'eraser';
  const picker = element('ink-color');
  setToolSwatch(picker, current);
  picker.disabled = erasing;
  inkWidthInput.disabled = erasing;
  inkWidthInput.value = inkWidths[inkTool] ?? '';
  for (const button of element('ink-modes').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.action === inkTool));
  }
  for (const button of element('ink-options').querySelectorAll('[data-color]')) {
    button.disabled = erasing;
    button.setAttribute('aria-pressed', String(!erasing && button.dataset.color === current));
  }
}

function renderNoteColors(item) {
  renderTextAppearance(item, item.media);
  if (item.noteFill) item.media.style.setProperty('--note-fill', item.noteFill);
  else item.media.style.removeProperty('--note-fill');
}

function labelShape(item) {
  return Boolean(item?.shape && !['line', 'arrow'].includes(item.shape));
}

function renderTextAppearance(item, surface) {
  const size = item.type === 'text' ? noteTextSize(item) : item.textSize ?? Math.min(item.width / 14, item.height / 3);
  surface.style.fontSize = size + 'px';
  surface.style.color = item.textColor || '';
  surface.style.fontWeight = item.textBold ? 'var(--ui-weight-bold)' : '';
  surface.style.textAlign = item.textAlign || (item.type === 'text' ? 'left' : 'center');
}

function renderShapeLabel(item) {
  item.node.dataset.shape = item.shape || '';
  if (!labelShape(item)) {
    if (item.labelNode) item.labelNode.hidden = true;
    return;
  }
  if (!item.labelNode) {
    item.labelNode = document.createElement('div');
    item.labelNode.className = 'shape-label';
    item.node.append(item.labelNode);
  }
  const label = typeof item.shapeLabel === 'string' ? item.shapeLabel : '';
  if (editingNote?.item !== item) item.labelNode.textContent = label;
  item.labelNode.hidden = !label && editingNote?.item !== item;
  renderTextAppearance(item, item.labelNode);
}

function clearNoteColorPreview() {
  if (!noteColorPreview) return;
  const { item } = noteColorPreview;
  if (item.type === 'text') renderNoteColors(item);
  else renderShapeLabel(item);
  noteColorPreview = null;
}

function previewNoteColor(item, field, color) {
  noteColorPreview = { item, field };
  if (field === 'noteFill') item.media.style.setProperty('--note-fill', color);
  else (item.labelNode ?? item.media).style.color = color;
}

function refreshNotePickers(item) {
  for (const [field, picker] of Object.entries(notePickers)) {
    const color = noteColorPreview?.field === field ? picker.value : item?.type === 'text' ? item[field] : noteColors[field];
    setToolSwatch(picker, color || defaultNoteColors[field]);
  }
}

function applyNoteColor(field, color) {
  clearNoteColorPreview();
  noteColors[field] = color;
  setToolSwatch(notePickers[field], color);
  const item = selected.size === 1 ? selected.values().next().value : null;
  if (item?.type === 'text') {
    if (setNoteColor(item, field, color)) {
      rememberEdit(field === 'noteFill' ? 'box color' : 'text color', target => target?.type === 'text',
        target => setNoteColor(target, field, color));
    }
  } else {
    setTool('note');
  }
}

function setNoteColor(item, field, color) {
  if (item[field] === color) return false;
  const before = historyState();
  item[field] = color;
  if (item.type === 'text') renderNoteColors(item);
  else renderShapeLabel(item);
  setToolSwatch(notePickers[field], color);
  changed(before);
  return true;
}

function refreshDirty() {
  refreshStatus();
  boardSearch.refresh();
  organization.invalidate();
  api.markDirty(revision !== savedRevision);
  boardRecovery.update();
}

function historyState() {
  return {
    revision,
    selected: [...selected].map(item => item.id),
    selectedSection,
    ...organization.getData(),
    items: items.map(itemState),
  };
}

function itemState(item) {
  const { id, name, src, videoId, cachedPoster, size, autoSize, centerOnLoad, maxWidth, maxHeight } = item;
  return { ...referenceSnapshot(item), id, name, src, videoId, cachedPoster, size, autoSize, centerOnLoad, maxWidth, maxHeight };
}

function changed(before) {
  undoStack.push(before);
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  revision = ++revisionCounter;
  refreshDirty();
}

function restoreHistory(from, to) {
  const snapshot = from.pop();
  if (!snapshot) return;
  to.push(historyState());
  const current = new Map(items.map(item => [item.id, item]));
  organization.setData(snapshot);
  const keep = new Set(snapshot.items.map(item => item.id));
  for (const item of items) if (!keep.has(item.id)) removeReference(item);
  items.length = 0;
  for (const data of snapshot.items) {
    const item = current.get(data.id);
    if (!item || item.path !== data.path && item.type !== 'text') {
      if (item) removeReference(item);
      addItem(data, undefined, data.id);
      continue;
    }
    const previousOffline = item.offlinePreview;
    Object.assign(item, data);
    if (previousOffline !== item.offlinePreview) refreshOfflinePreview(item);
    if (item.type === 'text') {
      item.media.textContent = item.path;
      renderNoteColors(item);
    }
    if (item.type === 'drawing') paintDrawing(item);
    if (item.type === 'image') renderImagePalette(item);
    if (isVideo(item)) {
      applyVideoSize(item, item.videoWidth, item.videoHeight);
      applyRange(item);
      item.videoNotePopover.hidden = true;
      renderVideoNotes(item);
    }
    items.push(item);
    renderItem(item);
  }
  items.forEach((item, index) => { item.node.style.zIndex = index; });
  const selection = new Set(snapshot.selected);
  setSelection(items.filter(item => selection.has(item.id)), snapshot.selectedSection);
  if (loopItem) {
    slider.noUiSlider.set(rangeOf(loopItem));
    refreshLoop();
  }
  revision = snapshot.revision;
  refreshDirty();
}

function setSelection(next, sectionId = null) {
  const section = sectionId && organization.hasSection(sectionId) ? sectionId : null;
  if (selectedSection !== section) {
    selectedSection = section;
    organization.invalidate();
  }
  const previous = selected;
  const former = selected.size === 1 ? selected.values().next().value : null;
  const playbackChanges = new Set();
  selected = new Set([...next].filter(item => !item.node.hidden));
  const single = selected.size === 1 ? selected.values().next().value : null;
  if (noteColorPreview && noteColorPreview.item !== single) clearNoteColorPreview();
  refreshNotePickers(single);
  if (orbitItem && orbitItem !== single) setModelOrbit(null);
  for (const item of previous) {
    if (selected.has(item)) continue;
    if (item.marqueePlayback) {
      item.marqueePlayback = false;
      playbackChanges.add(item);
    }
    item.node.classList.remove('selected');
  }
  for (const item of selected) {
    if (!previous.has(item)) item.node.classList.add('selected');
  }
  if (loopItem && (selected.size !== 1 || !selected.has(loopItem))) closeLoop();
  if (former !== single) {
    former?.node.classList.remove('single', 'search-target');
    single?.node.classList.add('single');
    if (former?.videoNotePopover) former.videoNotePopover.hidden = true;
    playbackChanges.add(former).add(single);
  }
  playbackChanges.forEach(syncVideoPlayback);
  renderSelectionFrame();
  refreshShelfOptions(single);
  refreshStatus();
}

function moveSelectionLayer(toFront) {
  if (!selected.size) return;
  const first = toFront ? items.length - selected.size : 0;
  if (items.slice(first, first + selected.size).every(item => selected.has(item))) return;
  const before = historyState();
  const moving = [];
  const remaining = [];
  for (const item of items) {
    (selected.has(item) ? moving : remaining).push(item);
  }
  const order = toFront ? remaining.concat(moving) : moving.concat(remaining);
  order.forEach((item, index) => {
    if (items[index] === item) return;
    items[index] = item;
    item.node.style.zIndex = index;
  });
  changed(before);
}

function isPositionLocked(item) {
  return item.locked === true || organization.sectionLocked(item.sectionId);
}

function eligibleCardLocks() {
  return [...selected].filter(item => !organization.sectionLocked(item.sectionId));
}

function canTogglePositionLock() {
  return Boolean(selectedSection) || eligibleCardLocks().length > 0;
}

function unlocksPosition() {
  if (selectedSection) return organization.sectionLocked(selectedSection);
  const cards = eligibleCardLocks();
  return cards.length > 0 && cards.every(item => item.locked === true);
}

function refreshPositionLocks() {
  for (const item of items) item.node.toggleAttribute('data-locked', isPositionLocked(item));
  renderSelectionFrame();
}

function togglePositionLock() {
  if (gesture || !canTogglePositionLock()) return;
  const before = historyState();
  const locked = !unlocksPosition();
  if (selectedSection) organization.setSectionLocked(selectedSection, locked);
  else for (const item of eligibleCardLocks()) item.locked = locked || undefined;
  refreshPositionLocks();
  changed(before);
}

function openArrangeDialog() {
  const count = [...selected].filter(item => !isPositionLocked(item)).length;
  if (count < 2 || selectedSection && !organization.sectionBox(selectedSection)) return;
  const layout = element('reference-layout');
  for (const option of layout.options) {
    option.disabled = option.value !== 'masonry' && (Boolean(selectedSection) || count < 3 && ['horizontal', 'vertical'].includes(option.value));
  }
  if (layout.selectedOptions[0]?.disabled) layout.value = 'masonry';
  element('reference-arrange-excluded').hidden = count === selected.size;
  syncArrangementSpacing();
  element('reference-arrange-dialog').showModal();
}

function syncArrangementSpacing() {
  const distribute = ['horizontal', 'vertical'].includes(element('reference-layout').value);
  element('reference-gap').disabled = distribute;
  element('reference-gap-field').hidden = distribute;
}

element('reference-layout').addEventListener('change', syncArrangementSpacing);
element('reference-arrange-form').addEventListener('submit', event => {
  event.preventDefault();
  const mode = element('reference-layout').value;
  const cards = [...selected].filter(item => !isPositionLocked(item));
  const minimum = ['horizontal', 'vertical'].includes(mode) ? 3 : 2;
  if (cards.length < minimum) return;
  const gap = element('reference-gap').valueAsNumber;
  const section = selectedSection && organization.sectionBox(selectedSection);
  if (section) {
    const { movable, fixed } = sectionCardGeometry(selectedSection);
    const positions = sectionMasonry(movable, section, fixed, gap);
    if (!positions.length) toast('There is no room to rearrange around the locked cards.');
    const before = historyState();
    if (applySectionLayout(positions, true)) changed(before);
    element('reference-arrange-dialog').close();
    return;
  }
  const positions = arrangedReferencePositions(cards, mode, gap)
    .filter(({ item, x, y }) => item.x !== x || item.y !== y);
  if (positions.length) {
    const before = historyState();
    for (const { item, x, y } of positions) {
      Object.assign(item, { x, y });
      organization.assignPosition(item);
      renderItem(item);
    }
    changed(before);
  }
  element('reference-arrange-dialog').close();
});

function openReferenceTags() {
  if (!selected.size) return;
  const tags = normalizeReferenceTags([...selected].flatMap(item => item.tags || []));
  const existing = element('reference-existing-tags');
  existing.replaceChildren(...tags.map(tag => {
    const chip = document.createElement('span');
    chip.className = 'ui-chip';
    chip.textContent = tag;
    return chip;
  }));
  existing.hidden = !tags.length;
  element('reference-tags').value = '';
  element('reference-tag-action').value = 'add';
  element('reference-tag-error').hidden = true;
  element('reference-tag-dialog').showModal();
}

element('reference-tag-form').addEventListener('submit', event => {
  event.preventDefault();
  const tags = normalizeReferenceTags(element('reference-tags').value.split(','));
  const error = element('reference-tag-error');
  if (!tags.length) {
    error.textContent = 'Enter at least one tag.';
    error.hidden = false;
    return;
  }
  const removing = element('reference-tag-action').value === 'remove';
  const keys = new Set(tags.map(tag => tag.toLowerCase()));
  const changes = [...selected].map(item => {
    const current = item.tags || [];
    const next = removing ? current.filter(tag => !keys.has(tag.toLowerCase())) : normalizeReferenceTags([...current, ...tags]);
    return { item, next, changed: next.length !== current.length };
  });
  if (changes.some(({ next }) => next.length > referenceTagLimit)) {
    error.textContent = `Use up to ${referenceTagLimit} tags per reference.`;
    error.hidden = false;
    return;
  }
  if (changes.some(change => change.changed)) {
    const before = historyState();
    for (const { item, next, changed: updated } of changes) if (updated) item.tags = next;
    changed(before);
  }
  element('reference-tag-dialog').close();
});

function setTool(next) {
  if (next !== 'select' && orbitItem) setModelOrbit(null);
  if (['pen', 'marker', 'eraser'].includes(next)) inkTool = next;
  tool = next;
  board.dataset.tool = tool;
  const inkButton = element('ink-tool');
  const label = { pen: 'Pen', marker: 'Marker', eraser: 'Eraser' }[inkTool];
  inkButton.querySelector('.ui-tabbar-label > span').textContent = label;
  inkButton.setAttribute('aria-label', label);
  setShortcutTip(inkButton, label, inkTool);
  setIcon(inkButton.querySelector('i'), inkTool);
  refreshInkOptions();
  const shapeButton = element('new-shape-picker');
  setIcon(shapeButton.firstElementChild, shape);
  shapeButton.querySelector('span').textContent = shapeNames[shape];
  for (const [button, active] of [[inkButton, tool === inkTool], [element('shape-tool'), tool === 'shape'],
    [element('text-tool'), tool === 'note'], [element('section-tool'), tool === 'section']]) {
    button.setAttribute('aria-pressed', String(active));
  }
  if (['pen', 'marker', 'eraser', 'shape', 'note', 'section'].includes(tool)) setSelection([]);
  else {
    refreshShelfOptions(selected.size === 1 ? selected.values().next().value : null);
    refreshStatus();
  }
}

function refreshShelfOptions(single) {
  let nextOptions;
  if (tool === inkTool) nextOptions = element('ink-options');
  else if (tool === 'shape') nextOptions = element('shape-options');
  else if (tool === 'note') nextOptions = element('text-options');
  if (nextOptions === shelfOptions) return;
  if (shelfOptions) shelfOptions.hidden = true;
  shelfOptions = nextOptions;
  if (shelfOptions) {
    shelfOptions.hidden = false;
    placeShelfOptions();
  }
}

function styledSelection() {
  if (tool !== 'select' || selected.size !== 1) return null;
  const item = selected.values().next().value;
  return item.type === 'text' || Object.hasOwn(shapeNames, item.shape) ? item : null;
}

function positionSelectionStyle() {
  if (stylePositionFrame) return;
  stylePositionFrame = requestAnimationFrame(() => {
    stylePositionFrame = 0;
    const item = styledSelection();
    if (!item) return;
    const edge = 8;
    const left = view.x + item.x * view.scale;
    const top = view.y + item.y * view.scale;
    const right = left + item.width * view.scale;
    const bottom = top + item.height * view.scale;
    selectionStyle.hidden = item.node.hidden || right <= 0 || bottom <= 0 || left >= board.clientWidth || top >= board.clientHeight;
    if (selectionStyle.hidden) return;
    const width = selectionStyle.offsetWidth;
    const height = selectionStyle.offsetHeight;
    const x = clamp((left + right - width) / 2, edge, Math.max(edge, board.clientWidth - width - edge));
    const y = top >= height + 2 * edge ? top - height - edge : Math.min(bottom + edge, board.clientHeight - height - edge);
    selectionStyle.style.left = x + 'px';
    selectionStyle.style.top = Math.max(edge, y) + 'px';
  });
}

function refreshSelectionStyle() {
  const item = styledSelection();
  if (!item) {
    selectionStyle.hidden = true;
    return;
  }
  const shaped = item.type === 'drawing';
  element('selected-shape-style').hidden = !shaped;
  element('selected-text-style').hidden = shaped && !(labelShape(item) && (item.shapeLabel || editingNote?.item === item));
  element('selected-note-fill').hidden = shaped;
  if (shaped) {
    setIcon(element('selected-shape-picker').firstElementChild, item.shape);
    element('selected-shape-label').hidden = !labelShape(item);
    element('selected-shape-fill').hidden = item.shape === 'line';
    setSelectionSwatch(element('selected-shape-fill'), item.fill);
    setSelectionSwatch(element('selected-shape-outline'), item.outline === false ? null : item.stroke);
  }
  if (!element('selected-text-style').hidden) {
    setSelectionSwatch(element('selected-text-color'), item.textColor || defaultNoteColors.textColor);
    setSelectionSwatch(element('selected-note-fill'), item.noteFill || defaultNoteColors.noteFill);
    const ratio = item.textSize ? item.textSize / item.width : textSizes.medium;
    element('selected-text-size').value = Object.keys(textSizes).reduce((best, key) =>
      Math.abs(textSizes[key] - ratio) < Math.abs(textSizes[best] - ratio) ? key : best, 'medium');
    element('selected-bold').setAttribute('aria-pressed', String(Boolean(item.textBold)));
    const align = item.textAlign || (shaped ? 'center' : 'left');
    for (const button of selectionStyle.querySelectorAll('[data-align]')) {
      button.setAttribute('aria-pressed', String(button.dataset.align === align));
    }
  }
  positionSelectionStyle();
}

function setSelectionSwatch(picker, color) {
  picker.toggleAttribute('data-unset', !color);
  setToolSwatch(picker, color || defaultNoteColors.textColor);
}

function setTextFormat(item, field, value) {
  if (!item || item[field] === value) return;
  const before = historyState();
  item[field] = value;
  if (item.type === 'text') {
    if (field === 'textSize') item.height = Math.max(item.height, noteHeight(item, item.path));
    renderNoteColors(item);
  } else renderShapeLabel(item);
  renderItem(item);
  changed(before);
}

function placeShelfOptions() {
  if (!shelfOptions) return;
  const edge = 8;
  const boardBounds = board.getBoundingClientRect();
  const shelfBounds = shelf.getBoundingClientRect();
  const width = shelfOptions.getBoundingClientRect().width;
  const left = shelfBounds.left - boardBounds.left;
  const centered = left + (shelfBounds.width - width) / 2;
  const safeLeft = clamp(centered, edge, Math.max(edge, boardBounds.width - width - edge));
  shelfOptions.style.left = (safeLeft - left - shelf.clientLeft) + 'px';
  shelf.toggleAttribute('data-options-below', shelf.offsetTop < shelfOptions.offsetHeight + 20);
}

function placeShelf(position) {
  if (!position) {
    shelfPosition = null;
    shelf.removeAttribute('data-moved');
    shelf.style.removeProperty('--shelf-x');
    shelf.style.removeProperty('--shelf-y');
    placeShelfOptions();
    return;
  }
  const x = clamp(position.x, 8, Math.max(8, board.clientWidth - shelf.offsetWidth - 8));
  const y = clamp(position.y, 8, Math.max(8, board.clientHeight - shelf.offsetHeight - 8));
  shelfPosition = { x, y };
  shelf.setAttribute('data-moved', '');
  shelf.style.setProperty('--shelf-x', x + 'px');
  shelf.style.setProperty('--shelf-y', y + 'px');
  placeShelfOptions();
}

function currentShelfPosition() {
  const bounds = shelf.getBoundingClientRect();
  return screenPoint({ clientX: bounds.left, clientY: bounds.top });
}

shelf.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || shelfDrag || gesture || event.target.closest('button, .tool-options')) return;
  event.preventDefault();
  shelf.focus({ preventScroll: true });
  shelfDrag = {
    pointer: event.pointerId,
    from: screenPoint(event),
    start: currentShelfPosition(),
    previous: shelfPosition,
  };
  shelf.setAttribute('data-dragging', '');
  shelf.setPointerCapture(event.pointerId);
});

shelf.addEventListener('pointermove', event => {
  if (shelfDrag?.pointer !== event.pointerId) return;
  const point = screenPoint(event);
  const { from, start } = shelfDrag;
  if (!shelfPosition && Math.hypot(point.x - from.x, point.y - from.y) < 3) return;
  placeShelf({ x: start.x + point.x - from.x, y: start.y + point.y - from.y });
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  shelf.addEventListener(type, event => {
    if (shelfDrag?.pointer !== event.pointerId) return;
    if (type === 'lostpointercapture' && (event.target !== shelf || shelf.hasPointerCapture(event.pointerId))) return;
    if (type !== 'pointerup') placeShelf(shelfDrag.previous);
    shelfDrag = null;
    shelf.removeAttribute('data-dragging');
  });
}

shelf.addEventListener('keydown', event => {
  if (event.target !== shelf) return;
  const offsets = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
  const delta = offsets[event.key];
  if (!delta && event.key !== 'Home') return;
  event.preventDefault();
  const { x, y } = currentShelfPosition();
  if (delta) placeShelf({ x: x + delta[0], y: y + delta[1] });
  else placeShelf(null);
});
const shelfSizeObserver = new ResizeObserver(() => {
  if (shelfPosition) placeShelf(shelfPosition);
  else placeShelfOptions();
});
shelfSizeObserver.observe(board);
shelfSizeObserver.observe(shelfTools);
for (const options of shelf.querySelectorAll('.tool-options')) shelfSizeObserver.observe(options);

const shelfButtons = [...shelfTools.querySelectorAll('button')];
function updateShelfTabStop(current) {
  for (const button of shelfButtons) {
    button.tabIndex = button === current ? 0 : -1;
  }
}
updateShelfTabStop(shelfButtons[0]);
shelfTools.addEventListener('focusin', event => {
  if (shelfButtons.includes(event.target)) updateShelfTabStop(event.target);
});
shelf.addEventListener('keydown', event => {
  if (event.target === inkWidthInput) return;
  const inOptions = event.target.closest('.tool-options');
  const below = shelf.hasAttribute('data-options-below');
  const towardsOptions = below ? 'ArrowDown' : 'ArrowUp';
  const towardsMain = below ? 'ArrowUp' : 'ArrowDown';
  const controls = shelfOptions ? [...shelfOptions.querySelectorAll('button:enabled, input:enabled')] : [];
  const mainButton = shelfButtons.find(button => button.getAttribute('aria-controls') === shelfOptions?.id);
  if (inOptions && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    mainButton?.focus();
    setSelection([]);
    setTool('select');
    return;
  }
  if (inOptions && event.key === towardsMain || event.target === mainButton && event.key === towardsOptions) {
    event.preventDefault();
    (inOptions ? mainButton : controls[0])?.focus();
    return;
  }
  const buttons = inOptions ? controls : shelfButtons;
  const current = buttons.indexOf(event.target);
  if (current < 0) return;
  const offset = { ArrowLeft: -1, ArrowRight: 1 };
  const next = offset[event.key];
  if (!next && event.key !== 'Home' && event.key !== 'End') return;
  event.preventDefault();
  buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
    (current + next + buttons.length) % buttons.length].focus();
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
function renderView() {
  if (videoNoteMenu.matches(':popover-open')) videoNoteMenu.hidePopover();
  if (shapePicker.matches(':popover-open')) shapePicker.hidePopover();
  world.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')';
  board.style.setProperty('--scale', view.scale);
  const gridSize = 22 * (view.scale < 0.75 ? 1 : Math.min(view.scale, 2));
  board.style.setProperty('--grid', gridSize + 'px');
  board.style.setProperty('--grid-x', (view.x % gridSize) + 'px');
  board.style.setProperty('--grid-y', (view.y % gridSize) + 'px');
  const zoomButton = element('zoom');
  const zoomValue = zoomButton.querySelector('span');
  const percent = Math.round(view.scale * 100) + '%';
  if (zoomValue.textContent !== percent || !zoomButton.hasAttribute('aria-label')) {
    zoomValue.textContent = percent;
    zoomButton.setAttribute('aria-label', 'View and zoom, ' + percent);
  }
  if (selected.size === 1) positionVideoNote(selected.values().next().value);
  organization.cameraChanged();
  if (styledSelection()) positionSelectionStyle();
  const previewScale = videoPreviewScale();
  if (lastVideoPreviewScale !== previewScale) {
    lastVideoPreviewScale = previewScale;
    if (webVideoItems.size) scheduleWebVideoPreviews();
  }
}

function screenPoint(event) {
  const bounds = board.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function toggleCanvasOnly() {
  document.querySelector('.status-menu:popover-open')?.hidePopover();
  const canvasOnly = document.body.classList.toggle('canvas-only');
  canvasToggle.setAttribute('aria-pressed', String(canvasOnly));
  refreshCanvasToggleHint();
  setIcon(canvasToggle.querySelector('i'), canvasOnly ? 'show-interface' : 'hide-interface');
  if (canvasOnly) {
    if (tool !== 'select' && tool !== 'hand') setTool('select');
    setModelOrbit(null);
  }
  if (document.activeElement !== canvasToggle) board.focus({ preventScroll: true });
}

function startWindowGesture(event) {
  if (!api.getWindowBounds || event.button !== 2 || event.target.closest('button, #loop-panel, [contenteditable], .model-canvas.orbiting, .video-card-controls')) return;
  suppressContextMenu = false;
  windowGesture = {
    pointer: event.pointerId,
    x: event.screenX,
    y: event.screenY,
    moved: false,
    bounds: api.getWindowBounds(),
    frame: 0,
  };
  board.setPointerCapture(event.pointerId);
}

board.addEventListener('pointerdown', startWindowGesture);
board.addEventListener('pointermove', event => {
  if (!windowGesture || windowGesture.pointer !== event.pointerId) return;
  const movement = windowGesture;
  movement.dx = event.screenX - movement.x;
  movement.dy = event.screenY - movement.y;
  movement.moved ||= Math.hypot(movement.dx, movement.dy) > 4;
  if (!movement.moved || movement.frame) return;
  board.classList.add('moving-window');
  movement.frame = requestAnimationFrame(async () => {
    movement.frame = 0;
    if (windowGesture !== movement) return;
    try {
      const bounds = await movement.bounds;
      if (windowGesture === movement) await api.moveWindow(bounds.x + movement.dx * bounds.scale, bounds.y + movement.dy * bounds.scale);
    } catch {}
  });
});

function endWindowGesture(event) {
  if (!windowGesture || windowGesture.pointer !== event.pointerId) return;
  const movement = windowGesture;
  windowGesture = null;
  suppressContextMenu = movement.moved;
  board.classList.remove('moving-window');
  if (!movement.moved || event.type !== 'pointerup') return;
  movement.bounds.then(bounds => api.moveWindow(bounds.x + movement.dx * bounds.scale, bounds.y + movement.dy * bounds.scale)).catch(() => {});
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) board.addEventListener(type, endWindowGesture);

function worldPoint(point) {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

function boardCenter() {
  return { x: board.clientWidth / 2, y: board.clientHeight / 2 };
}

function zoom(nextScale, screen = boardCenter()) {
  const worldAnchor = worldPoint(screen);
  view.scale = clamp(nextScale, 0.01, 8);
  view.x = screen.x - worldAnchor.x * view.scale;
  view.y = screen.y - worldAnchor.y * view.scale;
  renderView();
}

function boundsOf(group) {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const item of group) {
    bounds.left = Math.min(bounds.left, item.x);
    bounds.top = Math.min(bounds.top, item.y);
    bounds.right = Math.max(bounds.right, item.x + item.width);
    bounds.bottom = Math.max(bounds.bottom, item.y + item.height);
  }
  return bounds;
}

function renderSelectionFrame() {
  selectionFrame.hidden = selected.size < 2 || Boolean(selectedSection);
  if (selectionFrame.hidden) return;
  selectionFrame.toggleAttribute('data-locked', [...selected].some(isPositionLocked));
  const { left, top, right, bottom } = boundsOf(selected);
  selectionFrame.style.transform = `translate(${left}px, ${top}px)`;
  selectionFrame.style.width = right - left + 'px';
  selectionFrame.style.height = bottom - top + 'px';
}

function snapCandidates() {
  const margin = 8 / view.scale;
  const min = worldPoint({ x: 0, y: 0 });
  const max = worldPoint({ x: board.clientWidth, y: board.clientHeight });
  return items.filter(item => !selected.has(item) && !item.node.hidden &&
    item.x <= max.x + margin && item.x + item.width >= min.x - margin &&
    item.y <= max.y + margin && item.y + item.height >= min.y - margin);
}

function nearestSnap(start, end, crossStart, crossEnd, candidates, horizontal) {
  const anchors = [start, (start + end) / 2, end];
  const tolerance = 7 / view.scale;
  const reach = 96 / view.scale;
  let best;
  let distance = tolerance;
  let crossGap = Infinity;
  for (const card of candidates) {
    const cardStart = horizontal ? card.x : card.y;
    const cardSize = horizontal ? card.width : card.height;
    const cardCrossStart = horizontal ? card.y : card.x;
    const cardCrossEnd = cardCrossStart + (horizontal ? card.height : card.width);
    const gap = Math.max(0, cardCrossStart - crossEnd, crossStart - cardCrossEnd);
    if (gap > reach || cardStart > end + tolerance || cardStart + cardSize < start - tolerance) continue;
    const targets = [cardStart, cardStart + cardSize / 2, cardStart + cardSize];
    for (let source = 0; source < anchors.length; source++) {
      // Centers align with centers, while edges may also meet an opposing edge.
      for (let target = source === 1 ? 1 : 0; target < targets.length; target += 2) {
        const offset = targets[target] - anchors[source];
        const delta = Math.abs(offset);
        if (delta > distance || (delta === distance && gap >= crossGap)) continue;
        distance = delta;
        crossGap = gap;
        best = { offset, at: targets[target], crossStart: cardCrossStart, crossEnd: cardCrossEnd };
      }
    }
  }
  return best;
}

function showSnapGuide(line, match, start, end, vertical) {
  line.hidden = !match;
  if (!match) return;
  const axisOrigin = vertical ? view.x : view.y;
  const crossOrigin = vertical ? view.y : view.x;
  const axis = Math.round(match.at * view.scale + axisOrigin);
  const min = Math.round(Math.min(match.crossStart, start) * view.scale + crossOrigin) - 3;
  const max = Math.round(Math.max(match.crossEnd, end) * view.scale + crossOrigin) + 3;
  Object.assign(line.style, {
    left: (vertical ? axis : min) + 'px', top: (vertical ? min : axis) + 'px',
    width: (vertical ? 1 : max - min) + 'px', height: (vertical ? max - min : 1) + 'px',
  });
}

function moveSelection(dx, dy, bypass) {
  const { positions, snapBounds, candidates } = gesture;
  const left = snapBounds.left + dx;
  const right = snapBounds.right + dx;
  const top = snapBounds.top + dy;
  const bottom = snapBounds.bottom + dy;
  const xSnap = bypass ? null : nearestSnap(left, right, top, bottom, candidates, true);
  const ySnap = bypass ? null : nearestSnap(top, bottom, left, right, candidates, false);
  const xAdjust = xSnap?.offset ?? 0;
  const yAdjust = ySnap?.offset ?? 0;
  for (const position of positions) {
    position.item.autoSize = false;
    position.item.x = position.x + dx + xAdjust;
    position.item.y = position.y + dy + yAdjust;
    renderItem(position.item);
  }
  if (gesture.sectionBox) organization.updateBox(gesture.sectionId, {
    ...gesture.sectionBox, x: gesture.sectionBox.x + dx + xAdjust, y: gesture.sectionBox.y + dy + yAdjust,
  });
  showSnapGuide(verticalGuide, xSnap, top + yAdjust, bottom + yAdjust, true);
  showSnapGuide(horizontalGuide, ySnap, left + xAdjust, right + xAdjust, false);
}

function fit(group = items.filter(item => !item.node.hidden)) {
  if (!group.length) {
    Object.assign(view, { x: 0, y: 0, scale: 1 });
  } else {
    const bounds = boundsOf(group);
    const center = boardCenter();
    view.scale = clamp(Math.min(
      (board.clientWidth - 96) / (bounds.right - bounds.left),
      (board.clientHeight - 88) / (bounds.bottom - bounds.top), 2,
    ), 0.01, 8);
    view.x = center.x - (bounds.left + bounds.right) / 2 * view.scale;
    view.y = center.y - (bounds.top + bounds.bottom) / 2 * view.scale;
  }
  renderView();
}

function jumpToSearchResult({ item, note }) {
  if (item.node.hidden) organization.exitIsolation();
  const center = boardCenter();
  const fitScale = clamp(Math.min((board.clientWidth - 96) / item.width, (board.clientHeight - 88) / item.height), 0.01, 8);
  view.scale = Math.min(fitScale, Math.max(view.scale, 0.65));
  view.x = center.x - (item.x + item.width / 2) * view.scale;
  view.y = center.y - (item.y + item.height / 2) * view.scale;
  renderView();
  if (note) {
    openVideoNotes(item, [note]);
  } else {
    setTool('select');
    setSelection([item]);
  }
  item.node.classList.add('search-target');
  board.focus({ preventScroll: true });
}

function renderItem(item) {
  item.node.toggleAttribute('data-locked', isPositionLocked(item));
  item.node.style.transform = 'translate(' + item.x + 'px,' + item.y + 'px)';
  item.node.style.width = item.width + 'px';
  if (item.sectionId) organization.invalidate();
  item.node.style.height = item.height + 'px';
  if (item.type === 'text') item.media.style.fontSize = noteTextSize(item) + 'px';
  if (item.labelNode) renderTextAppearance(item, item.labelNode);
  if (item.type === 'image' && item.media.naturalHeight) {
    const aspect = item.media.naturalWidth / item.media.naturalHeight;
    const top = Math.max(0, (item.height - item.width / aspect) / 2);
    const left = Math.max(0, (item.width - item.height * aspect) / 2);
    item.media.style.clipPath = top > 0.01 || left > 0.01 ?
      'inset(' + top + 'px ' + left + 'px round var(--reference-radius))' : '';
  }
  if (selected.size > 1 && selected.has(item) && !selectionFrameUpdate) {
    selectionFrameUpdate = requestAnimationFrame(() => {
      selectionFrameUpdate = 0;
      renderSelectionFrame();
    });
  }
  if (item.videoCanvasVisible) scheduleWebVideoPreviews();
  if (styledSelection() === item) positionSelectionStyle();
}

function arrowSilhouette([start, tip, upper, , lower]) {
  const dx = tip[0] - start[0];
  const dy = tip[1] - start[1];
  const length = Math.hypot(dx, dy) || 1;
  const halfWidth = Math.hypot(upper[0] - lower[0], upper[1] - lower[1]) * 0.3;
  const nx = -dy / length * halfWidth;
  const ny = dx / length * halfWidth;
  const base = [(upper[0] + lower[0]) / 2, (upper[1] + lower[1]) / 2];
  return [[start[0] + nx, start[1] + ny], [base[0] + nx, base[1] + ny], upper, tip, lower,
    [base[0] - nx, base[1] - ny], [start[0] - nx, start[1] - ny]];
}

function drawPath(context, points, { stroke, width, fill, outline, shape }) {
  if (shape === 'arrow' && fill && points.length === 5) points = arrowSilhouette(points);
  const path = new Path2D();
  path.moveTo(points[0][0], points[0][1]);
  for (const [x, y] of points.slice(1)) path.lineTo(x, y);
  if (points.length === 1) path.lineTo(points[0][0] + 0.01, points[0][1]);
  if (shape !== 'line' && (fill || ['rectangle', 'ellipse', 'diamond', 'triangle'].includes(shape))) path.closePath();
  if (fill) {
    context.fillStyle = fill;
    context.fill(path);
  }
  if (outline === false) return path;
  context.strokeStyle = stroke;
  context.lineWidth = width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke(path);
  return path;
}

function legacyShape(points) {
  if (!points || ![5, 97].includes(points.length)) return null;
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.000001;
  if (points.length === 97 && same(points[0], points[96]) &&
      Math.abs(points[0][1] - points[48][1]) < 0.000001 && Math.abs(points[24][0] - points[72][0]) < 0.000001) return 'ellipse';
  if (points.length === 5) {
    const [a, b, c, d, e] = points;
    if (same(a, e) && a[1] === b[1] && b[0] === c[0] && c[1] === d[1] && d[0] === a[0]) return 'rectangle';
    if (same(b, d) && !same(a, b) && !same(c, e)) return 'arrow';
  }
  return null;
}

function paintDrawing(item) {
  const canvas = item.media;
  canvas.style.opacity = item.opacity ?? 1;
  canvas.width = Math.max(1, Math.min(3072, Math.ceil(item.width * 2)));
  canvas.height = Math.max(1, Math.min(3072, Math.ceil(item.height * 2)));
  const context = canvas.getContext('2d');
  context.scale(canvas.width / item.width, canvas.height / item.height);
  item.drawingPath = drawPath(context, item.points.map(([x, y]) => [x * item.width, y * item.height]), {
    stroke: item.stroke, width: item.lineWidth * item.width, fill: item.fill, outline: item.outline, shape: item.shape,
  });
  renderShapeLabel(item);
}

const pinterestPinPath = /^\/pin\/(?:[^/?#]+--)?\d{5,25}(?:[/?#]|$)/;
const pinterestDomain = /(?:^|\.)pinterest\.(?:com(?:\.au|\.br|\.mx)?|co\.uk|ca|de|fr|it|es|jp)$/;
function isPinterestLink(link) {
  if (!/^https?:\/\//i.test(link || '')) return false;
  const url = URL.parse(link);
  if (!url) return false;
  const { hostname, pathname } = url;
  if (hostname === 'pin.it' || hostname === 'www.pin.it') return pathname.length > 1;
  if (hostname === 'assets.pinterest.com' && pathname === '/ext/embed.html') {
    return /^\d{5,25}$/.test(url.searchParams.get('id') || '');
  }
  return pinterestDomain.test(hostname) && pinterestPinPath.test(pathname);
}

function couldBePinterestBoard(link) {
  const url = URL.parse(link || '');
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return false;
  if (/^(?:www\.)?pin\.it$/.test(url.hostname)) return url.pathname.length > 1;
  if (!pinterestDomain.test(url.hostname)) return false;
  const parts = /^\/([\w-]+)\/([\w-]+)\/?$/.exec(url.pathname);
  return Boolean(parts && !parts[2].startsWith('_') &&
    !/^(?:pin|ideas|search|today|settings|business|resource|help|explore|login|shopping)$/i.test(parts[1]));
}

function isXPostLink(link) {
  if (!/^https?:\/\//i.test(link || '')) return false;
  const url = URL.parse(link);
  return Boolean(url && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname)
    && /^\/(?:[\w]{1,15}\/status(?:es)?|i\/web\/status)\/\d{1,25}(?:\/video\/[1-9]\d*)?\/?$/.test(url.pathname));
}

function showMediaError(item, detail) {
  if (isVideo(item)) {
    marqueeVideoQueue.delete(item);
    item.videoFailed = true;
    item.playing = false;
    item.videoControls?.classList.add('preview-failed');
    refreshVideoCard(item);
  }
  const error = item.node.querySelector('.error-panel') || document.createElement('div');
  error.className = 'ui-alert error-panel';
  const title = document.createElement('strong');
  title.textContent = usesVideoCanvas(item) ? 'Canvas preview unavailable' : 'Media unavailable';
  const context = document.createElement('small');
  context.textContent = detail || item.name;
  error.replaceChildren(title, context);
  const sourceLabel = api.openWebsite && (isPinterestLink(item.path) ? 'Open Pin' : isXPostLink(item.path) ? 'Open on X' :
    item.offlinePreview && originalReferenceLink(item) ? 'Open original in browser' : '');
  const hasPoster = item.offlinePreview || (sourceLabel || usesVideoCanvas(item)) && item.poster?.naturalWidth;
  if (usesVideoCanvas(item)) {
    clearTimeout(item.videoLoadingTimer);
    item.videoLoading.remove();
  }
  if (sourceLabel || usesVideoCanvas(item)) {
    const open = document.createElement('button');
    open.className = 'ui-btn ui-btn--sm ui-btn--outline button preview-button';
    open.textContent = sourceLabel || 'Open video page';
    open.addEventListener('click', () => {
      if (sourceLabel) api.openWebsite(originalReferenceLink(item)).catch(err => toast(String(err)));
      else showVideoPreview(item);
    });
    if (hasPoster) {
      if (item.poster) item.poster.hidden = false;
      error.classList.add('poster-error');
      open.title = detail || open.textContent;
      error.replaceChildren();
    }
    error.append(open);
  } else if (api.openLocalFile && item.src?.startsWith('http://asset.localhost/')) {
    error.append(fileOpenButton(item));
  }
  item.media.hidden = true;
  if (item.offlineImage) syncOfflineVideoPoster(item);
  if (item.soundButton) item.soundButton.hidden = true;
  item.node.prepend(error);
}

function previewBounds() {
  const { x, y, width, height } = videoSurface.getBoundingClientRect();
  return { x, y, width, height };
}

function setPreviewMessage(message) {
  const status = element('video-preview-message');
  status.textContent = message;
  status.hidden = !message;
}

async function loadVideoPreview() {
  if (!previewItem) return;
  setPreviewMessage('Loading video preview…');
  try {
    await api.previewTikTok(previewItem.path, previewBounds());
  } catch (error) {
    if (videoDialog.open) setPreviewMessage(error.message || String(error));
  }
}

function showVideoPreview(item) {
  if (!usesVideoCanvas(item) || videoDialog.open) return;
  if (api.openVideoPanel) {
    api.openVideoPanel(item.path).catch(error => toast(error.message || String(error)));
    return;
  }
  previewItem = item;
  resumeInlinePreview = item.playing && !item.media.hidden;
  if (resumeInlinePreview) setPlayback(item, false);
  videoDialog.showModal();
  loadVideoPreview();
}

new ResizeObserver(() => {
  if (videoDialog.open) api.resizeTikTokPreview(previewBounds()).catch(() => {});
}).observe(videoSurface);

videoDialog.addEventListener('close', () => {
  api.closeTikTokPreview().catch(() => {});
  if (resumeInlinePreview && items.includes(previewItem)) setPlayback(previewItem, true);
  previewItem = null;
  resumeInlinePreview = false;
});

api.onTikTokPreview?.(({ state, message }) => {
  if (!videoDialog.open) return;
  if (state === 'close') videoDialog.close();
  else setPreviewMessage(state === 'ready' ? '' : message);
});

function initialMediaSize(item, width, height) {
  if (!item.autoSize || !width || !height || isPositionLocked(item)) return;
  if (deferSelectionMediaSize(item, initialMediaSize, width, height)) return;
  const factor = Math.min(item.maxWidth / width, item.maxHeight / height, 1);
  const nextWidth = Math.max(1, width * factor);
  const nextHeight = Math.max(1, height * factor);
  if (item.centerOnLoad) {
    item.x += (item.width - nextWidth) / 2;
    item.y += (item.height - nextHeight) / 2;
  }
  item.width = nextWidth;
  item.height = nextHeight;
  item.autoSize = false;
  renderItem(item);
}

function applyVideoSize(item, width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  if (deferSelectionMediaSize(item, applyVideoSize, width, height)) return;
  item.videoWidth = width;
  item.videoHeight = height;
  if (isPositionLocked(item)) return;
  if (item.autoSize) {
    initialMediaSize(item, width, height);
    return;
  }
  if (Math.abs(item.width / item.height / (width / height) - 1) < 0.001) return;
  const scale = Math.min(item.width / width, item.height / height);
  const nextWidth = width * scale;
  const nextHeight = height * scale;
  item.x += (item.width - nextWidth) / 2;
  item.y += (item.height - nextHeight) / 2;
  item.width = nextWidth;
  item.height = nextHeight;
  renderItem(item);
}

function deferSelectionMediaSize(item, apply, width, height) {
  if (!gesture?.mediaSizes || !(gesture.kind === 'section-resize' ? item.sectionId === gesture.sectionId : gesture.base.has(item))) return false;
  gesture.mediaSizes.set(item, { apply, width, height });
  return true;
}

function usesVideoCanvas(item) {
  return item?.type === 'tiktok' || (api.webVideoCanvas && ['youtube', 'webvideo'].includes(item?.type));
}

function controlVideoCanvas(item, type, value) {
  if (!item.canvasPlayerId) return;
  (api.controlVideoCanvas ?? api.controlTikTokCanvas)(item.canvasPlayerId, type, value).catch(() => {});
}

const webVideoItems = new Map();
const idleVideoQueue = new Set();
const idleVideoSlots = new Set();
const parkedVideoPlayers = new Map();
const marqueeVideoQueue = new Set();
const nativeVideoStills = new Map();
const nativeVideoReleases = new Set();
const webVideoPreviewSizes = [192, 256, 384, 512, 700];
const videoHoverDelay = 100;
const parkedVideoLifetime = 4000;
const marqueeVideoBatchInterval = 120;
let closingIdlePreviews = 0;
let previewScheduler;
let marqueeVideoScheduler;
let nextMarqueeVideoBatch = 0;
let webVideoPreviewUpdate;
let lastVideoPreviewScale;
let nativeVideoReleaseBatch;

function videoPreviewScale() {
  return view.scale * Math.min(devicePixelRatio, 2);
}

function webVideoPreview(item) {
  const focused = item.videoHovered || loopItem === item || selected.size === 1 && selected.has(item);
  const displayed = Math.max(item.width, item.height) * videoPreviewScale();
  const minimum = focused ? 384 : 192;
  const target = Math.max(minimum, displayed);
  const pixels = webVideoPreviewSizes.find(size => size >= target) ?? 700;
  return { pixels, interval: !item.videoCanvasActive ? 160 : item.videoPaused ? 100 : focused ? 50 : 83 };
}

function updateWebVideoPreview(item) {
  if (!api.webVideoCanvas || !item.videoCanvasVisible) return;
  const preview = webVideoPreview(item);
  if (item.webVideoPreview?.pixels === preview.pixels && item.webVideoPreview.interval === preview.interval) return;
  item.webVideoPreview = preview;
  controlVideoCanvas(item, 'preview', preview);
}

function scheduleWebVideoPreviews() {
  if (!api.webVideoCanvas || webVideoPreviewUpdate) return;
  webVideoPreviewUpdate = requestAnimationFrame(() => {
    webVideoPreviewUpdate = 0;
    webVideoItems.forEach(updateWebVideoPreview);
  });
}

function needsIdleWebVideo(item) {
  const poster = item.poster;
  return !item.offlinePreview && !item.videoHasFrame && !item.videoPreviewDeferred &&
    (!poster || poster.complete && !poster.naturalWidth);
}

function scheduleIdlePreviews() {
  if (previewScheduler || marqueeVideoQueue.size || !idleVideoQueue.size || idleVideoSlots.size + closingIdlePreviews >= 2) return;
  previewScheduler = requestAnimationFrame(() => {
    previewScheduler = null;
    while (!marqueeVideoQueue.size && idleVideoQueue.size && idleVideoSlots.size + closingIdlePreviews < 2) {
      const item = idleVideoQueue.values().next().value;
      idleVideoQueue.delete(item);
      if (!item.node.isConnected || item.node.hidden || !item.videoVisible || document.hidden || item.videoFailed || !needsIdleWebVideo(item)) continue;
      idleVideoSlots.add(item);
      setWebVideoVisibility(item, true, false, false);
    }
  });
}

function scheduleMarqueeVideos() {
  if (marqueeVideoScheduler || !marqueeVideoQueue.size) return;
  marqueeVideoScheduler = setTimeout(() => {
    marqueeVideoScheduler = null;
    const center = worldPoint(boardCenter());
    const distance = item => (item.x + item.width / 2 - center.x) ** 2 + (item.y + item.height / 2 - center.y) ** 2;
    const batch = [...marqueeVideoQueue].sort((a, b) => distance(a) - distance(b)).slice(0, 2);
    if (batch.length) nextMarqueeVideoBatch = performance.now() + marqueeVideoBatchInterval;
    for (const item of batch) {
      marqueeVideoQueue.delete(item);
      item.marqueeBatchReady = true;
      syncVideoPlayback(item);
    }
    scheduleMarqueeVideos();
    scheduleIdlePreviews();
  }, Math.max(0, nextMarqueeVideoBatch - performance.now()));
}

function releaseIdleSlot(item) {
  if (idleVideoSlots.delete(item)) scheduleIdlePreviews();
}

function unparkVideoPlayer(item) {
  clearTimeout(parkedVideoPlayers.get(item));
  parkedVideoPlayers.delete(item);
}

function closeVideoPlayer(item) {
  unparkVideoPlayer(item);
  const id = item.canvasPlayerId;
  item.canvasPlayerId = null;
  item.videoReady = false;
  item.webVideoPreview = null;
  if (!id) {
    releaseIdleSlot(item);
    return;
  }
  webVideoItems.delete(id);
  const idle = idleVideoSlots.delete(item);
  if (idle) closingIdlePreviews++;
  (api.closeVideoCanvas ?? api.closeTikTokCanvas)(id).catch(() => {}).finally(() => {
    if (idle) {
      closingIdlePreviews--;
      scheduleIdlePreviews();
    }
  });
}

const mediaObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const item = entry.target.reference;
    if (!item.node.isConnected) continue;
    const visible = entry.isIntersecting && entry.intersectionRatio > 0;
    if (item.type === 'website') {
      websiteCards.visibility(item, visible);
      continue;
    }
    if (item.type === 'model') {
      item.modelVisible = visible;
      if (visible && !item.modelMounted) {
        item.modelMounted = true;
        mountModelCard(item);
      }
      item.setModelVisible?.(visible && !document.hidden);
      continue;
    }
    item.videoVisible = visible;
    syncVideoPlayback(item);
  }
  void websiteCards.flush();
}, { root: board });

function setWebVideoVisibility(item, visible, active, playing) {
  const wasVisible = item.videoCanvasVisible;
  if (wasVisible === visible && active === item.videoCanvasActive) return;
  item.videoCanvasVisible = visible;
  item.videoCanvasActive = active;
  clearTimeout(item.videoLoadTimeout);
  if (visible && !item.videoHasFrame) {
    item.videoLoadTimeout = setTimeout(() => {
      if (active) {
        failVideoCanvas(item, 'The site did not respond in time.');
      } else {
        item.videoPreviewDeferred = true;
        syncVideoPlayback(item);
      }
    }, active ? 35000 : 9000);
  }
  if (visible) {
    unparkVideoPlayer(item);
    if (wasVisible) return;
    if (!item.canvasPlayerId) {
      item.canvasPlayerId = ++nextVideoID;
      item.webVideoPreview = webVideoPreview(item);
      webVideoItems.set(item.canvasPlayerId, item);
    }
    const id = item.canvasPlayerId;
    (api.startVideoCanvas ?? api.startTikTokCanvas)(id, item.path, playing, item.time, item.muted, item.webVideoPreview)
      .then(() => {
        if (webVideoItems.get(id) !== item || !item.videoCanvasVisible) return;
        applyRange(item);
        applySound(item);
        controlVideoCanvas(item, 'play', item.playing);
      }).catch(error => {
        if (webVideoItems.get(id) === item) failVideoCanvas(item, error.message || String(error));
      });
  } else if (wasVisible) {
    if (idleVideoSlots.has(item) || document.hidden) {
      closeVideoPlayer(item);
    } else {
      (api.hideVideoCanvas ?? api.hideTikTokCanvas)(item.canvasPlayerId).catch(() => {});
      parkedVideoPlayers.set(item, setTimeout(() => closeVideoPlayer(item), parkedVideoLifetime));
      if (parkedVideoPlayers.size > 2) closeVideoPlayer(parkedVideoPlayers.keys().next().value);
    }
  }
}

function updateVideoLoadingCue(item, playing) {
  const loading = item.videoLoading;
  if (!loading?.isConnected) return;
  clearTimeout(item.videoLoadingTimer);
  loading.classList.remove('is-loading');
  loading.textContent = playing || loading.classList.contains('has-poster') ? '' : 'Hover to preview';
  if (playing) {
    item.videoLoadingTimer = setTimeout(() => {
      loading.textContent = 'Loading video…';
      loading.classList.add('is-loading');
    }, 400);
  }
}

function discardNativeVideoStill(item) {
  nativeVideoStills.get(item)?.remove();
  nativeVideoStills.delete(item);
}

function keepNativeVideoStill(item) {
  const { media } = item;
  if (media.readyState < 2 || !media.videoWidth || !media.videoHeight) return;
  const still = document.createElement('canvas');
  const scale = Math.min(1, 320 / Math.max(media.videoWidth, media.videoHeight));
  still.width = Math.max(1, Math.round(media.videoWidth * scale));
  still.height = Math.max(1, Math.round(media.videoHeight * scale));
  still.className = 'native-video-still';
  try {
    still.getContext('2d', { alpha: false }).drawImage(media, 0, 0, still.width, still.height);
  } catch { return; }
  discardNativeVideoStill(item);
  if (nativeVideoStills.size >= 24) discardNativeVideoStill(nativeVideoStills.keys().next().value);
  media.after(still);
  nativeVideoStills.set(item, still);
}

function releaseNativeVideos() {
  nativeVideoReleaseBatch = null;
  for (let count = 0; count < 3 && nativeVideoReleases.size; count++) {
    const item = nativeVideoReleases.values().next().value;
    nativeVideoReleases.delete(item);
    const { media } = item;
    if (!media.hasAttribute('src')) continue;
    item.resumeVideoAt ??= item.pausedVideoTime ?? media.currentTime;
    keepNativeVideoStill(item);
    media.pause();
    media.removeAttribute('src');
    media.load();
    syncOfflineVideoPoster(item);
  }
  if (nativeVideoReleases.size) nativeVideoReleaseBatch = setTimeout(releaseNativeVideos, 32);
}

function syncNativeVideoSource(item, visible) {
  const { media } = item;
  if (visible || !document.hidden && loopItem === item) {
    clearTimeout(item.videoReleaseTimer);
    item.videoReleaseTimer = null;
    nativeVideoReleases.delete(item);
    if (!media.hasAttribute('src')) {
      const poster = item.cachedPoster || item.thumbnail;
      if (poster) media.poster = poster;
      media.src = item.src;
    }
  } else if (item.localVideo && media.hasAttribute('src') && !item.videoReleaseTimer && !nativeVideoReleases.has(item)) {
    item.videoReleaseTimer = setTimeout(() => {
      item.videoReleaseTimer = null;
      nativeVideoReleases.add(item);
      nativeVideoReleaseBatch ||= setTimeout(releaseNativeVideos, 32);
    }, 4000);
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) parkedVideoPlayers.forEach((_, item) => closeVideoPlayer(item));
  for (const item of items) {
    item.setModelVisible?.(item.modelVisible && !document.hidden);
    syncVideoPlayback(item);
  }
});

function removeReference(item) {
  if (orbitItem === item) setModelOrbit(null);
  if (isVideo(item) || item.type === 'model' || item.type === 'website') mediaObserver.unobserve(item.node);
  if (item.type === 'website') websiteCards.remove(item);
  item.disposeMedia?.();
  if (isVideo(item)) {
    marqueeVideoQueue.delete(item);
    clearTimeout(item.videoHoverTimer);
    clearTimeout(item.videoCardSeekTimer);
  }
  if (usesVideoCanvas(item)) {
    clearTimeout(item.videoLoadingTimer);
    clearTimeout(item.videoLoadTimeout);
    idleVideoQueue.delete(item);
    closeVideoPlayer(item);
  }
  item.node.remove();
}

function failVideoCanvas(item, message) {
  clearTimeout(item.videoLoadTimeout);
  item.videoFailed = true;
  item.videoError = message;
  item.playing = false;
  closeVideoPlayer(item);
  showMediaError(item, message);
  if (loopItem === item) closeLoop();
}

(api.onVideoCanvasStatus ?? api.onTikTokCanvasStatus)((id, status) => {
  const item = webVideoItems.get(id);
  if (!item || item.videoFailed) return;
  if (gesture?.kind !== 'resize' || gesture.item !== item) applyVideoSize(item, status.width, status.height);
  if (status.state === 'error') {
    failVideoCanvas(item, status.message);
    return;
  }
  if (!item.videoReady) {
    item.videoReady = true;
    applyRange(item);
    applySound(item);
    controlVideoCanvas(item, 'play', item.playing);
  }
  const durationChanged = item.duration !== status.duration;
  item.duration = status.duration;
  item.time = status.time;
  if (durationChanged) videoNoteDurationChanged(item);
  const stopped = status.ended && item.playing;
  if (stopped) setPlayback(item, false);
  refreshVisibleVideoTimeline(item);
  if (loopItem === item) {
    if (durationChanged) refreshLoop();
    else {
      refreshPlayhead();
      if (stopped) refreshPlay();
    }
  }
});

(api.onVideoCanvasFrame ?? api.onTikTokCanvasFrame)(async (id, image) => {
  const item = webVideoItems.get(id);
  if (!item || item.videoFailed || item.decodingFrame) return;
  item.decodingFrame = true;
  try {
    const bitmap = await createImageBitmap(new Blob([image], { type: 'image/jpeg' }));
    try {
      if (webVideoItems.get(id) !== item || item.videoFailed) return;
      const canvas = item.media;
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const firstFrame = !item.videoHasFrame;
      item.videoHasFrame = true;
      syncOfflineVideoPoster(item);
      if (item.poster) item.poster.hidden = true;
      clearTimeout(item.videoLoadTimeout);
      clearTimeout(item.videoLoadingTimer);
      item.videoLoading.remove();
      if (firstFrame) syncVideoPlayback(item);
    } finally {
      bitmap.close();
    }
  } catch {
    // The next frame can replace a dropped image.
  } finally {
    item.decodingFrame = false;
  }
});

async function attachPlayer(item) {
  const origin = await playerOrigin;
  if (!items.includes(item)) return;
  item.media.src = origin + '/youtube.html?id=' + encodeURIComponent(item.videoId);
  item.media.addEventListener('load', () => applyRange(item));
}

function addItem(data, position, id = ++nextID) {
  const sectionId = organization.hasSection(data.sectionId) ? data.sectionId : undefined;
  const item = {
    ...data,
    id,
    tags: normalizeReferenceTags(data.tags).slice(0, referenceTagLimit),
    locked: data.locked === true,
    offlinePreview: validOfflinePreview(data.offlinePreview) ? data.offlinePreview : undefined,
    sectionId,
    sectionScale: sectionId && Number.isFinite(data.sectionScale) && data.sectionScale >= 0.000001 && data.sectionScale < 1 ? data.sectionScale : undefined,
    width: data.width || ({ text: 240, tiktok: 216, website: 400 }[data.type] || 320),
    height: data.height || ({ text: 126, tiktok: 384, audio: 116, file: 126, model: 220, website: 225 }[data.type] || 180),
    loopPairs: data.loopPairs || [[0, 100]],
    activeLoopPair: data.activeLoopPair || 0,
    loopEnabled: data.loopEnabled !== false,
    playing: false,
    videoPaused: false,
    marqueePlayback: false,
    videoHovered: false,
    videoVisible: false,
    muted: true,
    duration: 0,
    time: 0,
    autoSize: data.autoSize ?? (!data.width && !data.height),
    centerOnLoad: data.centerOnLoad ?? Boolean(position),
    maxWidth: data.maxWidth ?? Math.max(48, Math.min(420, board.clientWidth * 0.62) / view.scale),
    maxHeight: data.maxHeight ?? Math.max(48, Math.min(320, board.clientHeight * 0.72) / view.scale),
  };
  if (position && item.type !== 'drawing') {
    const factor = Math.min(item.maxWidth / item.width, item.maxHeight / item.height, 1);
    item.width *= factor;
    item.height *= factor;
  }
  item.x = data.x ?? position.x - item.width / 2;
  item.y = data.y ?? position.y - item.height / 2;
  const node = document.createElement('article');
  node.className = 'reference';
  node.setAttribute('aria-label', item.name || 'Drawing');
  node.reference = item;
  item.node = node;
  organization.restoreItemVisibility(item);
  const tags = { image: 'img', video: 'video', text: 'div', drawing: 'canvas', youtube: 'iframe', audio: 'section', file: 'section', model: 'canvas', website: 'section' };
  const media = document.createElement(usesVideoCanvas(item) ? 'canvas' : tags[item.type]);
  item.media = media;
  node.append(media);
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('span');
    handle.className = 'resize-handle resize-' + corner;
    handle.dataset.corner = corner;
    node.append(handle);
  }
  if (item.type === 'text') {
    for (const edge of ['n', 'e', 's', 'w']) {
      const handle = document.createElement('span');
      handle.className = 'resize-handle resize-edge resize-' + edge;
      handle.dataset.edge = edge;
      node.append(handle);
    }
  }
  node.style.zIndex = items.length;
  items.push(item);
  world.append(node);

  if (item.type === 'text') {
    media.className = 'note-body';
    media.textContent = item.path;
    renderNoteColors(item);
  } else if (item.type === 'drawing') {
    if (item.shape === undefined) item.shape = legacyShape(item.points);
    paintDrawing(item);
  } else if (item.type === 'audio') {
    mountAudio(item);
  } else if (item.type === 'file') {
    mountFileCard(item);
  } else if (item.type === 'website') {
    if (websiteCards.mount(item)) mediaObserver.observe(node);
  } else if (item.type === 'model') {
    media.className = 'model-canvas';
    mediaObserver.observe(node);
  } else if (usesVideoCanvas(item)) {
    media.className = 'web-video-canvas';
    item.decodingFrame = false;
    item.videoCanvasVisible = false;
    item.videoCanvasActive = false;
    item.videoPreviewDeferred = false;
    item.videoReady = false;
    item.videoFailed = false;
    item.videoHasFrame = false;
    const loading = document.createElement('div');
    loading.className = 'video-loading';
    loading.setAttribute('role', 'status');
    loading.textContent = 'Hover to preview';
    item.videoLoading = loading;
    node.append(loading);
    const posterSource = item.cachedPoster || item.thumbnail;
    if (posterSource) {
      const poster = document.createElement('img');
      item.poster = poster;
      poster.alt = '';
      poster.hidden = true;
      poster.className = 'web-video-poster';
      poster.referrerPolicy = 'no-referrer';
      poster.addEventListener('load', () => {
        if (item.videoHasFrame || !item.node.isConnected) return;
        initialMediaSize(item, poster.naturalWidth, poster.naturalHeight);
        if (item.videoFailed) {
          showMediaError(item, item.videoError);
          return;
        }
        poster.hidden = false;
        loading.classList.add('has-poster');
        if (!item.playing) loading.textContent = '';
        syncVideoPlayback(item);
      });
      poster.addEventListener('error', () => {
        if (item.cachedPoster && item.thumbnail && poster.src !== item.thumbnail) poster.src = item.thumbnail;
        else syncVideoPlayback(item);
      });
      node.insertBefore(poster, loading);
      poster.src = posterSource;
    }
  } else if (item.type === 'youtube') {
    media.title = item.name;
    media.sandbox = 'allow-scripts allow-same-origin allow-presentation';
    media.allow = 'autoplay; encrypted-media';
    attachPlayer(item).catch(() => showMediaError(item, item.name + ' player could not start.'));
  } else {
    media.addEventListener('error', () => {
      if (item.type === 'image' && item.offlinePreview && media.getAttribute('src') === item.offlinePreview && item.src) {
        media.src = item.src;
        return;
      }
      showMediaError(item, /^https?:/.test(item.path) ? 'This media link could not be loaded.' : item.name);
    });
    if (item.type === 'image') {
      media.alt = item.name;
      media.draggable = false;
      media.decoding = 'async';
      if (api.webVideoCanvas && !/^https?:/i.test(item.path)) media.crossOrigin = 'anonymous';
      if (!item.autoSize) media.loading = 'lazy';
      media.addEventListener('load', () => {
        if (item.autoSize) initialMediaSize(item, media.naturalWidth, media.naturalHeight);
        else renderItem(item);
      });
      media.src = item.offlinePreview || item.src;
    } else {
      item.localVideo = !/^https?:\/\//i.test(item.path);
      if (api.importImage && item.localVideo) media.crossOrigin = 'anonymous';
      media.preload = 'metadata';
      media.muted = true;
      media.loop = item.loopEnabled;
      media.playsInline = true;
      trackNativeSound(item, media);
      media.addEventListener('loadedmetadata', () => {
        item.duration = media.duration;
        const resume = item.resumeVideoAt;
        delete item.resumeVideoAt;
        if (resume !== undefined && hasDuration(item)) media.currentTime = clamp(resume, 0, media.duration);
        if (media.audioTracks && !media.audioTracks.length) item.soundButton.hidden = true;
        applyVideoSize(item, media.videoWidth, media.videoHeight);
        videoNoteDurationChanged(item);
        if (loopItem === item) refreshLoop();
        if (resume !== undefined) syncVideoPlayback(item);
      });
      const clearStill = () => {
        if (!media.seeking && media.readyState >= 2 && item.resumeVideoAt === undefined) discardNativeVideoStill(item);
        syncOfflineVideoPoster(item);
      };
      media.addEventListener('loadeddata', clearStill);
      media.addEventListener('seeked', clearStill);
      media.addEventListener('resize', () => applyVideoSize(item, media.videoWidth, media.videoHeight));
      media.addEventListener('timeupdate', () => {
        if (!media.hasAttribute('src') || item.resumeVideoAt !== undefined) return;
        enforceVideoRange(item, media.currentTime);
        item.time = media.currentTime;
        refreshVisibleVideoTimeline(item);
        if (loopItem === item) refreshPlayhead();
      });
      media.addEventListener('ended', () => setPlayback(item, false));
      let frameCallback;
      if (media.requestVideoFrameCallback) {
        const watch = (_, frame) => {
          frameCallback = undefined;
          enforceVideoRange(item, frame.mediaTime);
          item.watchVideoRange();
        };
        item.watchVideoRange = () => {
          const [start, end] = rangeOf(item);
          const watching = item.playing && item.loopEnabled && (start > 0 || end < 100);
          if (watching && frameCallback === undefined) frameCallback = media.requestVideoFrameCallback(watch);
          if (!watching && frameCallback !== undefined) {
            media.cancelVideoFrameCallback(frameCallback);
            frameCallback = undefined;
          }
        };
      }
      item.disposeMedia = () => {
        clearTimeout(item.videoReleaseTimer);
        nativeVideoReleases.delete(item);
        discardNativeVideoStill(item);
        if (frameCallback !== undefined) media.cancelVideoFrameCallback(frameCallback);
        media.pause();
        media.removeAttribute('src');
        media.load();
      };
    }
  }
  if (item.type === 'image') renderImagePalette(item);
  if (isVideo(item)) {
    refreshOfflinePreview(item);
    const overlay = document.createElement('div');
    overlay.className = 'video-overlay';
    node.append(overlay);
    mountSoundButton(item, overlay);
    mountVideoNotes(item, data.videoNotes, overlay);
    mediaObserver.observe(node);
    node.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      item.videoHovered = true;
      const ready = usesVideoCanvas(item) ? item.videoReady || item.canvasPlayerId && !item.videoCanvasVisible :
        item.type !== 'video' || item.localVideo || item.media.readyState >= 2;
      clearTimeout(item.videoHoverTimer);
      item.videoHoverReady = ready;
      if (!ready) item.videoHoverTimer = setTimeout(() => {
        item.videoHoverReady = true;
        syncVideoPlayback(item);
      }, videoHoverDelay);
      syncVideoPlayback(item);
      refreshVideoCard(item);
    });
    node.addEventListener('pointerleave', () => {
      item.videoHovered = false;
      item.videoHoverReady = false;
      clearTimeout(item.videoHoverTimer);
      syncVideoPlayback(item);
    });
  }
  renderItem(item);
  return item;
}
function referenceSnapshot(item) {
  const { type, path, x, y, width, height, points, stroke, lineWidth, opacity, shape, fill, outline,
    loopPairs, activeLoopPair, loopEnabled, videoNotes, textColor, textSize, noteFill, textBold, textAlign, shapeLabel, palette, groupId, sourceUrl,
    tags, locked, offlinePreview, sectionScale } = item;
  const sourcedMedia = type === 'image' ? isPinterestLink(path) :
    isVideo(item) && (isPinterestLink(path) || isXPostLink(path));
  return { type, path, x, y, width, height, points, stroke, lineWidth, opacity, shape, fill, outline,
    loopPairs, activeLoopPair, loopEnabled, videoNotes, textColor, textSize, noteFill, textBold, textAlign, shapeLabel, palette, groupId, sourceUrl,
    tags: tags?.length ? tags : undefined, locked: locked === true || undefined, offlinePreview, sectionId: item.sectionId, sectionScale,
    ...(type === 'website' && { name: item.name, thumbnail: item.thumbnail }),
    ...(sourcedMedia && { name: item.name, src: item.src, thumbnail: item.thumbnail }) };
}

function fileOpenButton(item) {
  const button = document.createElement('button');
  button.className = 'ui-btn ui-btn--sm ui-btn--outline button outline';
  button.textContent = 'Open file';
  button.addEventListener('click', () => api.openLocalFile?.(item.path).catch(error => toast(String(error))));
  return button;
}

function fileHeading(item, kind) {
  const heading = document.createElement('strong');
  heading.textContent = item.name;
  const type = document.createElement('small');
  const extension = item.name.split('.').pop().toUpperCase();
  const size = item.size >= 1024 * 1024 ? (item.size / (1024 * 1024)).toFixed(1) + ' MB' :
    item.size > 0 ? Math.max(1, Math.round(item.size / 1024)) + ' KB' : '';
  type.textContent = [extension !== item.name.toUpperCase() ? extension : kind, size].filter(Boolean).join(' · ');
  item.media.append(heading, type);
}

function mountAudio(item) {
  item.media.className = 'ui-card mixed-card audio-card';
  fileHeading(item, 'Audio');
  const audio = document.createElement('audio');
  audio.setAttribute('aria-label', item.name);
  audio.className = 'audio-controls';
  audio.controls = true;
  audio.muted = true;
  trackNativeSound(item, audio);
  audio.preload = 'metadata';
  audio.addEventListener('error', () => showMediaError(item, 'This audio codec is unavailable.'));
  audio.src = item.src;
  item.media.append(audio);
  mountSoundButton(item, item.node);
  item.disposeMedia = () => { audio.pause(); audio.removeAttribute('src'); audio.load(); };
}

function mountSoundButton(item, parent) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost media-sound';
  button.setAttribute('aria-label', 'Sound for ' + item.name);
  const icon = document.createElement('i');
  button.append(icon);
  item.soundButton = button;
  item.soundIcon = icon;
  button.addEventListener('click', () => {
    item.muted = !item.muted;
    applySound(item);
    refreshSoundButton(item);
  });
  parent.append(button);
  refreshSoundButton(item);
}

function refreshSoundButton(item) {
  if (!item.soundButton) return;
  item.soundButton.setAttribute('aria-pressed', String(!item.muted));
  item.soundButton.dataset.tip = item.muted ? 'Unmute' : 'Mute';
  setIcon(item.soundIcon, item.muted ? 'sound-off' : 'sound-on');
}

function trackNativeSound(item, media) {
  item.soundMedia = media;
  media.addEventListener('volumechange', () => {
    const muted = media.muted || media.volume === 0;
    if (item.muted === muted) return;
    item.muted = muted;
    refreshSoundButton(item);
  });
}

function applySound(item) {
  if (item.soundMedia) {
    if (!item.muted && item.soundMedia.volume === 0) item.soundMedia.volume = 1;
    item.soundMedia.muted = item.muted;
  } else if (usesVideoCanvas(item)) {
    controlVideoCanvas(item, 'mute', item.muted);
  } else if (item.type === 'youtube') {
    sendPlayer(item, 'mute', item.muted);
  }
}

function mountFileCard(item) {
  item.media.className = 'ui-card mixed-card file-card';
  fileHeading(item, 'File');
  item.media.append(fileOpenButton(item));
  if (!/\.(txt|md|csv|tsv|json|js|ts|rs|py|css|html|toml|yaml|yml|xml)$/i.test(item.name)) return;
  fetch(item.src, { headers: { Range: 'bytes=0-8191' } }).then(async response => {
    if (!response.ok || !item.node.isConnected) return;
    const stream = response.body?.getReader();
    if (!stream) return;
    try {
      const { value } = await stream.read();
      if (!value) return;
      const excerpt = document.createElement('pre');
      excerpt.textContent = new TextDecoder().decode(value.slice(0, 512)).trim();
      if (excerpt.textContent) item.media.append(excerpt);
    } finally {
      await stream.cancel();
    }
  }).catch(() => {});
}

function mountModelCard(item) {
  const actions = document.createElement('div');
  actions.className = 'model-actions';
  actions.setAttribute('role', 'group');
  actions.setAttribute('aria-label', 'Model view');
  actions.hidden = true;
  const orbit = document.createElement('button');
  orbit.className = 'ui-btn ui-btn--sm ui-btn--default button model-orbit';
  orbit.textContent = 'Orbit';
  orbit.setAttribute('aria-pressed', 'false');
  const zoomControls = document.createElement('div');
  zoomControls.className = 'model-zoom';
  zoomControls.hidden = true;
  actions.append(zoomControls, orbit);
  item.node.append(actions);
  import('./multimedia.js').then(module => module.mountModel(item.media, item.src, item.path, api.localAsset))
    .then(model => {
      if (!model || !item.node.isConnected) { model?.dispose(); return; }
      item.disposeMedia = model.dispose;
      item.setModelVisible = model.setVisible;
      if (model.setVisible) model.setVisible(item.modelVisible && !document.hidden);
      else mediaObserver.unobserve(item.node);
      item.setOrbit = enabled => {
        model.setOrbit(enabled);
        orbit.setAttribute('aria-pressed', String(enabled));
        orbit.textContent = enabled ? 'Done' : 'Orbit';
        zoomControls.hidden = !enabled;
      };
      orbit.addEventListener('click', () => {
        if (orbitItem === item) setModelOrbit(null);
        else {
          setTool('select');
          setSelection([item]);
          setModelOrbit(item);
        }
      });
      for (const direction of ['out', 'in']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--default';
        button.title = 'Zoom model ' + direction;
        button.setAttribute('aria-label', button.title);
        const icon = document.createElement('i');
        setIcon(icon, 'zoom-' + direction);
        button.append(icon);
        button.addEventListener('click', () => model.zoom(direction === 'in'));
        zoomControls.append(button);
      }
      actions.hidden = false;
    }).catch(() => {
      mediaObserver.unobserve(item.node);
      if (item.node.isConnected) showMediaError(item, 'This model or a linked asset could not be loaded.');
    });
}

function setModelOrbit(item) {
  if (orbitItem === item) return;
  orbitItem?.setOrbit(false);
  orbitItem = item;
  orbitItem?.setOrbit(true);
}

function sceneSnapshot() {
  const camera = organization.cameraForSave();
  return {
    format: 'frame', version: 1, currentScale: camera.scale,
    translate: { translateX: camera.x, translateY: camera.y },
    ...organization.getData(),
    elements: items.map(referenceSnapshot),
  };
}

function addGroup(media, point = boardCenter()) {
  if (!media.length) return;
  const before = historyState();
  const position = worldPoint(point);
  const added = media.map((item, index) => addItem(item, {
    x: position.x + index * 28 / view.scale,
    y: position.y + index * 26 / view.scale,
  }));
  added.forEach(organization.assignPosition);
  setTool('select');
  setSelection(added);
  changed(before);
}

async function importPinterestSection(link, point = boardCenter(), canInsert = () => true) {
  if (!api.importPinterestBoard || !couldBePinterestBoard(link)) return false;
  const loading = 'Reading Pinterest board…';
  toast(loading, 0);
  let result;
  try {
    result = await api.importPinterestBoard(link);
  } finally {
    if (element('toast').textContent === loading) element('toast').hidden = true;
  }
  if (!result) return false;
  if (!canInsert()) return true;

  const padding = sectionCardPadding;
  const title = Array.from(result.name?.trim() || 'Pinterest board').slice(0, 80).join('');
  const prepared = result.pins.slice(0, 100).map((pin, index) => {
    const scale = Math.min(176 / pin.width, 150 / pin.height);
    return { ...pin, width: pin.width * scale, height: pin.height * scale, x: index, y: 0 };
  });
  const layout = masonryLayout(prepared, sectionCardGap);
  const origin = worldPoint(point);
  const box = { ...origin, width: layout.width + padding * 2, height: layout.height + padding * 2 };
  const bounds = boundsOf([...items, ...organization.getData().sections.flatMap(section => section.box ? [section.box] : [])]);
  if (box.x < bounds.right + sectionCardGap && box.x + box.width > bounds.left - sectionCardGap &&
      box.y < bounds.bottom + sectionCardGap && box.y + box.height > bounds.top - sectionCardGap) box.x = bounds.right + padding;

  const before = historyState();
  organization.exitIsolation();
  const added = layout.positions.map(({ item, x, y }) => addItem({ ...item, x: box.x + padding + x, y: box.y + padding + y }));
  setTool('select');
  organization.createSection(box, { name: title, before, members: added });
  fit([box]);
  const count = added.length;
  toast(result.total > count && count < 100 ? `Imported ${count} pins · Pinterest shared part of this board` : `Imported ${count} ${count === 1 ? 'pin' : 'pins'}`);
  return true;
}

function cloneGroup(group, distance) {
  if (!group.length) return;
  const before = historyState();
  const shift = distance / view.scale;
  const ids = new Map();
  const added = group.map(item => {
    if (item.groupId && !ids.has(item.groupId)) ids.set(item.groupId, crypto.randomUUID());
    return addItem({ ...itemState(item), x: item.x + shift, y: item.y + shift, groupId: ids.get(item.groupId) });
  });
  added.forEach(organization.assignPosition);
  setTool('select');
  setSelection(added);
  changed(before);
}

function clearBoard() {
  boardSearch.reset();
  boardRecovery.reset();
  organization.exitIsolation();
  organization.setData({});
  setSelection([]);
  for (const item of items) removeReference(item);
  items.length = 0;
  Object.assign(view, { x: 0, y: 0, scale: 1 });
  boardPath = null;
  revision = 0;
  savedRevision = 0;
  undoStack.length = 0;
  redoStack.length = 0;
  setTool('select');
  renderView();
  refreshDirty();
}

async function canReplace(action) {
  return revision === savedRevision || api.confirmDiscard(action);
}

async function open(path) {
  if (!await canReplace('Open another board')) return false;
  const message = 'Opening board…';
  toast(message, 0);
  let result;
  try {
    result = path ? await api.openBoard(path) : await api.selectBoard();
  } finally {
    if (element('toast').textContent === message) element('toast').hidden = true;
  }
  if (!result) return false;
  loadBoard(result);
  return true;
}

function loadBoard(result) {
  clearBoard();
  boardPath = result.filePath;
  const scene = result.scene;
  organization.setData(scene);
  Object.assign(view, { x: scene.translate.translateX, y: scene.translate.translateY, scale: scene.currentScale });
  for (const item of scene.elements) addItem(item);
  renderView();
  refreshDirty();
  if (scene.skipped) toast(scene.skipped + ' unsupported reference(s) could not be loaded.');
}

async function recoverBoard(id) {
  if (busy || !await canReplace('Restore a recovery copy')) return false;
  busy = true;
  try {
    const result = await api.openRecovery(id);
    if (!result) return false;
    loadBoard(result);
    boardRecovery.restored(id);
    revision = ++revisionCounter;
    refreshDirty();
    toast('Recovery copy opened. Save it as a new board.');
    return true;
  } finally {
    busy = false;
  }
}

async function save(saveAs = false) {
  const snapshotRevision = revision;
  const message = 'Saving board…';
  toast(message, 0);
  let result;
  try {
    result = await api.saveBoard(boardPath, sceneSnapshot(), saveAs);
  } finally {
    if (element('toast').textContent === message) element('toast').hidden = true;
  }
  if (!result) return;
  boardPath = result;
  savedRevision = snapshotRevision;
  if (revision === savedRevision) boardRecovery.saved();
  refreshDirty();
  toast('Board saved');
}

function deleteSelection() {
  if (selectedSection) {
    organization.removeSection(selectedSection);
    return;
  }
  if (!selected.size) return;
  const before = historyState();
  let index = 0;
  for (const item of items) {
    if (selected.has(item)) {
      removeReference(item);
    } else {
      items[index] = item;
      item.node.style.zIndex = index++;
    }
  }
  items.length = index;
  setSelection([]);
  changed(before);
}

async function pasteReferences() {
  const input = await api.paste();
  if (!input) return;
  if (input.pinterestLink) {
    if (!await importPinterestSection(input.pinterestLink)) {
      const media = await api.resolveLink(input.pinterestLink);
      if (media) addGroup([media]);
    }
  } else if (input.items) {
    if (!input.items.length) return;
    const bounds = boundsOf(input.items);
    const visible = worldPoint({ x: 0, y: 0 });
    const far = worldPoint({ x: board.clientWidth, y: board.clientHeight });
    if (bounds.right < visible.x || bounds.left > far.x || bounds.bottom < visible.y || bounds.top > far.y) {
      const center = worldPoint(boardCenter());
      const dx = center.x - (bounds.left + bounds.right) / 2;
      const dy = center.y - (bounds.top + bounds.bottom) / 2;
      for (const item of input.items) {
        item.x += dx;
        item.y += dy;
      }
    }
    clipboardOffset += 24;
    cloneGroup(input.items, clipboardOffset);
  } else {
    clipboardOffset = 0;
    addGroup([input]);
  }
}

function includeGroups(references) {
  const referenceSet = new Set(references);
  const ids = new Set([...referenceSet].map(item => item.groupId).filter(Boolean));
  if (!ids.size) return referenceSet;
  return new Set(items.filter(item => !item.node.hidden && (referenceSet.has(item) || ids.has(item.groupId))));
}

function canGroup(references) {
  if (references.size < 2) return false;
  const id = references.values().next().value.groupId;
  return !id || [...references].some(item => item.groupId !== id);
}

function groupSelection() {
  const members = includeGroups(selected);
  if (!canGroup(members)) return;
  const before = historyState();
  const id = crypto.randomUUID();
  members.forEach(item => { item.groupId = id; });
  setSelection(members);
  changed(before);
}

function ungroupSelection() {
  const ids = new Set([...selected].map(item => item.groupId).filter(Boolean));
  if (!ids.size) return;
  const before = historyState();
  const members = includeGroups(selected);
  items.forEach(item => { if (ids.has(item.groupId)) item.groupId = undefined; });
  setSelection(members);
  changed(before);
}

function toggleSelected(group, base) {
  const next = new Set(base);
  const remove = [...group].every(item => next.has(item));
  for (const item of group) {
    if (remove) next.delete(item);
    else next.add(item);
  }
  return next;
}

function showMarquee(start, position) {
  const left = Math.min(start.x, position.x);
  const top = Math.min(start.y, position.y);
  const right = Math.max(start.x, position.x);
  const bottom = Math.max(start.y, position.y);
  Object.assign(marquee.style, { left: left + 'px', top: top + 'px', width: (right - left) + 'px', height: (bottom - top) + 'px' });
  marquee.hidden = false;
  return { left, top, right, bottom };
}

function updateMarquee(start, position, base) {
  const { left, top, right, bottom } = showMarquee(start, position);
  const min = worldPoint({ x: left, y: top });
  const max = worldPoint({ x: right, y: bottom });
  const next = new Set(base);
  for (const item of items) {
    if (!item.node.hidden && item.x <= max.x && item.x + item.width >= min.x && item.y <= max.y && item.y + item.height >= min.y) {
      next.add(item);
    }
  }
  const expanded = includeGroups(next);
  if (expanded.size === selected.size && [...expanded].every(item => selected.has(item))) return;
  setSelection(expanded);
}

function startDrawing(point) {
  const ratio = window.devicePixelRatio;
  const marker = tool === 'marker';
  const opacity = marker ? 0.38 : 1;
  const style = tool === 'shape' ? { ...shapeStyle, shape } : {
    stroke: inkColors[tool], width: inkWidths[tool], shape: null,
  };
  if (style.shape === 'line') Object.assign(style, { fill: null, outline: true });
  inkPreview.width = Math.max(1, Math.round(board.clientWidth * ratio));
  inkPreview.height = Math.max(1, Math.round(board.clientHeight * ratio));
  inkPreview.style.opacity = opacity;
  inkPreview.hidden = false;
  const context = inkPreview.getContext('2d');
  context.scale(ratio, ratio);
  const points = [[point.x, point.y]];
  if (tool !== 'shape') drawPath(context, points, { ...style, width: style.width * view.scale });
  return { context, points, opacity, style };
}

function shapePoints(kind, start, end) {
  if (kind === 'ellipse') {
    const rx = (end.x - start.x) / 2;
    const ry = (end.y - start.y) / 2;
    return Array.from({ length: 97 }, (_, step) => {
      const angle = step * Math.PI / 48;
      return [start.x + rx + rx * Math.cos(angle), start.y + ry + ry * Math.sin(angle)];
    });
  }
  if (kind === 'arrow') {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.min(19, Math.hypot(dx, dy) * 0.4);
    const angle = Math.atan2(dy, dx);
    const wing = offset => [end.x - length * Math.cos(angle + offset), end.y - length * Math.sin(angle + offset)];
    return [[start.x, start.y], [end.x, end.y], wing(-0.55), [end.x, end.y], wing(0.55)];
  }
  if (kind === 'line') return [[start.x, start.y], [end.x, end.y]];
  if (kind === 'diamond' || kind === 'triangle') {
    const left = Math.min(start.x, end.x), right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y);
    const midX = (left + right) / 2, midY = (top + bottom) / 2;
    return kind === 'diamond' ? [[midX, top], [right, midY], [midX, bottom], [left, midY], [midX, top]] :
      [[midX, top], [right, bottom], [left, bottom], [midX, top]];
  }
  return [[start.x, start.y], [end.x, start.y], [end.x, end.y], [start.x, end.y], [start.x, start.y]];
}

function drawingGeometry(points, { width, fill, outline, shape }) {
  const visiblePoints = shape === 'arrow' && fill && points.length === 5 ? arrowSilhouette(points) : points;
  const bounds = boundsOf(visiblePoints.map(([x, y]) => ({ x, y, width: 0, height: 0 })));
  const padding = Math.ceil(width / 2) + 2;
  const x = bounds.left - padding;
  const y = bounds.top - padding;
  const boxWidth = bounds.right - bounds.left + padding * 2;
  const boxHeight = bounds.bottom - bounds.top + padding * 2;
  return { x, y, width: boxWidth, height: boxHeight, lineWidth: width / boxWidth, shape, fill, outline,
    points: points.map(([px, py]) => [(px - x) / boxWidth, (py - y) / boxHeight]),
  };
}

function finishDrawing(points, { style, opacity }) {
  const before = historyState();
  const projected = points.map(([x, y]) => {
    const point = worldPoint({ x, y });
    return [point.x, point.y];
  });
  const item = addItem({
    type: 'drawing', name: 'Drawing', stroke: style.stroke, opacity, ...drawingGeometry(projected, style),
  });
  organization.assignPosition(item);
  if (style.shape) {
    setTool('select');
    setSelection([item]);
  }
  changed(before);
}

function eraseBetween(start, end) {
  const a = worldPoint(start);
  const b = worldPoint(end);
  const radius = 8 / view.scale;
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / radius));
  const ctx = eraseContext ??= document.createElement('canvas').getContext('2d');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.node.hidden || !item.drawingPath || Math.max(a.x, b.x) < item.x - radius || Math.min(a.x, b.x) > item.x + item.width + radius ||
        Math.max(a.y, b.y) < item.y - radius || Math.min(a.y, b.y) > item.y + item.height + radius) continue;
    ctx.lineWidth = item.lineWidth * item.width + radius * 2;
    for (let step = 0; step <= steps; step++) {
      const x = a.x + (b.x - a.x) * step / steps - item.x;
      const y = a.y + (b.y - a.y) * step / steps - item.y;
      if ((item.fill && ctx.isPointInPath(item.drawingPath, x, y)) ||
          (item.outline !== false && ctx.isPointInStroke(item.drawingPath, x, y))) {
        removeReference(item);
        items.splice(index, 1);
        gesture.erased = true;
        break;
      }
    }
  }
  gesture.lastPoint = end;
}

board.addEventListener('pointerdown', event => {
  const sectionHandle = tool === 'select' ? event.target.closest('.section-handle, .section-edge') : null;
  const sectionId = sectionHandle?.dataset.section;
  const sectionEdge = sectionHandle?.dataset.sectionEdge;
  const control = event.target.closest('button, input, #loop-panel, .tool-shelf, .selection-style, .board-actions, [contenteditable], .audio-controls, .model-canvas.orbiting, .video-card-controls, .video-note-popover');
  if (control && !sectionId || ![0, 1].includes(event.button) || gesture) return;
  if (editingNote) finishNote();
  board.focus({ preventScroll: true });
  const point = screenPoint(event);
  const item = event.target.closest('.reference')?.reference;
  const individual = item?.groupId && !event.shiftKey && (event.ctrlKey || event.metaKey);
  const additive = !individual && (event.shiftKey || event.ctrlKey || event.metaKey);
  const { corner, edge, selectionCorner } = event.target.dataset;
  const base = new Set(selected);
  let kind;
  if (event.button === 0 && space && (event.ctrlKey || event.metaKey)) {
    kind = 'zoom-drag';
    board.classList.add('zooming');
  } else if (event.button === 1 || space || tool === 'hand') {
    kind = 'pan';
    board.classList.add('panning');
  } else if (tool === 'note') {
    setTool('select');
    editNote(item?.type === 'text' ? item : null, worldPoint(point));
    event.preventDefault();
    return;
  } else if (tool === 'pen' || tool === 'marker') {
    kind = 'ink';
  } else if (tool === 'shape') {
    kind = 'shape';
  } else if (tool === 'section') {
    kind = 'section-draw';
  } else if (tool === 'eraser') {
    kind = 'erase';
  } else if (sectionId) {
    organization.selectSection(sectionId);
    if (organization.sectionLocked(sectionId)) { event.preventDefault(); return; }
    kind = sectionEdge ? 'section-resize' : 'section-move';
  } else if (selectionCorner && selected.size > 1) {
    if ([...selected].some(isPositionLocked)) return;
    kind = 'resize-selection';
    if (selectedSection) setSelection(selected);
  } else if (item && (corner || edge) && selected.size === 1) {
    if (isPositionLocked(item)) return;
    kind = 'resize';
  } else if (item) {
    kind = 'move';
    const group = individual ? [item] : [...includeGroups([item])];
    if (individual || !group.every(member => selected.has(member))) setSelection(additive ? [...selected, ...group] : group);
    else if (selectedSection) setSelection(selected);
  } else {
    kind = 'marquee';
    if (!additive) setSelection([]);
  }
  const positions = ['move', 'resize', 'resize-selection', 'section-move'].includes(kind) && !(kind === 'move' && isPositionLocked(item))
    ? [...selected].filter(entry => !isPositionLocked(entry)).map(item => ({ item, x: item.x, y: item.y, width: item.width, height: item.height,
      textSize: item.textSize, autoSize: item.autoSize, sectionScale: item.sectionScale }))
    : [];
  gesture = {
    kind, corner: selectionCorner || corner, edge, pointer: event.pointerId, start: point, item, additive, individual, base, positions,
    sectionId, sectionEdge, sectionBox: sectionId && organization.sectionBox(sectionId),
    viewX: view.x, viewY: view.y, viewScale: view.scale, moved: false,
    before: ['move', 'resize', 'resize-selection', 'erase', 'section-move', 'section-resize'].includes(kind) ? historyState() : null,
  };
  if (kind === 'move' || kind === 'section-move') {
    if (gesture.sectionBox || positions.length) {
      gesture.snapBounds = boundsOf(gesture.sectionBox ? [gesture.sectionBox] : positions);
      gesture.candidates = snapCandidates();
    } else gesture.before = null;
  }
  if (kind === 'resize-selection') {
    const { left, top, right, bottom } = boundsOf(positions);
    gesture.resizeBounds = { left, top, right, bottom };
    const minScale = positions.reduce((minimum, start) => Math.max(minimum, 1 / Math.min(start.width, start.height),
      start.item.type === 'text' ? noteMinimumScale(start, view.scale) : 0), 12 / (Math.max(right - left, bottom - top) * view.scale));
    gesture.minScale = Math.min(1, minScale);
    gesture.mediaSizes = new Map();
  }
  if (kind === 'section-resize') {
    const { movable, fixed } = sectionCardGeometry(sectionId);
    gesture.positions = movable;
    gesture.fixed = fixed;
    gesture.mediaSizes = new Map();
  }
  if (kind === 'ink' || kind === 'shape') Object.assign(gesture, startDrawing(point));
  if (kind === 'erase') eraseBetween(point, point);
  board.setPointerCapture(event.pointerId);
  event.preventDefault();
});

board.addEventListener('pointermove', event => {
  if (!gesture || gesture.pointer !== event.pointerId) return;
  const point = screenPoint(event);
  const dx = point.x - gesture.start.x;
  const dy = point.y - gesture.start.y;
  gesture.moved ||= Math.hypot(dx, dy) >= 3;
  if (gesture.kind === 'ink') {
    const lastPoint = gesture.points.at(-1);
    if (Math.hypot(point.x - lastPoint[0], point.y - lastPoint[1]) >= 1) {
      const nextPoint = [point.x, point.y];
      gesture.points.push(nextPoint);
      const style = gesture.style;
      drawPath(gesture.context, [lastPoint, nextPoint], { ...style, width: style.width * view.scale });
    }
  } else if (gesture.kind === 'erase') {
    eraseBetween(gesture.lastPoint, point);
  } else if (!gesture.moved) {
    return;
  } else if (gesture.kind === 'shape') {
    gesture.context.clearRect(0, 0, board.clientWidth, board.clientHeight);
    const style = gesture.style;
    drawPath(gesture.context, shapePoints(style.shape, gesture.start, point), { ...style, width: style.width * view.scale });
  } else if (gesture.kind === 'zoom-drag') {
    Object.assign(view, { x: gesture.viewX, y: gesture.viewY, scale: gesture.viewScale });
    zoom(gesture.viewScale * Math.exp(dx * .008), gesture.start);
  } else if (gesture.kind === 'pan') {
    view.x = gesture.viewX + dx;
    view.y = gesture.viewY + dy;
    renderView();
  } else if (gesture.kind === 'marquee') {
    updateMarquee(gesture.start, point, gesture.additive ? gesture.base : []);
  } else if (gesture.kind === 'section-draw') {
    showMarquee(gesture.start, point);
  } else if (gesture.kind === 'move' || gesture.kind === 'section-move') {
    if (gesture.snapBounds) moveSelection(dx / view.scale, dy / view.scale, event.altKey);
  } else if (gesture.kind === 'section-resize') {
    const current = gesture;
    current.sectionDelta = [dx / view.scale, dy / view.scale];
    if (!current.sectionFrame) current.sectionFrame = requestAnimationFrame(() => {
      current.sectionFrame = 0;
      resizeSection(...current.sectionDelta);
    });
  } else if (gesture.kind === 'resize-selection') {
    resizeSelectedCards(dx / view.scale, dy / view.scale);
  } else {
    resizeReference(dx / view.scale, dy / view.scale);
  }
});

function sectionCardGeometry(id) {
  const movable = [];
  const locked = [];
  for (const item of items) {
    if (item.sectionId !== id) continue;
    if (isPositionLocked(item)) locked.push(item);
    else movable.push({ item, x: item.x, y: item.y, width: item.width, height: item.height,
      textSize: item.textSize, autoSize: item.autoSize, sectionScale: item.sectionScale });
  }
  return { movable: masonryOrder(movable), fixed: locked.length ? boundsOf(locked) : null };
}

function restyleResizedCard(item) {
  if (item.type === 'drawing') paintDrawing(item);
  if (isVideo(item)) renderVideoNotes(item);
}

function applySectionLayout(positions, repaint = false, restore = false) {
  let updated = false;
  for (const { start, scale, x, y } of positions) {
    const { item } = start;
    const factor = restore ? 1 : scale / (start.sectionScale || 1);
    const width = start.width * factor;
    const height = start.height * factor;
    const resized = item.width !== width || item.height !== height;
    if (!resized && item.x === x && item.y === y) continue;
    Object.assign(item, { x, y, width, height, textSize: start.textSize === undefined ? undefined : start.textSize * factor,
      autoSize: restore ? start.autoSize : false, sectionScale: restore ? start.sectionScale : scale < 1 ? scale : undefined });
    renderItem(item);
    if (repaint && resized) restyleResizedCard(item);
    updated = true;
  }
  return updated;
}

function resizeSection(dx, dy) {
  const { sectionEdge: edge, sectionBox: box, positions, fixed } = gesture;
  const minimum = 32 / view.scale;
  const width = edge === 'w' || edge === 'e' ? Math.max(Math.min(box.width, minimum), box.width + (edge === 'w' ? -dx : dx)) : box.width;
  const height = edge === 'n' || edge === 's' ? Math.max(Math.min(box.height, minimum), box.height + (edge === 'n' ? -dy : dy)) : box.height;
  let left = edge === 'w' ? box.x + box.width - width : box.x;
  let top = edge === 'n' ? box.y + box.height - height : box.y;
  let right = left + width;
  let bottom = top + height;
  if (fixed) {
    const room = positions.length ? Math.min(3 * sectionCardPadding, 48 / view.scale) : 0;
    left = Math.min(left, fixed.left - (edge === 'w' ? room : 0));
    top = Math.min(top, fixed.top - (edge === 'n' ? room : 0));
    right = Math.max(right, fixed.right + (edge === 'e' ? room : 0));
    bottom = Math.max(bottom, fixed.bottom + (edge === 's' ? room : 0));
  }
  const next = { x: left, y: top, width: right - left, height: bottom - top };
  const previous = organization.sectionBox(gesture.sectionId);
  if (Object.keys(next).every(key => Math.abs(next[key] - previous[key]) < 1e-8)) return;
  gesture.sectionResized = Object.keys(next).some(key => Math.abs(next[key] - box[key]) >= 1e-8);
  organization.updateBox(gesture.sectionId, gesture.sectionResized ? next : box);
  if (gesture.sectionResized) applySectionLayout(sectionMasonry(positions, next, fixed));
  else applySectionLayout(positions.map(start => ({ start, scale: 1, x: start.x, y: start.y })), false, true);
}

function resizeReference(dx, dy) {
  const { corner, edge } = gesture;
  const { item, x, y, width, height, textSize, autoSize, sectionScale } = gesture.positions[0];
  const left = edge === 'w' || corner?.endsWith('w');
  const top = edge === 'n' || corner?.startsWith('n');
  if (edge) {
    const size = noteTextSize({ width, textSize });
    const minWidth = Math.min(width, Math.max(noteMinimum.width / view.scale, size * 3));
    const minHeight = Math.min(height, Math.max(noteMinimum.height / view.scale, size * 2.85));
    item.width = edge === 'w' || edge === 'e' ? Math.max(minWidth, width + (left ? -dx : dx)) : width;
    item.height = edge === 'n' || edge === 's' ? Math.max(minHeight, height + (top ? -dy : dy)) : height;
    item.textSize = item.width === width ? textSize : size;
  } else {
    const directedX = left ? -dx : dx;
    const directedY = top ? -dy : dy;
    const minimum = item.type === 'text' ? noteMinimumScale({ width, height, textSize }, view.scale) : 12 / (width * view.scale);
    const factor = clamp(1 + (directedX * width + directedY * height) / (width ** 2 + height ** 2), Math.min(1, minimum), 100);
    item.width = width * factor;
    item.height = height * factor;
    if (textSize !== undefined) item.textSize = textSize * factor;
  }
  item.autoSize = item.width === width && item.height === height ? autoSize : false;
  item.sectionScale = item.width === width && item.height === height ? sectionScale : undefined;
  item.x = left ? x + width - item.width : x;
  item.y = top ? y + height - item.height : y;
  renderItem(item);
}

function resizeSelectedCards(dx, dy) {
  const { corner, positions, resizeBounds: { left, top, right, bottom }, minScale } = gesture;
  const west = corner.endsWith('w');
  const north = corner.startsWith('n');
  const width = right - left;
  const height = bottom - top;
  const anchorX = west ? right : left;
  const anchorY = north ? bottom : top;
  const factor = clamp(1 + ((west ? -dx : dx) * width + (north ? -dy : dy) * height) / (width ** 2 + height ** 2), minScale, 100);
  for (const start of positions) {
    const { item } = start;
    item.x = factor === 1 ? start.x : anchorX + (start.x - anchorX) * factor;
    item.y = factor === 1 ? start.y : anchorY + (start.y - anchorY) * factor;
    item.width = start.width * factor;
    item.height = start.height * factor;
    if (start.textSize !== undefined) item.textSize = start.textSize * factor;
    item.autoSize = factor === 1 ? start.autoSize : false;
    item.sectionScale = factor === 1 ? start.sectionScale : undefined;
    renderItem(item);
  }
}

function finishGesture(event) {
  if (!gesture || gesture.pointer !== event.pointerId) return;
  if (event.type === 'lostpointercapture' && (event.target !== board || board.hasPointerCapture(event.pointerId))) return;
  const completed = gesture;
  if (event.type === 'pointerup' && completed.moved) dragReleases.add(event);
  if (completed.kind === 'erase' && event.type === 'pointerup') eraseBetween(completed.lastPoint, screenPoint(event));
  if (completed.kind === 'section-resize' && completed.sectionFrame) {
    cancelAnimationFrame(completed.sectionFrame);
    resizeSection(...completed.sectionDelta);
  }
  gesture = null;
  board.classList.remove('panning', 'zooming');
  marquee.hidden = true;
  inkPreview.hidden = true;
  verticalGuide.hidden = horizontalGuide.hidden = true;
  if (completed.kind === 'ink' || completed.kind === 'shape') {
    if (event.type !== 'pointerup') return;
    const end = screenPoint(event);
    if (completed.kind === 'shape') {
      if (Math.hypot(end.x - completed.start.x, end.y - completed.start.y) >= 3) {
        finishDrawing(shapePoints(completed.style.shape, completed.start, end), completed);
      }
    } else {
      if (Math.hypot(end.x - completed.points.at(-1)[0], end.y - completed.points.at(-1)[1]) >= 1) completed.points.push([end.x, end.y]);
      finishDrawing(completed.points, completed);
    }
  } else if (completed.kind === 'section-draw') {
    if (event.type !== 'pointerup' || !completed.moved) return;
    const start = worldPoint(completed.start);
    const end = worldPoint(screenPoint(event));
    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);
    if (Math.min(width, height) * view.scale < 16) return;
    setTool('select');
    organization.createSection({ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height });
  } else if (completed.kind === 'erase') {
    if (completed.erased) {
      items.forEach((item, index) => { item.node.style.zIndex = index; });
      changed(completed.before);
    }
  } else if (completed.kind === 'marquee') {
    if (event.type === 'pointerup' && completed.moved) {
      for (const item of selected) {
        if (!isVideo(item) || item.videoFailed || item.marqueePlayback) continue;
        item.marqueePlayback = true;
        setPlayback(item, true, { batch: true });
      }
    } else if (selected.size === 1) {
      syncVideoPlayback(selected.values().next().value);
    }
  } else if (completed.kind === 'move' && !completed.moved) {
    const group = completed.individual ? [completed.item] : includeGroups([completed.item]);
    setSelection(completed.additive ? toggleSelected(group, completed.base) : group);
  } else if (completed.kind === 'resize-selection') {
    const resized = completed.positions.filter(({ item, width, height }) => item.width !== width || item.height !== height);
    for (const [item, { apply, width, height }] of completed.mediaSizes) apply(item, width, height);
    for (const { item } of resized) restyleResizedCard(item);
    if (resized.length) changed(completed.before);
  } else if (completed.kind === 'section-resize') {
    for (const [item, { apply, width, height }] of completed.mediaSizes) apply(item, width, height);
    if (!completed.sectionResized) return;
    for (const { item, width, height } of completed.positions) {
      if (item.width !== width || item.height !== height) restyleResizedCard(item);
    }
    changed(completed.before);
  } else if (completed.moved && completed.before) {
    if (completed.kind === 'move') completed.positions.forEach(({ item }) => {
      organization.assignPosition(item);
      item.node.toggleAttribute('data-locked', isPositionLocked(item));
    });
    if (completed.kind === 'section-move') {
      organization.refreshMembers(completed.sectionId);
      refreshPositionLocks();
    }
    if (completed.kind === 'resize') {
      const { item, width, height } = completed.positions[0];
      if (item.width === width && item.height === height) return;
    }
    if (completed.kind === 'resize') restyleResizedCard(completed.item);
    changed(completed.before);
  }
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) board.addEventListener(type, finishGesture);

board.addEventListener('wheel', event => {
  if (event.target.closest('#loop-panel, .tool-shelf, .selection-style, .board-actions, .model-canvas.orbiting, .model-actions, .video-card-controls, .video-note-popover')) return;
  event.preventDefault();
  if (gesture) return;
  const delta = event.deltaY * (event.deltaMode ? 14 : 1);
  zoom(view.scale * Math.exp(-delta * (event.ctrlKey ? 0.011 : 0.0018)), screenPoint(event));
}, { passive: false });

let lastClickItem;
let lastClickAt = 0;
let lastSection;
let lastSectionAt = 0;
board.addEventListener('pointerup', event => {
  if (dragReleases.has(event)) {
    lastClickItem = lastSection = null;
    return;
  }
  if (event.button !== 0 || tool !== 'select' || event.shiftKey || event.ctrlKey || event.metaKey) return;
  const target = document.elementFromPoint(event.clientX, event.clientY);
  const section = target?.closest('.section-handle')?.dataset.section;
  if (section) {
    const now = performance.now();
    if (lastSection === section && now - lastSectionAt < 360) organization.editName(section);
    lastSection = section;
    lastSectionAt = now;
    return;
  }
  if (target?.closest('button, [contenteditable], .video-card-controls, .video-note-popover, .model-canvas.orbiting')) return;
  const item = target?.closest('.reference')?.reference;
  if (!item || !selected.has(item)) return;
  if (lastClickItem === item && performance.now() - lastClickAt < 340) {
    if (selected.size !== 1) setSelection([item]);
    if (item.videoFailed) showVideoPreview(item);
    else if (isVideo(item)) openLoop(item);
    if ((item.type === 'text' || labelShape(item)) && !editingNote) editNote(item);
    lastClickAt = 0;
  } else {
    lastClickItem = item;
    lastClickAt = performance.now();
  }
});

board.addEventListener('contextmenu', event => {
  if (suppressContextMenu || windowGesture?.moved) {
    suppressContextMenu = false;
    event.preventDefault();
    return;
  }
  if (event.target.closest('#loop-panel, [contenteditable], .model-canvas.orbiting, .model-actions, .video-card-controls, .video-note-popover')) return;
  const item = event.target.closest('.reference')?.reference;
  const section = event.target.closest('.section-handle, .section-edge')?.dataset.section;
  if (section) organization.selectSection(section);
  else if (item && (selectedSection || !selected.has(item))) setSelection(includeGroups([item]));
  const single = selected.size === 1 ? [...selected][0] : null;
  contextReference = item || single;
  event.preventDefault();
  api.menu('item', {
    x: event.clientX, y: event.clientY, selected: selected.size > 0, sectionSelected: Boolean(selectedSection),
    replace: Boolean(single),
    video: isVideo(single), snapshot: canCaptureFrame(single), note: single?.type === 'text',
    image: single?.type === 'image', compress: canCompress(single), exportSelection: Boolean(api.exportImage && selected.size),
    canArrange: (!selectedSection || Boolean(organization.sectionBox(selectedSection))) && [...selected].filter(item => !isPositionLocked(item)).length > 1,
    canLock: canTogglePositionLock(), unlockSelection: unlocksPosition(),
    offlineAvailable: canSaveOfflinePreview(contextReference), offlineSaved: Boolean(contextReference?.offlinePreview),
    openOriginal: Boolean(api.openWebsite && originalReferenceLink(contextReference)),
  });
});
const isVideo = item => ['video', 'youtube', 'tiktok', 'webvideo'].includes(item?.type);
const rangeOf = item => item.loopPairs[item.activeLoopPair];
function sendPlayer(item, type, value) {
  playerOrigin.then(origin => {
    if (items.includes(item)) item.media.contentWindow?.postMessage({ source: 'frame-board', type, value }, origin);
  });
}

playerOrigin.then(origin => {
  window.addEventListener('message', event => {
    if (event.origin !== origin) return;
    const item = items.find(candidate => candidate.type === 'youtube' && candidate.media.contentWindow === event.source);
    if (!item || event.data?.source !== 'frame-youtube') return;
    const { type, code, time, duration } = event.data;
    if (type === 'ready') {
      applyRange(item);
      applySound(item);
      sendPlayer(item, 'play', item.playing);
    } else if (type === 'error') {
      const message = {
        2: 'Check the YouTube URL.', 5: 'YouTube could not play this video.',
        100: 'The video is private or unavailable.', 101: 'The owner has disabled embedding.',
        150: 'The owner has disabled embedding.', 153: 'YouTube rejected the embed configuration.',
        network: 'YouTube could not be reached.',
      };
      showMediaError(item, message[code] || item.name + ' playback failed.');
    } else if (type === 'blocked' || type === 'ended') {
      setPlayback(item, false);
    } else if (type === 'time') {
      const durationChanged = item.duration !== duration;
      item.duration = duration;
      item.time = time;
      if (durationChanged) videoNoteDurationChanged(item);
      refreshVideoCard(item);
      if (loopItem === item) {
        if (durationChanged) refreshLoop();
        else refreshPlayhead();
      }
    }
  });
}).catch(() => {});

const startField = element('loop-start');
const endField = element('loop-end');
const scrub = element('loop-scrub');
const minimumRange = 0.001;
noUiSlider.create(slider, {
  start: [0, 100], connect: true, step: 0.001, margin: minimumRange,
  range: { min: 0, max: 100 },
  format: { to: value => Number(value.toFixed(3)), from: Number },
  ariaFormat: { to: value => value.toFixed(1) + '%' },
  handleAttributes: [{ 'aria-label': 'Loop start' }, { 'aria-label': 'Loop end' }],
});
slider.noUiSlider.on('slide', (values, handle, numbers) => {
  if (!hasDuration(loopItem)) return;
  [startField.value, endField.value] = numbers.map(percent => timeLabel(loopItem.duration * percent / 100));
});
slider.noUiSlider.on('change', (values, handle, numbers) => updateRange(numbers, handle === 0));

function hasDuration(item) {
  return Number.isFinite(item?.duration) && item.duration > 0;
}

function timeLabel(seconds = 0, precision = 1) {
  const unitsPerSecond = 10 ** precision;
  const elapsed = Math.round(seconds * unitsPerSecond);
  const minutes = Math.floor(elapsed / (60 * unitsPerSecond));
  const second = String(Math.floor(elapsed / unitsPerSecond) % 60).padStart(2, '0');
  const fraction = String(elapsed % unitsPerSecond).padStart(precision, '0');
  return minutes + ':' + second + '.' + fraction;
}

function canCaptureFrame(item) {
  return Boolean(api.importImage && (item?.type === 'video' || usesVideoCanvas(item) && api.captureVideoCanvas));
}

function imageFilename(name, suffix, extension) {
  const stem = Array.from((name || 'Image').replace(/\.[a-z0-9]{1,6}$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')).slice(0, 80).join('').trim().replace(/[. ]+$/, '');
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem);
  return (stem ? (reserved ? '_' : '') + stem : 'Image') + suffix + '.' + extension;
}

function encodeImage(source, width, height, format) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (format === 'jpg') {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(source, 0, 0);
  return encodeCanvas(canvas, format);
}

function encodeCanvas(canvas, format) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob && blob.size <= 128 * 1024 * 1024) resolve(blob);
      else reject(new Error('The image could not be encoded at this size.'));
    }, format === 'jpg' ? 'image/jpeg' : 'image/png', 0.98);
  });
}

function waitForVideoFrame(video, ready = () => !video.seeking && video.readyState >= 2 && video.videoWidth > 0) {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const events = ['loadedmetadata', 'loadeddata', 'seeked', 'error'];
    const finish = error => {
      clearTimeout(timer);
      events.forEach(type => video.removeEventListener(type, check));
      if (error) reject(new Error(error));
      else resolve();
    };
    const check = () => {
      if (video.error) finish('The video source could not be loaded for capture.');
      else if (ready()) finish();
    };
    const timer = setTimeout(() => finish('Wait for the video frame to load.'), 4500);
    events.forEach(type => video.addEventListener(type, check));
    check();
  });
}

async function captureNativeFrame(item) {
  syncNativeVideoSource(item, true);
  const video = item.media;
  await waitForVideoFrame(video);
  const time = video.currentTime;
  const encode = source => encodeImage(source, source.videoWidth, source.videoHeight, 'png');
  try {
    return { time, blob: await encode(video) };
  } catch (error) {
    if (item.localVideo || error.name !== 'SecurityError') throw error;
  }
  // A direct web stream may allow CORS even when its inline player was loaded without it.
  const source = document.createElement('video');
  source.crossOrigin = 'anonymous';
  source.preload = 'auto';
  source.muted = true;
  source.src = item.src;
  try {
    await waitForVideoFrame(source, () => source.readyState >= 1);
    source.currentTime = time;
    await waitForVideoFrame(source);
    return { time, blob: await encode(source) };
  } catch {
    if (api.captureRemoteVideoFrame && /^https:\/\//i.test(item.src)) {
      const image = await api.captureRemoteVideoFrame(item.src, time);
      return { time, blob: new Blob([image], { type: 'image/png' }) };
    }
    throw new Error('This video host restricts frame capture. Add the original video file to capture a frame.');
  } finally {
    source.removeAttribute('src');
    source.load();
  }
}

async function selectionVideoFrame(item) {
  if (item.media instanceof HTMLVideoElement && !item.videoFailed) {
    const { blob } = await captureNativeFrame(item);
    return createImageBitmap(blob);
  }
  if (!item.canvasPlayerId || !api.captureVideoCanvas) return null;
  const bytes = await api.captureVideoCanvas(item.canvasPlayerId);
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
}

async function captureVideoFrame(item) {
  if (!canCaptureFrame(item) || capturingFrame || item.videoFailed || busy) return;
  capturingFrame = true;
  item.videoCardSnapshot.disabled = true;
  if (loopItem === item) element('loop-snapshot').disabled = true;
  try {
    const timeAtClick = videoCardTime(item);
    flushVideoCardSeek(item);
    const { time, blob } = usesVideoCanvas(item) ? {
      time: timeAtClick,
      blob: new Blob([await api.captureVideoCanvas(item.canvasPlayerId ?? 0)], { type: 'image/png' }),
    } : await captureNativeFrame(item);
    if (!item.node.isConnected) return;
    const header = new DataView(await blob.slice(16, 24).arrayBuffer());
    const width = header.getUint32(0);
    const height = header.getUint32(4);
    const name = imageFilename(item.name, ' - ' + timeLabel(time, 3).replace(':', '-'), 'png');
    const media = await api.importImage(blob, name);
    if (!item.node.isConnected) return;
    if (!media) throw new Error('The captured frame could not be added to the board.');
    const before = historyState();
    const scale = Math.min(item.width / width, item.height / height, 1);
    const gap = 14 / view.scale;
    let x = item.x + item.width + gap;
    for (const other of items.filter(other => other.y < item.y + height * scale &&
      other.y + other.height > item.y).sort((a, b) => a.x - b.x)) {
      if (x < other.x + other.width && x + width * scale > other.x) x = other.x + other.width + gap;
    }
    const snapshot = addItem({ ...media, x, y: item.y, width: width * scale, height: height * scale });
    organization.assignPosition(snapshot);
    changed(before);
    toast(`Frame captured · ${width} × ${height}`);
  } catch (error) {
    toast(String(error.message || error));
  } finally {
    capturingFrame = false;
    item.videoCardSnapshot.disabled = item.videoFailed;
    if (loopItem) element('loop-snapshot').disabled = loopItem.videoFailed;
  }
}

async function exportImage(item, format) {
  if (item?.type !== 'image' || !api.exportImage || exportingImage) return;
  exportingImage = true;
  try {
    const src = new URL(item.src || item.offlinePreview, document.baseURI);
    const matching = format === 'png' ? /\.png$/i : /\.jpe?g$/i;
    let blob;
    if (matching.test(src.pathname)) {
      const response = await fetch(src, { signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (response?.ok) {
        const original = await response.blob();
        const signature = new Uint8Array(await original.slice(0, 8).arrayBuffer());
        const expected = format === 'png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
        if (expected.every((value, index) => value === signature[index])) blob = original;
      }
    }
    if (!blob) {
      let image = item.media;
      if (/^https?:$/.test(src.protocol) && src.hostname !== 'asset.localhost') {
        image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = src.href;
      }
      try {
        await image.decode();
        blob = await encodeImage(image, image.naturalWidth, image.naturalHeight, format);
      } catch (error) {
        if (image === item.media) throw error;
        if (!item.offlinePreview || item.media.getAttribute('src') !== item.offlinePreview) {
          throw new Error('This image host restricts export. Add the original image file to export it.');
        }
        await item.media.decode();
        blob = await encodeImage(item.media, item.media.naturalWidth, item.media.naturalHeight, format);
      }
    }
    if (blob.size > 128 * 1024 * 1024) throw new Error('The image is too large to export.');
    const path = await api.exportImage(blob, imageFilename(item.name, '', format));
    if (path) toast(`Image exported as ${format.toUpperCase()}`);
  } finally {
    exportingImage = false;
  }
}

function parseTime(input) {
  const parts = input.trim().replace(',', '.').split(':');
  if (!parts.length || parts.length > 3 || parts.some(part => !/^\d+(?:\.\d+)?$/.test(part))) return NaN;
  return parts.reduce((result, part) => result * 60 + Number(part), 0);
}

function setRangeValue(range, percent) {
  range.value = percent;
  range.style.setProperty('--value', percent);
}

function refreshPlayhead() {
  if (!hasDuration(loopItem)) return;
  const time = videoCardTime(loopItem);
  if (!scrub.matches(':active')) setRangeValue(scrub, clamp(time / loopItem.duration * 100, 0, 100));
  else scrub.style.setProperty('--value', scrub.value);
  element('loop-label').textContent = timeLabel(time);
  scrub.setAttribute('aria-valuetext', timeLabel(time));
}

function refreshPlay() {
  const button = element('loop-play');
  button.querySelector('span').textContent = loopItem?.playing ? 'Pause' : 'Play';
  setIcon(button.querySelector('i'), loopItem?.playing ? 'pause' : 'play');
}

function refreshLoop() {
  const item = loopItem;
  if (!item) return;
  const available = hasDuration(item);
  const camera = element('loop-snapshot');
  camera.hidden = !canCaptureFrame(item);
  camera.disabled = capturingFrame || item.videoFailed;
  element('loop-source').textContent = item.name;
  element('loop-duration').textContent = available ? 'Duration ' + timeLabel(item.duration) : 'Waiting for video';
  element('loop-label').textContent = '—';
  element('loop-toggle').setAttribute('aria-pressed', String(item.loopEnabled));
  if (available) slider.noUiSlider.enable();
  else slider.noUiSlider.disable();
  for (const control of [scrub, startField, endField, element('loop-add-note'), ...loopPanel.querySelectorAll('[data-action^="loop-set-"], [data-action="loop-replay"]')]) {
    control.disabled = !available;
  }
  const [start, end] = rangeOf(item).map(percent => available ? timeLabel(item.duration * percent / 100) : '');
  if (document.activeElement !== startField) startField.value = start;
  if (document.activeElement !== endField) endField.value = end;
  refreshPlayhead();
  refreshPlay();
}

function enforceVideoRange(item, currentTime) {
  const [start, end] = rangeOf(item);
  const media = item.media;
  if (!item.loopEnabled || !item.playing || !hasDuration(item) || media.seeking || (start === 0 && end === 100)) return;
  const left = item.duration * start / 100;
  const right = item.duration * end / 100;
  if (currentTime < left - 0.12 || currentTime >= right) media.currentTime = left;
}

function seekVideo(item, percent) {
  if (!hasDuration(item)) return;
  item.time = item.duration * percent / 100;
  if (!item.playing) item.pausedVideoTime = item.time;
  if (usesVideoCanvas(item)) controlVideoCanvas(item, 'seek', percent);
  else if (item.type === 'youtube') sendPlayer(item, 'seek', percent);
  else if (!item.media.hasAttribute('src') || item.resumeVideoAt !== undefined) item.resumeVideoAt = item.time;
  else item.media.currentTime = item.time;
  refreshVideoCard(item);
  if (loopItem === item) refreshPlayhead();
}

function videoCardTime(item) {
  if (Number.isFinite(item.videoCardSeek)) return item.duration * item.videoCardSeek / 100;
  return item.pausedVideoTime ?? item.time;
}

function refreshVisibleVideoTimeline(item) {
  if (item.videoHovered || item.videoControls?.contains(document.activeElement)) refreshVideoCard(item);
}

function refreshVideoCard(item) {
  if (!item.videoControls) return;
  const available = hasDuration(item);
  const time = videoCardTime(item);
  const position = available ? clamp(time / item.duration * 100, 0, 100) : 0;
  const name = item.playing ? 'Pause' : 'Play';
  if (item.videoCardPlay.title !== name) {
    item.videoCardPlay.title = name;
    item.videoCardPlay.setAttribute('aria-label', name + ' video');
    setIcon(item.videoCardPlay.firstElementChild, name.toLowerCase());
  }
  setRangeValue(item.videoCardScrub, position);
  const label = available ? timeLabel(time) + ' / ' + timeLabel(item.duration) : '';
  if (item.videoCardTime.textContent !== label) {
    item.videoCardTime.textContent = label;
    item.videoCardScrub.setAttribute('aria-valuetext', label);
  }
  item.videoCardTime.hidden = !available;
  item.videoCardScrub.disabled = !available || item.videoFailed;
  item.videoCardNote.disabled = !available || item.videoFailed;
  item.videoCardPlay.disabled = item.videoFailed;
}

function selectVideoForControl(item) {
  if (tool !== 'select') setTool('select');
  if (!item.marqueePlayback && (selected.size !== 1 || !selected.has(item))) {
    setSelection([item]);
  }
}

function flushVideoCardSeek(item) {
  clearTimeout(item.videoCardSeekTimer);
  item.videoCardSeekTimer = null;
  if (!Number.isFinite(item.videoCardSeek)) return;
  const percent = item.videoCardSeek;
  delete item.videoCardSeek;
  if (item.node.isConnected && !item.videoFailed) seekVideo(item, percent);
}

function mountVideoControls(item, overlay) {
  const controls = document.createElement('div');
  controls.addEventListener('focusin', () => refreshVideoCard(item));
  controls.className = 'video-card-controls';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Video playback');
  const button = (label, iconName, action) => {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost video-card-button';
    control.title = label;
    control.setAttribute('aria-label', label);
    const icon = document.createElement('i');
    setIcon(icon, iconName);
    control.append(icon);
    control.addEventListener('click', action);
    return control;
  };
  item.videoCardPlay = button('Play video', 'play', () => {
    const playing = !item.playing;
    selectVideoForControl(item);
    setPlayback(item, playing);
  });
  item.videoCardNote = button('Add note at playhead', 'video-note', () => {
    selectVideoForControl(item);
    showVideoNoteEditor(item);
  });
  item.videoCardNote.classList.add('video-card-note');
  if (canCaptureFrame(item)) {
    item.videoCardSnapshot = button('Capture frame', 'snapshot', () => captureVideoFrame(item));
    item.videoCardSnapshot.classList.add('video-card-snapshot');
  }
  const timeline = document.createElement('div');
  timeline.className = 'video-card-timeline';
  const scrub = document.createElement('input');
  scrub.className = 'ui-range media-range video-card-scrub';
  scrub.type = 'range';
  scrub.min = '0';
  scrub.max = '100';
  scrub.step = '0.01';
  scrub.setAttribute('aria-label', 'Video timeline');
  const output = document.createElement('output');
  output.className = 'video-card-time';
  const beginScrub = () => {
    setPlayback(item, false);
    selectVideoForControl(item);
    item.videoNotePopover.hidden = true;
  };
  scrub.addEventListener('pointerdown', beginScrub);
  scrub.addEventListener('input', () => {
    const percent = Number(scrub.value);
    beginScrub();
    item.videoCardSeek = percent;
    refreshVideoCard(item);
    item.videoCardSeekTimer ||= setTimeout(() => flushVideoCardSeek(item), 48);
  });
  scrub.addEventListener('change', () => flushVideoCardSeek(item));
  item.videoCardScrub = scrub;
  item.videoCardTime = output;
  timeline.append(scrub, item.videoNoteTrack, output);
  controls.append(item.videoCardPlay, timeline, item.videoCardNote);
  if (item.videoCardSnapshot) controls.append(item.videoCardSnapshot);
  item.videoControls = controls;
  overlay.append(controls);
  item.node.append(item.videoNotePopover);
  refreshVideoCard(item);
}

function mountVideoNotes(item, entries, overlay) {
  item.videoNotes = Array.isArray(entries) ? entries.flatMap(note => {
    if (!Number.isFinite(note?.time) || note.time < 0 || typeof note.text !== 'string' || !note.text.trim()) return [];
    return [{ id: typeof note.id === 'string' ? note.id : crypto.randomUUID(), time: note.time, text: note.text.slice(0, 1000) }];
  }).sort((a, b) => a.time - b.time) : [];
  item.videoNoteTrack = document.createElement('div');
  item.videoNoteTrack.className = 'video-note-track';
  item.videoNoteTrack.setAttribute('role', 'group');
  item.videoNoteTrack.setAttribute('aria-label', 'Video notes');
  item.videoNotePopover = document.createElement('div');
  item.videoNotePopover.className = 'ui-popup video-note-popover';
  item.videoNotePopover.hidden = true;
  mountVideoControls(item, overlay);
  renderVideoNotes(item);
}

function renderVideoNotes(item) {
  const track = item.videoNoteTrack;
  track.replaceChildren();
  const duration = hasDuration(item) ? item.duration : Math.max(1, item.videoNotes.at(-1)?.time ?? 0);
  const groups = [];
  const minSpacing = 17 / Math.max(item.width - 90, 1);
  for (const note of item.videoNotes) {
    const position = clamp(note.time / duration, 0, 1);
    const previous = groups.at(-1);
    if (previous && position - previous.position < minSpacing) previous.notes.push(note);
    else groups.push({ position, notes: [note] });
  }
  for (const group of groups) {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'video-note-marker';
    marker.style.left = group.position * 100 + '%';
    marker.title = group.notes.length === 1 ? timeLabel(group.notes[0].time) + ' · ' + group.notes[0].text.slice(0, 150) :
      group.notes.length + ' notes near ' + timeLabel(group.notes[0].time);
    marker.setAttribute('aria-label', marker.title);
    if (group.notes.length > 1) marker.textContent = group.notes.length;
    else {
      const icon = document.createElement('i');
      setIcon(icon, 'timeline-note');
      icon.firstElementChild.classList.add('ui-icon--sm');
      marker.append(icon);
    }
    marker.addEventListener('click', () => openVideoNotes(item, group.notes));
    marker.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      openVideoNoteMenu(item, group.notes, marker, event);
    });
    track.append(marker);
  }
}

function openVideoNoteMenu(item, notes, marker, event) {
  const bounds = marker.getBoundingClientRect();
  const x = event.button === 2 ? event.clientX : bounds.left;
  const y = event.button === 2 ? event.clientY : bounds.bottom;
  const place = () => {
    const gap = 8;
    const { width, height } = videoNoteMenu.getBoundingClientRect();
    videoNoteMenu.style.left = clamp(x, gap, innerWidth - width - gap) + 'px';
    videoNoteMenu.style.top = clamp(y, gap, innerHeight - height - gap) + 'px';
  };
  const option = (label, choose, icon, danger = false) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-menu-item';
    button.classList.toggle('ui-menu-item--danger', danger);
    if (icon) {
      const symbol = document.createElement('i');
      setIcon(symbol, icon);
      button.append(symbol);
    }
    button.append(label);
    button.addEventListener('click', choose);
    return button;
  };
  const select = edit => {
    const act = note => {
      videoNoteMenu.hidePopover();
      if (!item.node.isConnected || !item.videoNotes.includes(note)) return;
      if (edit) showVideoNoteEditor(item, note);
      else updateVideoNotes(item, item.videoNotes.filter(entry => entry !== note));
    };
    if (notes.length === 1) {
      act(notes[0]);
    } else {
      videoNoteMenu.replaceChildren(...notes.map(note =>
        option(timeLabel(note.time, 3) + ' · ' + note.text.slice(0, 75), () => act(note))));
      place();
      videoNoteMenu.firstElementChild?.focus({ preventScroll: true });
    }
  };
  if (videoNoteMenu.matches(':popover-open')) videoNoteMenu.hidePopover();
  videoNoteMenu.replaceChildren(option('Edit note', () => select(true), 'pen'),
    option('Delete note', () => select(false), 'trash', true));
  videoNoteMenu.showPopover({ source: marker });
  place();
  videoNoteMenu.firstElementChild.focus({ preventScroll: true });
}

videoNoteMenu.addEventListener('toggle', () => {
  if (!videoNoteMenu.matches(':popover-open')) videoNoteMenu.replaceChildren();
});

function videoNoteDurationChanged(item) {
  renderVideoNotes(item);
  refreshVideoCard(item);
  if (Number.isFinite(item.pendingNoteTime) && hasDuration(item)) {
    seekVideo(item, Math.min(100, item.pendingNoteTime / item.duration * 100));
    delete item.pendingNoteTime;
  }
}

function openVideoNotes(item, notes) {
  setPlayback(item, false);
  setTool('select');
  setSelection([item]);
  const popover = item.videoNotePopover;
  popover.replaceChildren();
  const header = document.createElement('div');
  header.className = 'video-note-row';
  const title = document.createElement('strong');
  title.textContent = notes.length === 1 ? timeLabel(notes[0].time) : notes.length + ' notes';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost';
  close.setAttribute('aria-label', 'Close note');
  const icon = document.createElement('i');
  setIcon(icon, 'close');
  close.append(icon);
  close.addEventListener('click', () => { popover.hidden = true; });
  header.append(title, close);
  popover.append(header);
  if (notes.length === 1) {
    const note = notes[0];
    item.pendingNoteTime = note.time;
    if (hasDuration(item)) {
      seekVideo(item, Math.min(100, note.time / item.duration * 100));
      delete item.pendingNoteTime;
    }
    const content = document.createElement('p');
    content.textContent = note.text;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'ui-btn ui-btn--sm ui-btn--ghost';
    edit.textContent = 'Edit note';
    edit.addEventListener('click', () => showVideoNoteEditor(item, note));
    popover.append(content, edit);
  } else {
    for (const note of notes) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'ui-menu-item';
      option.textContent = timeLabel(note.time) + ' · ' + note.text.slice(0, 80);
      option.addEventListener('click', () => openVideoNotes(item, [note]));
      popover.append(option);
    }
  }
  popover.hidden = false;
  positionVideoNote(item);
}

function positionVideoNote(item) {
  const popover = item.videoNotePopover;
  if (!popover || popover.hidden) return;
  const tile = item.node.getBoundingClientRect();
  const viewport = board.getBoundingClientRect();
  const above = tile.top - viewport.top - 8;
  const below = viewport.bottom - tile.bottom - 8;
  popover.style.maxHeight = '';
  const height = popover.offsetHeight * view.scale;
  if (Math.max(above, below) < Math.min(height, 108 * view.scale)) {
    popover.dataset.side = 'inside';
  } else {
    const top = below < height && above > below;
    popover.dataset.side = top ? 'top' : 'bottom';
    if (height > (top ? above : below)) popover.style.maxHeight = (top ? above : below) / view.scale + 'px';
  }
}

function applyRange(item) {
  const range = { range: rangeOf(item), enabled: item.loopEnabled };
  if (usesVideoCanvas(item)) {
    controlVideoCanvas(item, 'loop', range);
  } else if (item.type === 'youtube') {
    sendPlayer(item, 'loop', range);
  } else {
    item.media.loop = item.loopEnabled;
    item.watchVideoRange?.();
  }
}

function updateRange(range, seekToStart = false) {
  if (!loopItem) return;
  const current = rangeOf(loopItem);
  const changedRange = Math.abs(current[0] - range[0]) > 0.0001 || Math.abs(current[1] - range[1]) > 0.0001;
  if (changedRange) {
    const before = historyState();
    // History and duplicates share previous ranges. Replace the array when editing.
    loopItem.loopPairs = loopItem.loopPairs.with(loopItem.activeLoopPair, range);
    applyRange(loopItem);
    if (seekToStart) seekVideo(loopItem, range[0]);
    changed(before);
  }
  slider.noUiSlider.set(rangeOf(loopItem));
  refreshLoop();
}

function setLoopPoint(index, seconds) {
  if (!hasDuration(loopItem)) return;
  const [start, end] = rangeOf(loopItem);
  const percent = clamp(seconds / loopItem.duration * 100, 0, 100);
  const range = index === 0 ? [percent, end] : [start, percent];
  if (!Number.isFinite(seconds) || range[1] - range[0] < minimumRange) {
    toast('Enter a time between 0 and the video duration, with start before end.');
    [startField.value, endField.value] = rangeOf(loopItem).map(value => timeLabel(loopItem.duration * value / 100));
    return;
  }
  updateRange(range, index === 0);
}

for (const [index, field] of [startField, endField].entries()) {
  field.addEventListener('change', () => setLoopPoint(index, parseTime(field.value)));
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      field.blur();
    }
  });
}

scrub.addEventListener('input', () => {
  if (!hasDuration(loopItem)) return;
  const target = Number(scrub.value);
  setPlayback(loopItem, false);
  seekVideo(loopItem, target);
});

function openLoop(item) {
  if (!isVideo(item)) return;
  loopItem = item;
  syncVideoPlayback(item);
  loopPanel.hidden = false;
  slider.noUiSlider.set(rangeOf(item));
  refreshLoop();
}

function closeLoop() {
  const item = loopItem;
  loopItem = null;
  loopPanel.hidden = true;
  if (item) syncVideoPlayback(item);
}

function setPlayback(item, playing, { batch = false } = {}) {
  if (!isVideo(item) || item.videoFailed) return;
  if (playing) {
    if (item.marqueePlayback && !batch) item.marqueeBatchReady = true;
    flushVideoCardSeek(item);
    if (Number.isFinite(item.pausedVideoTime)) item.time = item.pausedVideoTime;
    delete item.pausedVideoTime;
  }
  item.videoPaused = !playing;
  syncVideoPlayback(item);
}

function syncVideoPlayback(item) {
  if (!isVideo(item) || item.videoFailed || !item.node.isConnected) return;
  const visible = item.videoVisible && !item.node.hidden && !document.hidden;
  const singleSelected = gesture?.kind !== 'marquee' && selected.size === 1 && selected.has(item);
  const focused = visible && (singleSelected || item.videoHovered && item.videoHoverReady);
  const wantsMarquee = visible && item.marqueePlayback && !item.videoPaused;
  if (!wantsMarquee) {
    item.marqueeBatchReady = false;
  } else if (focused || item.playing) {
    item.marqueeBatchReady = true;
  }
  if (wantsMarquee && !item.marqueeBatchReady) {
    marqueeVideoQueue.add(item);
    scheduleMarqueeVideos();
  } else {
    marqueeVideoQueue.delete(item);
  }
  const active = focused || wantsMarquee && item.marqueeBatchReady;
  if (usesVideoCanvas(item)) {
    const wantsIdle = visible && !active &&
      (!wantsMarquee && !item.videoHovered || idleVideoSlots.has(item)) && needsIdleWebVideo(item);
    if (!wantsIdle) idleVideoQueue.delete(item);
    if (active) releaseIdleSlot(item);
    const showIdle = wantsIdle && idleVideoSlots.has(item);
    setWebVideoVisibility(item, active || showIdle, active, active && !item.videoPaused);
    updateWebVideoPreview(item);
    if (wantsIdle && !showIdle) {
      idleVideoQueue.add(item);
      scheduleIdlePreviews();
    }
  } else if (item.type === 'video') {
    syncNativeVideoSource(item, visible);
  }
  const playing = active && !item.videoPaused && item.resumeVideoAt === undefined;
  if (item.playing === playing) return;
  item.playing = playing;
  if (usesVideoCanvas(item)) updateVideoLoadingCue(item, playing);
  item.watchVideoRange?.();
  refreshVideoCard(item);
  if (playing && hasDuration(item)) {
    const [start, end] = item.loopEnabled ? rangeOf(item) : [0, 100];
    const percent = item.time / item.duration * 100;
    if (percent < start || percent >= end) seekVideo(item, start);
  }
  if (usesVideoCanvas(item)) {
    controlVideoCanvas(item, 'play', item.playing);
  } else if (item.type === 'youtube') {
    sendPlayer(item, 'play', item.playing);
  } else if (item.playing) {
    item.media.play().catch(error => {
      if (error.name !== 'AbortError' && item.playing) setPlayback(item, false);
    });
  } else {
    item.media.pause();
  }
  if (loopItem === item) refreshPlay();
}

let linkRequest = 0;
let linkReplacement;
function showLinkEditor(replace) {
  linkRequest++;
  linkReplacement = replace;
  element('editor-title').textContent = replace ? 'Replace with link' : 'Add a link';
  element('editor-submit').textContent = replace ? 'Replace card' : 'Add to board';
  element('editor-submit').disabled = false;
  element('link-value').value = '';
  element('link-kind').value = '';
  element('link-kind').closest('label').hidden = !api.openWebsite;
  element('editor-error').hidden = true;
  const notes = Boolean(replace?.videoNotes?.length);
  const loop = isVideo(replace) && (!replace.loopEnabled || replace.loopPairs.length > 1 ||
    replace.loopPairs.some(([start, end]) => start !== 0 || end !== 100));
  element('replace-video-options').hidden = !notes && !loop;
  for (const [input, available] of [[element('replace-keep-notes'), notes], [element('replace-keep-loop'), loop]]) {
    input.closest('label').hidden = !available;
    input.checked = false;
  }
  dialog.showModal();
  element('link-value').focus();
}

const updatesDialog = element('updates-dialog');
const updateToken = element('updates-token');
const updatesAction = element('updates-action');
const githubReleases = 'https://github.com/youngmin2k/Frame/releases';
let offeredUpdate;
let updateCheck = 0;
let installingUpdate = false;

async function openUpdates() {
  if (!api.checkUpdate || updatesDialog.open) return;
  updatesDialog.showModal();
  await checkForUpdates();
}

async function checkForUpdates() {
  const check = ++updateCheck;
  offeredUpdate = null;
  updatesAction.disabled = true;
  updatesAction.textContent = 'Check again';
  element('updates-progress').hidden = false;
  element('updates-status').textContent = 'Checking GitHub…';
  try {
    const result = await api.checkUpdate(updateToken.value.trim());
    if (!updatesDialog.open || check !== updateCheck) return;
    element('updates-version').textContent = 'Installed version ' + result.current;
    element('updates-version').hidden = false;
    element('updates-auth').hidden = result.status !== 'sign-in';
    offeredUpdate = result.update;
    if (offeredUpdate) {
      element('updates-status').textContent = 'Frame ' + offeredUpdate.version + ' is available · ' + fileSize(offeredUpdate.bytes);
      updatesAction.textContent = 'Update and restart';
    } else if (result.status === 'sign-in') {
      element('updates-status').textContent = 'The update file is unavailable. Open GitHub releases to download Frame directly.';
    } else {
      element('updates-status').textContent = 'Frame is up to date.';
    }
  } catch (error) {
    if (updatesDialog.open && check === updateCheck) element('updates-status').textContent = error.message || String(error);
  } finally {
    if (check === updateCheck) {
      updatesAction.disabled = false;
      element('updates-progress').hidden = true;
    }
  }
}

element('updates-releases').addEventListener('click', () => api.openWebsite(githubReleases).catch(error => toast(String(error))));
updatesDialog.addEventListener('cancel', event => { if (installingUpdate) event.preventDefault(); });
updatesDialog.addEventListener('close', () => { updateCheck++; updateToken.value = ''; });
element('updates-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (updatesAction.disabled) return;
  if (!offeredUpdate) { await checkForUpdates(); return; }
  installingUpdate = true;
  updatesAction.disabled = true;
  element('updates-close').disabled = true;
  element('updates-progress').hidden = false;
  try {
    if (revision !== savedRevision) {
      element('updates-status').textContent = 'Save your board to continue.';
      await save();
      if (revision !== savedRevision) return;
      await api.markDirty(false);
    }
    element('updates-status').textContent = 'Downloading and verifying Frame ' + offeredUpdate.version + '…';
    await api.installUpdate(offeredUpdate.version, updateToken.value.trim(), boardPath);
    element('updates-status').textContent = 'Restarting Frame…';
  } catch (error) {
    element('updates-status').textContent = error.message || String(error);
  } finally {
    installingUpdate = false;
    updatesAction.disabled = false;
    element('updates-close').disabled = false;
    element('updates-progress').hidden = true;
  }
});

async function palettePixels(item) {
  await item.media.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 192 / Math.max(item.media.naturalWidth, item.media.naturalHeight));
  canvas.width = Math.max(1, Math.round(item.media.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(item.media.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const sample = source => {
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  if (!/^https?:\/\//i.test(item.path)) return sample(item.media);
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = item.src;
  try {
    await image.decode();
    return sample(image);
  } catch {
    throw new Error('This image host restricts color sampling. Add the image file to extract its palette.');
  }
}

function paletteLab(color) {
  const [r, g, b] = color.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.41222147 * r + 0.53633254 * g + 0.05144599 * b);
  const m = Math.cbrt(0.21190350 * r + 0.68069955 * g + 0.10739696 * b);
  const s = Math.cbrt(0.08830246 * r + 0.28171884 * g + 0.62997870 * b);
  return [0.21045426 * l + 0.79361779 * m - 0.00407205 * s,
    1.97799850 * l - 2.42859221 * m + 0.45059371 * s,
    0.02590404 * l + 0.78277177 * m - 0.80867577 * s];
}

function paletteColors(pixels) {
  const bins = new Map();
  let visible = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] < 96) continue;
    const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2];
    const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
    if (!bins.has(key)) bins.set(key, [0, 0, 0, 0]);
    const group = bins.get(key);
    group[0] += r;
    group[1] += g;
    group[2] += b;
    group[3]++;
    visible++;
  }
  const candidates = Array.from(bins.values(), ([r, g, b, count]) => {
    const color = [r, g, b].map(channel => Math.round(channel / count));
    const lab = paletteLab(color);
    const chroma = Math.hypot(lab[1], lab[2]);
    const hue = (Math.atan2(lab[2], lab[1]) * 180 / Math.PI + 360) % 360;
    return { color, count, lab, chroma, hue };
  }).sort((a, b) => b.count - a.count);
  if (!candidates.length) return [];

  // Pool nearby shades so a small but coherent accent can compete with a flat background.
  const families = Array.from({ length: 24 }, () => ({ count: 0, sample: null, score: 0 }));
  const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  for (const entry of candidates) {
    if (entry.chroma < 0.087) continue;
    const center = Math.round(entry.hue / 15);
    const score = Math.cbrt(entry.count) * entry.chroma * (0.35 + entry.lab[0]) ** 2;
    for (const neighbor of [-1, 0, 1]) {
      const index = (center + neighbor + families.length) % families.length;
      if (hueDistance(index * 15, entry.hue) > 20) continue;
      const family = families[index];
      family.count += entry.count;
      if (score > family.score) Object.assign(family, { sample: entry, score });
    }
  }
  const colors = [candidates[0]];
  const distinct = entry => colors.every(existing => existing.lab.reduce((distance, channel, index) =>
    distance + (channel - entry.lab[index]) ** 2, 0) >= 0.085 ** 2);
  const minimumCoverage = Math.max(4, visible * 0.003);
  const accentHues = candidates[0].chroma >= 0.087 ? [candidates[0].hue] : [];
  for (const { count, sample } of families.sort((a, b) => b.count - a.count)) {
    if (count < minimumCoverage || accentHues.length >= 3) break;
    if (!distinct(sample) || accentHues.some(hue => hueDistance(hue, sample.hue) < 24)) continue;
    colors.push(sample);
    accentHues.push(sample.hue);
  }
  for (const entry of candidates) {
    if (colors.length === 6) break;
    if (distinct(entry)) colors.push(entry);
  }
  return colors.sort((a, b) => b.count - a.count).map(({ color }) =>
    '#' + color.map(channel => channel.toString(16).padStart(2, '0')).join(''));
}

function renderImagePalette(item) {
  item.paletteBar?.remove();
  item.paletteBar = null;
  if (!item.palette?.length) return;
  const bar = document.createElement('div');
  bar.className = 'ui-toolbar ui-popup image-palette';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Image palette');
  for (const color of item.palette) {
    const button = document.createElement('button');
    const hex = color.toUpperCase();
    button.type = 'button';
    button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost image-swatch';
    button.dataset.tip = button.title = 'Copy ' + hex;
    button.setAttribute('aria-label', button.title);
    button.style.setProperty('--swatch', color);
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(hex);
        toast('Copied ' + hex);
      } catch {
        toast('Color ' + hex);
      }
    });
    bar.append(button);
  }
  const options = document.createElement('button');
  options.type = 'button';
  options.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost';
  options.dataset.tip = options.title = 'Palette options';
  options.setAttribute('aria-label', options.title);
  const icon = document.createElement('i');
  setIcon(icon, 'palette');
  options.append(icon);
  options.addEventListener('click', () => showPaletteOptions(item));
  bar.append(options);
  item.paletteBar = bar;
  item.node.append(bar);
}

function showPaletteOptions(item) {
  const modal = element('palette-dialog');
  const swatches = element('palette-swatches');
  swatches.replaceChildren();
  element('palette-status').hidden = true;
  const refresh = element('palette-refresh');
  element('palette-remove').onclick = () => {
    if (!item.node.isConnected || !item.palette?.length) return;
    const before = historyState();
    item.extractingPalette = null;
    item.palette = undefined;
    renderImagePalette(item);
    changed(before);
    modal.close();
    board.focus({ preventScroll: true });
    toast('Palette removed');
  };
  refresh.disabled = false;
  const refreshPalette = async () => {
    refresh.disabled = true;
    try {
      if (await extractPalette(item) && modal.open && refresh.onclick === refreshPalette) showPaletteOptions(item);
    } finally {
      if (refresh.onclick === refreshPalette) refresh.disabled = false;
    }
  };
  refresh.onclick = refreshPalette;
  for (const color of item.palette) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-btn ui-btn--ghost palette-swatch';
    button.value = color;
    button.style.setProperty('--swatch', color);
    const sample = document.createElement('span');
    const hex = document.createElement('code');
    hex.textContent = color.toUpperCase();
    button.append(sample, hex);
    swatches.append(button);
  }
  if (!modal.open) modal.showModal();
}

function showPalette(item) {
  return item.palette?.length ? showPaletteOptions(item) : extractPalette(item);
}

async function extractPalette(item) {
  if (item.extractingPalette) return;
  const request = Symbol();
  item.extractingPalette = request;
  toast('Extracting image colors…', 0);
  try {
    const colors = paletteColors(await palettePixels(item));
    if (!item.node.isConnected || item.extractingPalette !== request) return;
    if (!colors.length) throw new Error('The image has no visible colors.');
    if (colors.join() !== item.palette?.join()) {
      const before = historyState();
      item.palette = colors;
      renderImagePalette(item);
      changed(before);
    }
    toast('Palette extracted');
    return true;
  } catch (error) {
    if (item.extractingPalette === request) toast(error.message || String(error));
  } finally {
    if (item.extractingPalette === request) {
      item.extractingPalette = null;
      if (element('toast').textContent === 'Extracting image colors…') element('toast').hidden = true;
    }
  }
}

element('palette-swatches').addEventListener('click', async event => {
  const color = event.target.closest('button')?.value;
  if (!color) return;
  const target = element('palette-target');
  const status = element('palette-status');
  try {
    switch (target.value) {
      case 'copy': await navigator.clipboard.writeText(color.toUpperCase()); break;
      case 'pen': case 'marker': inkColors[target.value] = color; setTool(target.value); break;
      case 'fill': case 'stroke':
        shapeStyle = { ...shapeStyle, [target.value]: color, ...(target.value === 'stroke' && { outline: true }) };
        setTool('shape');
        break;
      case 'text': applyNoteColor('textColor', color); break;
    }
    status.textContent = target.value === 'copy' ? 'Copied ' + color.toUpperCase() :
      color.toUpperCase() + ' applied to ' + target.selectedOptions[0].text.toLowerCase() + '.';
  } catch {
    status.textContent = 'The clipboard is unavailable. Color: ' + color.toUpperCase();
  }
  status.hidden = false;
});

function canCompress(item) {
  return Boolean(api.beginCompression && item?.type === 'video' && item.size && !/^https?:/i.test(item.path));
}

function canReview(item) {
  return item?.type === 'video' && !item.videoFailed;
}

function fileSize(bytes) {
  return bytes >= 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

const compressionDialog = element('compression-dialog');
let compressionItem;
let cancelCompression;

function showCompression(item) {
  compressionItem = item;
  element('compression-source').textContent = item.name + ' · ' + fileSize(item.size);
  element('compression-status').hidden = true;
  element('compression-progress').hidden = true;
  compressionDialog.showModal();
}

async function compressVideo(item, profile, onProgress, signal) {
  const worker = new Worker('video-compression.js', { type: 'module' });
  let transfer;
  let pending = Promise.resolve();
  let stopped = false;
  try {
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = event => reject(new Error(event.message || 'The video encoder could not start.'));
      worker.onmessage = ({ data }) => {
        if (stopped) return;
        if (data.type === 'progress') onProgress(data.percent);
        else if (data.type === 'error') reject(new Error(data.error));
        else if (data.type === 'done') resolve(api.finishCompression(transfer));
        else {
          pending = pending.then(async () => {
            if (stopped) return;
            if (data.type === 'begin') {
              const name = item.name.replace(/\.[^.]+$/, '') + ' (compressed).' + data.extension;
              transfer = await api.beginCompression(name, item.path);
            } else if (data.type === 'write') {
              await api.writeMediaChunk(transfer, data.position, data.data);
            }
            if (!stopped) worker.postMessage({ type: 'reply' });
          }).catch(reject);
        }
      };
      worker.postMessage({ src: item.src, profile });
    });
  } finally {
    stopped = true;
    worker.terminate();
    await pending;
    if (transfer) await api.cancelCompression(transfer).catch(() => {});
  }
}

function replaceReference(item, data, id) {
  const index = items.indexOf(item);
  if (index < 0) throw new Error('The card is no longer on the canvas.');
  const before = historyState();
  if (loopItem === item) closeLoop();
  removeReference(item);
  items.splice(index, 1);
  const replacement = addItem({ ...data, x: item.x, y: item.y, width: item.width, height: item.height,
    sectionId: item.sectionId, groupId: item.groupId, autoSize: false, centerOnLoad: false }, undefined, id);
  items.pop();
  items.splice(index, 0, replacement);
  items.forEach((entry, position) => { entry.node.style.zIndex = position; });
  setSelection([replacement]);
  changed(before);
}

function replaceVideo(item, data) {
  replaceReference(item, { ...itemState(item), sourceUrl: originalReferenceLink(item) || undefined, ...data }, item.id);
}

async function resolveEditorLink({ url, hint }) {
  const media = await api.resolveLink(url, hint);
  if (!media) throw new Error('Enter a valid website or media URL.');
  return media;
}

function replaceWithLink(item, media, { keepNotes, keepLoop }) {
  const retainNotes = isVideo(item) && keepNotes;
  const retainLoop = isVideo(item) && keepLoop;
  if ((retainNotes || retainLoop) && !isVideo(media)) throw new Error('Choose a video link or clear the video options.');
  replaceReference(item, {
    ...media,
    ...(retainNotes && { videoNotes: item.videoNotes }),
    ...(retainLoop && { loopPairs: item.loopPairs, activeLoopPair: item.activeLoopPair, loopEnabled: item.loopEnabled }),
  });
}

element('compression-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (cancelCompression || !compressionItem) return;
  const source = compressionItem;
  const progress = element('compression-progress');
  const status = element('compression-status');
  const start = element('compression-start');
  const profile = element('compression-profile');
  const controller = new AbortController();
  cancelCompression = () => controller.abort();
  start.disabled = profile.disabled = true;
  progress.value = 0;
  progress.hidden = status.hidden = false;
  status.textContent = 'Preparing video…';
  const wasPlaying = source.playing;
  setPlayback(source, false);
  try {
    const result = await compressVideo(source, profile.value, percent => {
      progress.value = percent;
      status.textContent = 'Compressing · ' + percent + '%';
    }, controller.signal);
    if (controller.signal.aborted || !items.includes(source)) return;
    if (!result) {
      status.textContent = 'This profile did not make the video smaller. The original stays on the board.';
      return;
    }
    replaceVideo(source, result);
    compressionDialog.close();
    toast('Video compressed · saved ' + fileSize(source.size - result.size));
  } catch (error) {
    if (!controller.signal.aborted) status.textContent = error.message || String(error);
  } finally {
    cancelCompression = null;
    progress.hidden = true;
    start.disabled = profile.disabled = false;
    if (wasPlaying && items.includes(source)) setPlayback(source, true);
  }
});
compressionDialog.addEventListener('close', () => {
  if (compressionDialog.open) return;
  cancelCompression?.();
  compressionItem = null;
});

function openShapePicker(anchor) {
  if (shapePicker.matches(':popover-open')) {
    shapePicker.hidePopover();
    return;
  }
  shapePickerTarget = anchor.id === 'selected-shape-picker' ? styledSelection() : null;
  const grid = shapePicker.querySelector('.shape-grid');
  grid.replaceChildren();
  for (const [kind, label] of Object.entries(shapeNames)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost';
    button.dataset.shape = kind;
    button.setAttribute('aria-pressed', String((shapePickerTarget?.shape || shape) === kind));
    button.setAttribute('aria-label', label);
    button.title = label;
    const icon = document.createElement('i');
    setIcon(icon, kind);
    button.append(icon);
    button.addEventListener('click', () => chooseShape(kind));
    grid.append(button);
  }
  shapeSearch.value = '';
  element('shape-empty').hidden = true;
  shapePicker.showPopover({ source: anchor });
  const rect = anchor.getBoundingClientRect();
  const width = shapePicker.offsetWidth;
  const height = shapePicker.offsetHeight;
  const above = rect.top - height - 6;
  shapePicker.style.left = clamp(rect.left, 8, Math.max(8, innerWidth - width - 8)) + 'px';
  shapePicker.style.top = clamp(above >= 8 ? above : rect.bottom + 6, 8, Math.max(8, innerHeight - height - 8)) + 'px';
  shapeSearch.focus({ preventScroll: true });
}

function chooseShape(kind) {
  const item = shapePickerTarget;
  shapePicker.hidePopover();
  if (!item) {
    shape = kind;
    setTool('shape');
  } else if (styledSelection() === item && item.shape !== kind) {
    const before = historyState();
    const inset = Math.min(Math.ceil(item.lineWidth * item.width / 2) + 2, Math.min(item.width, item.height) / 3);
    const from = { x: inset, y: inset };
    const to = { x: item.width - inset, y: item.height - inset };
    item.points = shapePoints(kind, from, to).map(([x, y]) => [x / item.width, y / item.height]);
    item.shape = kind;
    if (kind === 'line') {
      item.fill = null;
      item.outline = true;
    }
    paintDrawing(item);
    changed(before);
  }
}

shapeSearch.addEventListener('input', () => {
  const query = shapeSearch.value.trim().toLowerCase();
  const options = [...shapePicker.querySelectorAll('[data-shape]')];
  for (const option of options) {
    const name = option.dataset.shape === 'ellipse' ? 'Ellipse circle oval' : option.title;
    option.hidden = !name.toLowerCase().includes(query);
  }
  element('shape-empty').hidden = options.some(option => !option.hidden);
});
shapePicker.addEventListener('keydown', event => {
  event.stopPropagation();
  if (event.target === shapeSearch && event.key === 'Enter') shapePicker.querySelector('[data-shape]:not([hidden])')?.click();
  if (event.target === shapeSearch && event.key === 'ArrowDown') shapePicker.querySelector('[data-shape]:not([hidden])')?.focus();
});
shapePicker.addEventListener('toggle', () => {
  if (!shapePicker.matches(':popover-open')) shapePickerTarget = null;
});

for (const [id, field, title] of [
  ['selected-text-color', 'textColor', 'Text color'], ['selected-note-fill', 'noteFill', 'Box color'],
  ['selected-shape-fill', 'fill', 'Shape fill'], ['selected-shape-outline', 'stroke', 'Shape outline'],
]) {
  const anchor = element(id);
  anchor.addEventListener('click', () => {
    const item = styledSelection();
    if (!item) return;
    const shaped = field === 'stroke' || field === 'fill';
    const previous = item[field] || defaultNoteColors[field] || '#d8fa75';
    anchor.value = previous;
    colorPicker.open({
      anchor, title,
      none: shaped ? { reason: shapeNoneReason(field, item.shape) } : undefined,
      preview: color => {
        setSelectionSwatch(anchor, color);
        if (!shaped) {
          previewNoteColor(item, field, color);
          return;
        }
        const value = item[field], outline = item.outline;
        item[field] = color;
        if (field === 'stroke') item.outline = true;
        paintDrawing(item);
        item[field] = value;
        item.outline = outline;
      },
      cancel: () => {
        if (shaped) paintDrawing(item);
        else clearNoteColorPreview();
        refreshSelectionStyle();
      },
      apply: color => {
        if (shaped) {
          const style = { stroke: field === 'stroke' && color ? color : item.stroke, width: item.lineWidth * item.width,
            fill: field === 'fill' ? color : item.fill, outline: field === 'stroke' ? color !== null : item.outline !== false };
          if (!setShapeStyle(item, style)) paintDrawing(item);
        } else {
          clearNoteColorPreview();
          if (item.type === 'text') noteColors[field] = color;
          if (setNoteColor(item, field, color)) {
            const accepts = field === 'noteFill' ? target => target?.type === 'text' : target => target?.type === 'text' || labelShape(target);
            rememberEdit(title.toLowerCase(), accepts, target => setNoteColor(target, field, color));
          }
        }
        refreshSelectionStyle();
      },
    });
  });
}
element('selected-text-size').addEventListener('change', event => {
  const item = styledSelection();
  if (item) setTextFormat(item, 'textSize', Math.max(1, item.width * textSizes[event.target.value]));
});
for (const button of selectionStyle.querySelectorAll('[data-align]')) {
  button.addEventListener('click', () => setTextFormat(styledSelection(), 'textAlign', button.dataset.align));
}

function showShapeStyle(item = null) {
  styledShape = item;
  const style = item ? { stroke: item.stroke, width: item.lineWidth * item.width, fill: item.fill, outline: item.outline !== false } : shapeStyle;
  element('shape-style-title').textContent = item ? 'Edit shape style' : 'New shape style';
  const line = (item?.shape || shape) === 'line';
  element('shape-fill-on').checked = !line && Boolean(style.fill);
  element('shape-fill-on').disabled = line;
  element('shape-fill-color').disabled = line;
  setToolSwatch(element('shape-fill-color'), style.fill || '#d8fa75');
  element('shape-outline-on').checked = line || style.outline;
  element('shape-outline-on').disabled = line;
  setToolSwatch(element('shape-stroke-color'), style.stroke);
  element('shape-stroke-width').value = clamp(Number(style.width.toFixed(2)), 0.5, 64);
  element('shape-style-error').hidden = true;
  shapeDialog.showModal();
}

function shapeNoneReason(channel, kind, hasFill, hasOutline) {
  if (channel === 'stroke' && kind === 'line') return 'A line needs a stroke.';
  if (channel === 'stroke' && hasFill === false) return 'Add a fill before removing the stroke.';
  if (channel === 'fill' && hasOutline === false) return 'Add a stroke before removing the fill.';
  return '';
}

for (const [channel, title] of [['fill', 'Fill color'], ['stroke', 'Outline color']]) {
  const picker = element(`shape-${channel}-color`);
  picker.addEventListener('click', () => {
    const previous = picker.value;
    const fill = element('shape-fill-on');
    const outline = element('shape-outline-on');
    const toggle = channel === 'fill' ? fill : outline;
    colorPicker.open({
      anchor: picker, title,
      none: { reason: styledShape ? shapeNoneReason(channel, styledShape.shape) : shapeNoneReason(channel, shape, fill.checked, outline.checked) },
      preview: color => setToolSwatch(picker, color),
      cancel: () => setToolSwatch(picker, previous),
      apply: color => {
        setToolSwatch(picker, color ?? previous);
        toggle.checked = color !== null;
      },
    });
  });
}

function setShapeStyle(item, style) {
  if (item.fill === style.fill && item.outline === style.outline && item.stroke === style.stroke &&
      Math.abs(item.lineWidth * item.width - style.width) < 0.000001) return false;
  const before = historyState();
  const points = item.points.map(([x, y]) => [item.x + x * item.width, item.y + y * item.height]);
  Object.assign(item, drawingGeometry(points, { ...style, shape: item.shape }), { stroke: style.stroke });
  paintDrawing(item);
  renderItem(item);
  changed(before);
  return true;
}

element('shape-style-form').addEventListener('submit', event => {
  event.preventDefault();
  const style = {
    fill: element('shape-fill-on').checked ? element('shape-fill-color').value : null,
    outline: element('shape-outline-on').checked,
    stroke: element('shape-stroke-color').value,
    width: element('shape-stroke-width').valueAsNumber,
  };
  if (!styledShape && !style.fill && !style.outline) {
    element('shape-style-error').hidden = false;
    return;
  }
  const item = styledShape;
  if (item && items.includes(item)) {
    if (setShapeStyle(item, style)) rememberEdit('shape style', target => Boolean(target?.shape), target => setShapeStyle(target, style));
  } else if (!item) {
    shapeStyle = style;
    setTool('shape');
  }
  shapeDialog.close();
});
shapeDialog.addEventListener('close', () => { if (!shapeDialog.open) styledShape = null; });

function showVideoNoteEditor(item, note = null) {
  if (!hasDuration(item)) {
    toast('Wait for the video duration before adding a note.');
    return;
  }
  flushVideoCardSeek(item);
  setPlayback(item, false);
  editedVideoNote = { item, note };
  element('video-note-title').textContent = note ? 'Edit video note' : 'Add video note';
  element('video-note-time').value = timeLabel(note?.time ?? videoCardTime(item), 3);
  element('video-note-text').value = note?.text || '';
  element('delete-video-note').hidden = !note;
  element('video-note-error').hidden = true;
  videoNoteDialog.showModal();
  element('video-note-text').focus();
}

function updateVideoNotes(item, notes) {
  const before = historyState();
  item.videoNotes = notes.sort((a, b) => a.time - b.time);
  item.videoNotePopover.hidden = true;
  renderVideoNotes(item);
  changed(before);
}

element('video-note-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!editedVideoNote) return;
  const { item, note } = editedVideoNote;
  const time = parseTime(element('video-note-time').value);
  const text = element('video-note-text').value.trim();
  if (!text || !Number.isFinite(time) || time > item.duration + 0.05) {
    const message = element('video-note-error');
    message.textContent = !text ? 'Enter a note.' : 'Enter a time between 0:00 and ' + timeLabel(item.duration) + '.';
    message.hidden = false;
    return;
  }
  const saved = { id: note?.id ?? crypto.randomUUID(), time: Math.min(time, item.duration), text };
  updateVideoNotes(item, [...item.videoNotes.filter(entry => entry.id !== saved.id), saved]);
  videoNoteDialog.close();
  openVideoNotes(item, [saved]);
});
videoNoteDialog.addEventListener('close', () => { if (!videoNoteDialog.open) editedVideoNote = null; });

function noteTextSize(item) {
  return item.textSize ?? item.width / 14;
}

function noteMinimumScale(item, scale) {
  return Math.max(noteMinimum.width / item.width, noteMinimum.height / item.height, noteMinimum.text / noteTextSize(item)) / scale;
}

function noteHeight(item, text) {
  const size = noteTextSize(item);
  const perLine = Math.max(1, Math.round(23 * item.width / (14 * size)));
  const lineCount = text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return Math.max(size * 3.92, (lineCount * 1.35 + 1.5) * size);
}

function revealSmallNote(item) {
  const minimum = noteMinimumScale(item, view.scale);
  if (minimum <= 1) return null;
  const center = boardCenter();
  view.scale = Math.min(8, view.scale * minimum);
  view.x = center.x - (item.x + item.width / 2) * view.scale;
  view.y = center.y - (item.y + item.height / 2) * view.scale;
  renderView();
  const remaining = noteMinimumScale(item, view.scale);
  if (remaining <= 1.00001) return null;
  const originalSize = { width: item.width, height: item.height, textSize: item.textSize };
  item.width = Math.max(item.width, noteMinimum.width / view.scale);
  item.textSize = Math.max(noteTextSize(originalSize), noteMinimum.text / view.scale);
  item.height = Math.max(item.height, noteMinimum.height / view.scale, noteHeight(item, item.path));
  renderItem(item);
  return originalSize;
}

function editNote(item, position) {
  if (editingNote) finishNote();
  const before = historyState();
  const isNew = !item;
  if (isNew) {
    const width = 235 / view.scale;
    item = addItem({ type: 'text', path: '', name: 'Note', ...noteColors, x: position.x, y: position.y, width, height: width * 0.28 });
    organization.assignPosition(item);
  }
  setSelection([item]);
  const shapeLabel = item.type !== 'text';
  const originalSize = !shapeLabel && !isNew ? revealSmallNote(item) : null;
  const note = shapeLabel ? item.labelNode : item.media;
  editingNote = { item, before, isNew, height: item.height, note, shapeLabel, originalSize };
  note.hidden = false;
  item.node.classList.add('editing');
  note.contentEditable = 'plaintext-only';
  note.dataset.placeholder = shapeLabel ? 'Add a label…' : 'Write a note…';
  note.setAttribute('role', 'textbox');
  note.setAttribute('aria-label', shapeLabel ? 'Shape label' : 'Note text');
  note.setAttribute('aria-multiline', 'true');
  note.addEventListener('input', resizeNote);
  note.addEventListener('blur', commitNote, { once: true });
  note.focus();
  const caret = document.getSelection();
  caret.selectAllChildren(note);
  caret.collapseToEnd();
  refreshSelectionStyle();
}

function resizeNote() {
  const { item, height, shapeLabel } = editingNote;
  if (shapeLabel) return;
  item.height = Math.max(height, noteHeight(item, item.media.innerText));
  renderItem(item);
}

function commitNote() {
  finishNote();
}

function finishNote(cancel = false) {
  if (!editingNote) return;
  const { item, before, isNew, height, note, shapeLabel, originalSize } = editingNote;
  editingNote = null;
  const text = shapeLabel ? note.innerText.trim().slice(0, 500) : note.innerText.trim();
  note.removeEventListener('blur', commitNote);
  note.removeEventListener('input', resizeNote);
  note.removeAttribute('contenteditable');
  note.removeAttribute('role');
  note.removeAttribute('aria-label');
  note.removeAttribute('aria-multiline');
  item.node.classList.remove('editing');
  if (shapeLabel) {
    const changedLabel = !cancel && text !== (item.shapeLabel || '');
    if (changedLabel) item.shapeLabel = text || undefined;
    renderShapeLabel(item);
    if (changedLabel) changed(before);
    else refreshSelectionStyle();
    return;
  }
  if (isNew && (cancel || !text)) {
    item.node.remove();
    items.splice(items.indexOf(item), 1);
    setSelection([]);
    return;
  }
  if (cancel || (text === item.path && !originalSize)) {
    item.height = height;
    if (originalSize) Object.assign(item, originalSize);
    note.textContent = item.path;
    renderItem(item);
    return;
  }
  item.path = text;
  note.textContent = text;
  item.height = Math.max(height, noteHeight(item, text));
  renderItem(item);
  changed(before);
}

element('editor-form').addEventListener('submit', async event => {
  event.preventDefault();
  const token = ++linkRequest;
  const replacement = linkReplacement;
  const settings = {
    url: element('link-value').value.trim(), hint: element('link-kind').value || undefined,
    keepNotes: element('replace-keep-notes').checked, keepLoop: element('replace-keep-loop').checked,
  };
  const submit = element('editor-submit');
  submit.disabled = true;
  element('editor-error').hidden = true;
  try {
    if (!replacement && !settings.hint && await importPinterestSection(settings.url, boardCenter(), () => dialog.open && token === linkRequest)) {
      if (dialog.open && token === linkRequest) dialog.close();
      return;
    }
    const media = await resolveEditorLink(settings);
    if (!dialog.open || token !== linkRequest) return;
    if (replacement) {
      replaceWithLink(replacement, media, settings);
      rememberEdit('replace with link', Boolean, async item => {
        const resolved = await resolveEditorLink(settings);
        if (gesture || editingNote || selected.size !== 1 || !selected.has(item) || !items.includes(item)) return;
        replaceWithLink(item, resolved, settings);
      });
    } else addGroup([media]);
    dialog.close();
  } catch (error) {
    if (!dialog.open || token !== linkRequest) return;
    const message = element('editor-error');
    message.textContent = error.message || String(error);
    message.hidden = false;
  } finally {
    if (token === linkRequest) submit.disabled = false;
  }
});

async function run(action, value) {
  if (busy) return;
  if (editingNote && action !== 'note-edit') finishNote();
  const onBoard = ['new', 'open', 'open-path', 'save', 'save-as', 'media', 'drop', 'paste', 'repeat-action'];
  if (onBoard.includes(action)) busy = true;
  const single = selected.size === 1 ? [...selected][0] : null;
  try {
    switch (action) {
      case 'new':
        if (await canReplace('Create new board')) clearBoard();
        break;
      case 'open': await open(); break;
      case 'open-path': await open(value); break;
      case 'save': await save(); break;
      case 'save-as': await save(true); break;
      case 'media': addGroup(await api.selectMedia()); break;
      case 'drop': {
        const files = value.files;
        const links = value.links || [];
        if (links.length === 1 && await importPinterestSection(links[0].url, value.point)) break;
        let skipped = 0;
        const postLink = links.some(link => isPinterestLink(link.url) || isXPostLink(link.url));
        if (files.length && (!postLink || files.some(file => typeof file === 'string' || file.type.startsWith('video/')))) {
          const result = await api.dropFiles(files);
          if (result.board && !await open(result.board)) break;
          if (result.items.length === 1 && links.length === 1) result.items[0].sourceUrl = links[0].sourceUrl || links[0].url;
          addGroup(result.items, value.point);
          if (result.board || result.items.length) {
            if (result.skipped) toast(result.skipped + ' unsupported file(s).');
            break;
          }
          skipped = result.skipped;
        }
        if (links.length) {
          const resolved = await Promise.allSettled(links.map(async ({ url, type, sourceUrl }) => {
            const media = await api.resolveLink(url, type);
            return media && sourceUrl ? { ...media, sourceUrl } : media;
          }));
          const media = resolved.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
          addGroup(media, value.point);
          if (media.length !== links.length) toast('Some links could not be added.');
        } else {
          toast(skipped ? skipped + ' unsupported file(s).' : 'Drag a media file, a direct media URL, or a website link.');
        }
        break;
      }
      case 'link': showLinkEditor(); break;
      case 'replace-link': if (single) showLinkEditor(single); break;
      case 'repeat-action':
        if (gesture) break;
        if (!lastRepeatableEdit) toast('No repeatable edit yet.');
        else if (!lastRepeatableEdit.accepts(single)) toast('Select one compatible card to repeat the last edit.');
        else await lastRepeatableEdit.apply(single);
        break;
      case 'open-original': {
        const url = items.includes(contextReference) ? originalReferenceLink(contextReference) : null;
        if (url && api.openWebsite) await api.openWebsite(url);
        break;
      }
      case 'note-edit': if ((single?.type === 'text' || labelShape(single)) && !editingNote) editNote(single); break;
      case 'undo': restoreHistory(undoStack, redoStack); break;
      case 'redo': restoreHistory(redoStack, undoStack); break;
      case 'copy':
        if (selected.size) {
          await api.copy(items.filter(item => selected.has(item)).map(referenceSnapshot));
          clipboardOffset = 0;
          toast('Copied ' + selected.size + (selected.size === 1 ? ' reference' : ' references'));
        }
        break;
      case 'paste': await pasteReferences(); break;
      case 'duplicate': cloneGroup(items.filter(item => selected.has(item)), 24); break;
      case 'group': groupSelection(); break;
      case 'arrange-selection': openArrangeDialog(); break;
      case 'tag-selection': openReferenceTags(); break;
      case 'lock-selection': togglePositionLock(); break;
      case 'offline-reference': await toggleOfflinePreview(single); break;
      case 'context-offline-reference': await toggleOfflinePreview(contextReference); break;
      case 'ungroup': ungroupSelection(); break;
      case 'layer-front': case 'layer-back':
        if (!gesture) moveSelectionLayer(action === 'layer-front');
        break;
      case 'section-tool':
        if (organizer.open) organizer.close();
        board.focus({ preventScroll: true });
        setTool(tool === 'section' ? 'select' : 'section');
        break;
      case 'select-all': setSelection(items); break;
      case 'delete': deleteSelection(); break;
      case 'select': case 'hand': case 'pen': case 'marker': case 'eraser': setTool(action); break;
      case 'note': setTool(tool === 'note' ? 'select' : 'note'); break;
      case 'ink-tool': setTool(tool === inkTool ? 'select' : inkTool); break;
      case 'shape-tool': setTool(tool === 'shape' ? 'select' : 'shape'); break;
      case 'shape': shape = value; setTool('shape'); break;
      case 'shape-picker': openShapePicker(value); break;
      case 'shape-defaults': showShapeStyle(); break;
      case 'shape-edit': if (single?.shape) showShapeStyle(single); break;
      case 'text-bold': {
        const item = styledSelection();
        if (item) setTextFormat(item, 'textBold', !item.textBold);
        break;
      }
      case 'palette': if (single?.type === 'image') await showPalette(single); break;
      case 'image-export-png': await exportImage(single, 'png'); break;
      case 'image-export-jpg': await exportImage(single, 'jpg'); break;
      case 'export-selection':
        if (api.exportImage && selected.size) selectionExporter.open(items.filter(item => selected.has(item)), boundsOf(selected), view.scale);
        break;
      case 'video-snapshot': await captureVideoFrame(single); break;
      case 'loop-snapshot': await captureVideoFrame(loopItem); break;
      case 'compress': if (canCompress(single)) showCompression(single); break;
      case 'video-note-new': if (isVideo(single)) showVideoNoteEditor(single); break;
      case 'video-note-delete':
        if (editedVideoNote?.note) {
          const { item, note } = editedVideoNote;
          updateVideoNotes(item, item.videoNotes.filter(entry => entry.id !== note.id));
          videoNoteDialog.close();
        }
        break;
      case 'color':
        if (inkTool !== 'eraser') {
          inkColors[inkTool] = value;
          refreshInkOptions();
        }
        break;
      case 'fit': fit(); break;
      case 'find': boardSearch.open(); break;
      case 'motion-review': {
        const clips = items.filter(item => selected.has(item));
        if (!clips.length || clips.length > 2 || !clips.every(canReview)) {
          toast('Choose one or two local or direct-link video clips.');
          break;
        }
        const playing = clips.filter(item => item.playing);
        playing.forEach(item => setPlayback(item, false));
        motionReview.open(clips, () => playing.forEach(item => {
          if (items.includes(item)) setPlayback(item, true);
        }));
        break;
      }
      case 'organize': organization.open(); break;
      case 'board-health': await boardHealth.open(); break;
      case 'report-bug': await api.reportBug(); break;
      case 'check-updates': await openUpdates(); break;
      case 'associate-boards':
        if (api.associateBoards) toast(await api.associateBoards() ? 'Windows now uses Frame for .frame boards.' :
          'Choose Frame for .frame files in Windows Settings.', 6500);
        break;
      case 'show-recovery':
        if (healthDialog.open) healthDialog.close();
        await boardRecovery.open();
        break;
      case 'isolate':
        if (organizer.open) organizer.close();
        organization.toggleIsolation();
        items.forEach(syncVideoPlayback);
        board.focus({ preventScroll: true });
        break;
      case 'canvas-only': toggleCanvasOnly(); break;
      case 'zoom-in': zoom(view.scale * 1.25); break;
      case 'zoom-out': zoom(view.scale / 1.25); break;
      case 'zoom-reset': zoom(1); break;
      case 'trim': openLoop(single); break;
      case 'trim-close': closeLoop(); break;
      case 'play': if (loopItem) setPlayback(loopItem, !loopItem.playing); break;
      case 'loop-reset': updateRange([0, 100]); break;
      case 'loop-set-start': if (loopItem) setLoopPoint(0, loopItem.time); break;
      case 'loop-set-end': if (loopItem) setLoopPoint(1, loopItem.time); break;
      case 'loop-replay':
        if (loopItem) {
          seekVideo(loopItem, rangeOf(loopItem)[0]);
          setPlayback(loopItem, true);
        }
        break;
      case 'loop-toggle':
        if (loopItem) {
          const before = historyState();
          loopItem.loopEnabled = !loopItem.loopEnabled;
          applyRange(loopItem);
          refreshLoop();
          changed(before);
        }
        break;
      case 'pin': case 'minimize': case 'maximize': case 'close':
        await api.windowAction(action);
        break;
      case 'board-menu': {
        const bounds = element('board-title').getBoundingClientRect();
        await api.menu('board', { x: bounds.left, y: bounds.bottom, canUndo: Boolean(undoStack.length), canRedo: Boolean(redoStack.length) });
        break;
      }
      case 'help': shortcuts.open(); break;
      case 'preview-reload': await loadVideoPreview(); break;
      case 'dialog-close': value.closest('dialog')?.close(); break;
    }
  } catch (error) {
    toast(String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, ''));
  } finally {
    if (onBoard.includes(action)) busy = false;
  }
}

for (const button of document.querySelectorAll('[data-color]')) {
  button.style.setProperty('--swatch', button.dataset.color);
}
inkWidthInput.addEventListener('blur', () => {
  if (inkWidthInput.disabled) return;
  const width = inkWidthInput.valueAsNumber;
  if (Number.isFinite(width)) {
    inkWidths[inkTool] = clamp(width, Number(inkWidthInput.min), Number(inkWidthInput.max));
  }
  inkWidthInput.value = inkWidths[inkTool];
});
inkWidthInput.addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') inkWidthInput.value = inkWidths[inkTool];
  board.focus({ preventScroll: true });
});
element('ink-color').addEventListener('click', event => {
  const picker = event.currentTarget;
  colorPicker.open({
    anchor: picker, title: inkTool === 'marker' ? 'Marker color' : 'Pen color',
    preview: color => setToolSwatch(picker, color),
    cancel: refreshInkOptions,
    apply: color => run('color', color),
  });
});
for (const [field, picker] of Object.entries(notePickers)) {
  picker.addEventListener('click', () => {
    const currentItem = () => selected.size === 1 ? selected.values().next().value : null;
    const item = currentItem();
    const previous = picker.value;
    const cancel = () => {
      clearNoteColorPreview();
      refreshNotePickers(currentItem());
    };
    colorPicker.open({
      anchor: picker, title: field === 'noteFill' ? 'Box color' : 'Text color',
      preview: color => {
        if (currentItem() !== item) return;
        setToolSwatch(picker, color);
        if (item?.type === 'text') previewNoteColor(item, field, color);
      },
      cancel,
      apply: color => {
        if (currentItem() === item && color !== previous.toLowerCase()) applyNoteColor(field, color);
        else cancel();
      },
    });
  });
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const menu = button.closest('.status-menu:popover-open');
  if (menu && action !== 'zoom-in' && action !== 'zoom-out') menu.hidePopover();
  run(action, button.dataset.color || button.dataset.shape || button);
});
selectionMenu.addEventListener('beforetoggle', event => {
  if (event.newState === 'open') element('selection-isolation-label').textContent =
    element('exit-isolation').hidden ? 'Isolate selection' : 'Show all';
});
for (const menu of document.querySelectorAll('.status-menu')) {
  const entries = () => [...menu.querySelectorAll('button:not([hidden], :disabled)')];
  const trigger = document.querySelector(`button[popovertarget="${menu.id}"]`);
  menu.addEventListener('toggle', () => {
    const open = menu.matches(':popover-open');
    trigger?.toggleAttribute('data-open', open);
    if (open && trigger) entries()[0]?.focus();
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const options = entries();
    const index = options.indexOf(document.activeElement);
    const step = event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
      (index + step + options.length) % options.length;
    options[next]?.focus();
  });
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing) return;
  const key = event.key.toLowerCase();
  const action = shortcuts.action(event);
  const typing = event.target.closest('[contenteditable], input, textarea, select');
  const canInterruptTyping = event.ctrlKey || event.altKey || event.metaKey || /^F\d+$/.test(event.key);
  const modifier = isMac ? event.metaKey : event.ctrlKey;
  const openDialog = document.querySelector('dialog[open]');
  if (action === 'find' && (!typing || canInterruptTyping) && (!openDialog || openDialog === searchDialog)) {
    event.preventDefault();
    if (!event.repeat) run('find');
    return;
  }
  if (openDialog) return;
  if (typing) {
    if (editingNote && (key === 'escape' || (key === 'enter' && modifier))) {
      event.preventDefault();
      finishNote(key === 'escape');
      board.focus();
    } else if (editingNote && canInterruptTyping && (action === 'save' || action === 'save-as')) {
      event.preventDefault();
      run(action);
    }
    return;
  }
  if (key === ' ' && !canInterruptTyping && event.target.tagName !== 'BUTTON') {
    event.preventDefault();
    space = true;
    board.classList.add('space');
    return;
  }
  if (key === 'escape') {
    if (document.querySelector('.status-menu:popover-open')) return;
    if (organization.exitIsolation()) {
      event.preventDefault();
      return;
    }
    if (document.body.classList.contains('canvas-only')) {
      event.preventDefault();
      run('canvas-only');
      return;
    }
    closeLoop();
    setSelection([]);
    setTool('select');
    return;
  }
  if (!action) return;
  event.preventDefault();
  if (!event.repeat || action.startsWith('zoom')) run(action);
});
function resetSpace() {
  space = false;
  board.classList.remove('space');
}
document.addEventListener('keyup', event => { if (event.key === ' ') resetSpace(); });
window.addEventListener('blur', resetSpace);
document.addEventListener('dragenter', event => {
  event.preventDefault();
  dragDepth += 1;
  element('drop-target').hidden = false;
});
document.addEventListener('dragover', event => {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) element('drop-target').hidden = true;
});

function referenceWebLink(value) {
  const url = URL.parse(value || '');
  return url && ['http:', 'https:'].includes(url.protocol) ? url.href : null;
}

function originalReferenceLink(item) {
  if (!item || item.type === 'text' || item.type === 'drawing') return null;
  return referenceWebLink(item.sourceUrl) || referenceWebLink(item.path);
}

function canSaveOfflinePreview(item) {
  return Boolean(originalReferenceLink(item) && (item.type === 'image' || item.type === 'website' || isVideo(item)));
}

function syncOfflineVideoPoster(item) {
  if (!item.offlineImage) return;
  item.offlineImage.hidden = !item.videoFailed && (item.videoHasFrame ||
    item.media instanceof HTMLVideoElement && item.media.readyState >= 2 && item.media.hasAttribute('src'));
}

function refreshOfflinePreview(item) {
  if (item.type === 'website') {
    websiteCards.offlineChanged(item);
  } else if (item.type === 'image') {
    const source = item.offlinePreview || item.src;
    if (source && item.media.getAttribute('src') !== source) {
      item.node.querySelector('.error-panel')?.remove();
      item.media.hidden = false;
      item.media.src = source;
    }
  } else if (isVideo(item)) {
    if (!item.offlinePreview) {
      item.offlineImage?.remove();
      item.offlineImage = undefined;
      if (item.videoFailed) showMediaError(item, item.videoError);
      return;
    }
    if (!item.offlineImage) {
      item.offlineImage = new Image();
      item.offlineImage.alt = '';
      item.offlineImage.className = 'offline-video-poster';
      item.media.after(item.offlineImage);
    }
    item.offlineImage.src = item.offlinePreview;
    syncOfflineVideoPoster(item);
    if (item.videoFailed) showMediaError(item, item.videoError);
  }
}

async function toggleOfflinePreview(item) {
  if (!canSaveOfflinePreview(item) || savingOfflinePreview || !items.includes(item)) return;
  if (item.offlinePreview) {
    const before = historyState();
    item.offlinePreview = undefined;
    refreshOfflinePreview(item);
    changed(before);
    toast('Offline preview removed');
    return;
  }
  savingOfflinePreview = true;
  refreshStatus();
  const loading = 'Saving offline preview…';
  toast(loading, 0);
  let source;
  try {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    source = await exportCardSource(item, selectionVideoFrame, probe);
    if (!source && item.type === 'website' && api.captureWebsite && item.path.startsWith('https:')) {
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + await api.captureWebsite(item.path);
      await image.decode();
      source = image;
    }
    if (!source) throw new Error('No preview is available to save. Open the reference and try again once it loads.');
    const preview = await encodeOfflinePreview(source);
    if (!items.includes(item)) return;
    const before = historyState();
    item.offlinePreview = preview;
    refreshOfflinePreview(item);
    changed(before);
    toast('Offline preview saved · Save the board to share it');
  } finally {
    if (source instanceof ImageBitmap) source.close();
    if (element('toast').textContent === loading) element('toast').hidden = true;
    savingOfflinePreview = false;
    refreshStatus();
  }
}

function droppedLinks(transfer) {
  const urls = type => transfer.getData(type).split(/\r?\n/).map(line => line.trim()).filter(line => /^https?:\/\/\S+$/i.test(line));
  const uri = urls('text/uri-list');
  const moz = urls('text/x-moz-url-data').concat(urls('text/x-moz-url').slice(0, 1));
  const text = urls('text/plain');
  const download = /^(image|video|audio|model)\/[^:]+:[^:]*:(https?:\/\/\S+)$/i.exec(transfer.getData('DownloadURL'));
  const fragment = document.createElement('template');
  fragment.innerHTML = transfer.getData('text/html');
  const href = fragment.content.querySelector('a[href]')?.getAttribute('href');
  const links = [...new Set([...uri, ...moz, ...text, href].map(referenceWebLink).filter(Boolean))];
  const media = fragment.content.querySelector('img[src], video[src], video[poster]');
  const fromPinterest = [media?.getAttribute('src'), media?.getAttribute('poster'), ...links]
    .some(link => /^https:\/\/(i|v1)\.pinimg\.com\//i.test(link || ''));
  const pinterestHref = fromPinterest && /^\/(?!\/)/.test(href || '') ? new URL(href, 'https://www.pinterest.com/').href : null;
  const boardLink = links.find(couldBePinterestBoard) || (couldBePinterestBoard(pinterestHref) ? pinterestHref : null);
  if (boardLink) return [{ url: boardLink }];
  const pin = links.find(isPinterestLink) || (isPinterestLink(pinterestHref) ? pinterestHref : null);
  const socialPost = pin || links.find(isXPostLink);
  if (socialPost) return [{ url: socialPost, type: fragment.content.querySelector('video') ? 'webvideo' : undefined }];
  const post = links.find(link => {
    const { hostname, pathname } = new URL(link);
    const host = hostname.replace(/^(www|m)\./, '');
    return (host === 'youtu.be' || host === 'dai.ly') && pathname.length > 1 ||
      host === 'youtube.com' && /^\/(watch|shorts|live|embed)\b/.test(pathname) ||
      /^(?:(?:vm|vt)\.)?tiktok\.com$/.test(host) && /\/(?:video\/|t\/|[\w-]+\/$)/.test(pathname) ||
      host === 'vimeo.com' && /\/\d{6,}/.test(pathname) ||
      host === 'dailymotion.com' && pathname.includes('/video/') ||
      host === 'facebook.com' && /\/(reel|watch|videos)\b/.test(pathname) ||
      host === 'instagram.com' && pathname.startsWith('/reel/');
  });
  if (post) return [{ url: post, type: 'webvideo' }];
  for (const type of ['video', 'audio', 'image']) {
    const selector = type === 'image' ? 'img[src]' : type + '[src], ' + type + ' source[src]';
    const media = fragment.content.querySelector(selector);
    const source = media?.getAttribute('src');
    if (!source) continue;
    try {
      const url = new URL(source, links[0]);
      const sourceUrl = referenceWebLink(media.closest('a[href]')?.getAttribute('href') || href);
      if (['http:', 'https:'].includes(url.protocol)) return [{ url: url.href, type, sourceUrl: sourceUrl === url.href ? null : sourceUrl }];
    } catch {
      // An unresolvable relative URL cannot be imported by itself.
    }
  }
  if (download) return [{ url: download[2], type: download[1].toLowerCase() }];
  return links.slice(0, 20).map(url => ({ url }));
}

document.addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  element('drop-target').hidden = true;
  run('drop', {
    point: screenPoint(event),
    files: Array.from(event.dataTransfer.files),
    links: droppedLinks(event.dataTransfer),
  });
});

function refreshWindow({ pinned, maximized }) {
  const pin = element('pin');
  pin.setAttribute('aria-pressed', String(pinned));
  pin.querySelector('svg').classList.toggle('ui-icon--solid', pinned);
  const maximize = element('maximize');
  maximize.dataset.tip = maximize.title = maximized ? 'Restore' : 'Maximize';
  maximize.setAttribute('aria-label', maximize.title);
  setIcon(maximize.querySelector('i'), maximized ? 'restore' : 'square');
}
for (const button of document.querySelectorAll('button[title]')) {
  button.dataset.tip = button.title;
  if (button.closest('.titlebar, .board-actions')) button.dataset.tipSide = 'bottom';
}
api.onWindowState(refreshWindow);
api.onCommand(run);
api.onFilesDropped?.(({ paths, x, y }) => run('drop', { files: paths, point: screenPoint({ clientX: x, clientY: y }) }));
api.getWindowState().then(refreshWindow).catch(error => toast(error.message));
renderView();
refreshStatus();
async function reopenAfterUpdate() {
  try {
    const path = await api.startupBoard?.();
    if (path) await run('open-path', path);
  } catch (error) {
    toast(String(error));
  }
  await boardRecovery.offer(() => !busy && !items.length && !document.querySelector('dialog[open]'));
}
void reopenAfterUpdate();
