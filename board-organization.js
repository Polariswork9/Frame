'use strict';

function createBoardOrganization({ panel, layer, exitButton, view, getItems, getSelection, getSelectedSection, select, fit, center, renderView, history, changed, chooseColor }) {
  const sectionList = panel.querySelector('#section-list');
  const viewList = panel.querySelector('#saved-view-list');
  let sections = [];
  let sectionColorPreview;
  let savedViews = [];
  let isolation = null;
  let frame = 0;
  let markerScale;
  const markers = new Map();

  function members(id) {
    return getItems().filter(item => item.sectionId === id && !item.node.hidden);
  }

  const sectionById = id => sections.find(section => section.id === id);
  const selectSection = id => select(members(id), id);

  function removeSection(id) {
    if (!sectionById(id)) return;
    const before = history();
    sections = sections.filter(section => section.id !== id);
    for (const item of getItems()) {
      if (item.sectionId !== id) continue;
      item.sectionId = undefined;
      item.sectionScale = undefined;
      item.node.toggleAttribute('data-locked', item.locked === true);
    }
    if (getSelectedSection() === id) select([]);
    changed(before);
    if (panel.open) renderLists();
  }

  function updateSection(id, changes) {
    sections = sections.map(section => section.id === id ? { ...section, ...changes } : section);
    invalidate();
  }

  function contains(box, item) {
    if (!box) return false;
    const x = item.x + item.width / 2;
    const y = item.y + item.height / 2;
    return x >= box.x && y >= box.y && x <= box.x + box.width && y <= box.y + box.height;
  }

  function assignPosition(item) {
    let target;
    let area = Infinity;
    for (const section of sections) {
      if (!contains(section.box, item)) continue;
      const size = section.box.width * section.box.height;
      if (size > area) continue;
      target = section;
      area = size;
    }
    if ((target || sectionById(item.sectionId)?.box) && item.sectionId !== target?.id) {
      item.sectionId = target?.id;
      item.sectionScale = undefined;
    }
    invalidate();
  }

  function refreshMembers(id) {
    const box = sectionById(id)?.box;
    for (const item of getItems()) {
      if (!item.node.hidden && (item.sectionId === id || contains(box, item))) assignPosition(item);
    }
  }

  function createSection(box, { name, before = history(), members: inside } = {}) {
    let index = sections.length + 1;
    while (sections.some(section => section.name === 'Section ' + index)) index++;
    const section = { id: crypto.randomUUID(), name: name || 'Section ' + index, box };
    sections = [...sections, section];
    inside ??= getItems().filter(item => !item.node.hidden && contains(box, item));
    inside.forEach(item => {
      item.sectionId = section.id;
      item.sectionScale = undefined;
    });
    select(inside, section.id);
    changed(before);
    if (!name) requestAnimationFrame(() => editName(section.id));
  }

  function editName(id) {
    const section = sectionById(id);
    const marker = markers.get(id);
    if (!section || !marker || marker.querySelector('input')) return;
    const handle = marker.querySelector('.section-handle');
    const input = document.createElement('input');
    input.className = 'ui-input ui-input--sm section-name';
    input.value = section.name;
    input.maxLength = 80;
    input.setAttribute('aria-label', 'Section name');
    let editing = true;
    const finish = save => {
      if (!editing) return;
      editing = false;
      handle.hidden = false;
      input.remove();
      const name = input.value.trim();
      if (!save || !name || name === section.name) return;
      const before = history();
      updateSection(id, { name });
      changed(before);
    };
    input.addEventListener('blur', () => finish(true), { once: true });
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish(event.key === 'Enter');
      handle.focus();
    });
    handle.hidden = true;
    handle.after(input);
    input.focus({ preventScroll: true });
    input.select();
  }

  function renderColor(marker, color) {
    const swatch = marker.querySelector('.section-color');
    swatch.value = color || '#b9c39f';
    if (color) marker.style.setProperty('--section-color', color);
    else marker.style.removeProperty('--section-color');
  }

  function editColor(id, marker, anchor) {
    const entry = sectionById(id);
    if (!entry) return;
    chooseColor({ anchor, title: 'Section color', preview: color => {
      sectionColorPreview = { id, color };
      renderColor(marker, color);
    }, cancel: () => {
      sectionColorPreview = undefined;
      renderColor(marker, entry.color);
    }, apply: color => {
        sectionColorPreview = undefined;
        if (entry.color === color) return;
        const before = history();
        updateSection(id, { color });
        changed(before);
      },
    });
  }

  function renderSections() {
    frame = 0;
    const selectedSection = getSelectedSection();
    const visibleGroups = new Map();
    for (const item of getItems()) {
      if (!item.sectionId || item.node.hidden) continue;
      const bounds = visibleGroups.get(item.sectionId);
      const left = item.x;
      const top = item.y;
      const right = left + item.width;
      const bottom = top + item.height;
      visibleGroups.set(item.sectionId, bounds ? {
        left: Math.min(left, bounds.left), top: Math.min(top, bounds.top),
        right: Math.max(right, bounds.right), bottom: Math.max(bottom, bounds.bottom),
      } : { left, top, right, bottom });
    }
    const current = new Set();
    for (const section of sections) {
      const bounds = visibleGroups.get(section.id);
      if (!bounds && (!section.box || isolation)) continue;
      current.add(section.id);
      let marker = markers.get(section.id);
      if (!marker) {
        marker = document.createElement('div');
        marker.className = 'section-frame';
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'ui-btn ui-btn--sm ui-btn--outline section-handle';
        handle.dataset.section = section.id;
        handle.title = 'Drag to move · Double-click to rename';
        handle.addEventListener('click', event => { if (!event.detail) selectSection(section.id); });
        handle.addEventListener('keydown', event => {
          if (event.key === 'F2') { event.preventDefault(); editName(section.id); }
        });
        const header = document.createElement('div');
        header.className = 'section-titlebar';
        const color = document.createElement('button');
        color.type = 'button';
        color.className = 'tool-color section-color';
        color.title = 'Section color';
        color.setAttribute('aria-label', 'Change section color');
        color.setAttribute('aria-haspopup', 'dialog');
        color.addEventListener('click', () => editColor(section.id, marker, color));
        header.append(handle, color);
        marker.append(header);
        layer.append(marker);
        markers.set(section.id, marker);
      }
      const handle = marker.querySelector('.section-handle');
      if (handle.textContent !== section.name) handle.textContent = section.name;
      const selected = selectedSection === section.id;
      marker.toggleAttribute('data-selected', selected);
      marker.toggleAttribute('data-locked', section.locked === true);
      handle.setAttribute('aria-pressed', String(selected));
      handle.title = section.locked ? 'Position locked · Double-click to rename' : 'Drag to move · Double-click to rename';
      renderColor(marker, sectionColorPreview?.id === section.id ? sectionColorPreview.color : section.color);
      if (section.box && !marker.querySelector('.section-edge')) {
        for (const edge of ['n', 'e', 's', 'w']) {
          const grip = document.createElement('span');
          grip.className = 'section-edge resize-edge resize-' + edge;
          grip.dataset.sectionEdge = edge;
          grip.dataset.section = section.id;
          marker.append(grip);
        }
      }
      const padding = 12 / view.scale;
      const box = section.box || { x: bounds.left - padding, y: bounds.top - padding,
        width: bounds.right - bounds.left + 2 * padding, height: bounds.bottom - bounds.top + 2 * padding };
      Object.assign(marker.style, { left: box.x + 'px', top: box.y + 'px', width: box.width + 'px', height: box.height + 'px' });
    }
    for (const [id, marker] of markers) {
      if (current.has(id)) continue;
      marker.remove();
      markers.delete(id);
    }
  }

  function invalidate() {
    if (!frame && (sections.length || markers.size)) frame = requestAnimationFrame(renderSections);
  }

  function visible(item) {
    return !isolation?.excluded.has(item.id);
  }

  function updateVisibility() {
    for (const item of getItems()) {
      item.node.hidden = !visible(item);
      if (item.node.hidden) item.videoHovered = false;
    }
    exitButton.hidden = !isolation;
    invalidate();
  }

  function exitIsolation() {
    if (!isolation) return false;
    Object.assign(view, isolation.camera);
    isolation = null;
    updateVisibility();
    renderView();
    return true;
  }

  function toggleIsolation() {
    if (exitIsolation()) return;
    const selected = getSelection();
    if (!selected.size) return;
    isolation = { camera: { ...view }, excluded: new Set(getItems().filter(item => !selected.has(item)).map(item => item.id)) };
    updateVisibility();
    fit([...selected]);
  }

  function button(label, callback, extra = 'ui-btn--ghost') {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'ui-btn ui-btn--sm ' + extra;
    control.textContent = label;
    control.addEventListener('click', callback);
    return control;
  }

  function row(entry, rename, controls) {
    const node = document.createElement('li');
    const name = document.createElement('input');
    name.className = 'ui-input ui-input--sm';
    name.value = entry.name;
    let prior = entry.name;
    name.maxLength = 80;
    name.setAttribute('aria-label', 'Name for ' + entry.name);
    name.addEventListener('change', () => {
      const value = name.value.trim();
      if (!value || value === prior) { name.value = prior; return; }
      rename(value);
      prior = name.value = value;
      name.setAttribute('aria-label', 'Name for ' + value);
    });
    node.append(name, ...controls);
    return node;
  }

  function renderLists() {
    sectionList.replaceChildren(...sections.map(section => {
      const group = getItems().filter(item => item.sectionId === section.id);
      const go = button('Go to', () => {
        panel.close();
        exitIsolation();
        select(group, section.id);
        fit(section.box ? [section.box] : group);
      });
      go.disabled = !group.length && !section.box;
      return row(section, name => {
        const before = history();
        sections = sections.map(entry => entry.id === section.id ? { ...entry, name } : entry);
        section = { ...section, name };
        changed(before);
      }, [go, button('Remove', () => removeSection(section.id))]);
    }));
    viewList.replaceChildren(...savedViews.map(saved => row(saved, name => {
      const before = history();
      savedViews = savedViews.map(entry => entry.id === saved.id ? { ...entry, name } : entry);
      saved = { ...saved, name };
      changed(before);
    }, [button('Go to', () => {
      panel.close();
      exitIsolation();
      const screen = center();
      view.scale = saved.scale;
      view.x = screen.x - saved.x * saved.scale;
      view.y = screen.y - saved.y * saved.scale;
      renderView();
    }), button('Remove', () => {
      const before = history();
      savedViews = savedViews.filter(entry => entry.id !== saved.id);
      changed(before);
      renderLists();
    })])));
  }

  panel.querySelector('#view-create').addEventListener('submit', event => {
    event.preventDefault();
    const input = event.currentTarget.elements.name;
    const name = input.value.trim();
    if (!name) return;
    const before = history();
    const screen = center();
    const saved = { id: crypto.randomUUID(), name, x: (screen.x - view.x) / view.scale,
      y: (screen.y - view.y) / view.scale, scale: view.scale };
    savedViews = [...savedViews, saved];
    input.value = '';
    changed(before);
    renderLists();
  });

  return {
    open() {
      const isolate = panel.querySelector('#organizer-isolate');
      isolate.disabled = !isolation && !getSelection().size;
      isolate.textContent = isolation ? 'Show all' : 'Isolate selection';
      renderLists();
      panel.showModal();
    },
    getData: () => ({ sections, savedViews }),
    cameraChanged() {
      if (markerScale === view.scale) return;
      markerScale = view.scale;
      invalidate();
    },
    setData(data) {
      sections = Array.isArray(data.sections) ? data.sections : [];
      savedViews = Array.isArray(data.savedViews) ? data.savedViews : [];
      invalidate();
    },
    restoreItemVisibility(item) { item.node.hidden = !visible(item); },
    hasSection: id => sections.some(section => section.id === id),
    hasFixedSections: () => sections.some(section => section.box),
    sectionBox: id => sectionById(id)?.box,
    sectionLocked: id => Boolean(id && sectionById(id)?.locked),
    setSectionLocked: (id, locked) => updateSection(id, { locked: locked || undefined }),
    updateBox: (id, box) => updateSection(id, { box }),
    createSection, editName, assignPosition, refreshMembers, selectSection, removeSection,
    cameraForSave: () => isolation?.camera || view,
    invalidate, members, exitIsolation, toggleIsolation,
  };
}
