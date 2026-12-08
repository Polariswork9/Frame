'use strict';

function createBoardOrganization({ panel, layer, exitButton, view, getItems, getSelection, select, fit, center, renderView, history, changed }) {
  const sectionList = panel.querySelector('#section-list');
  const viewList = panel.querySelector('#saved-view-list');
  let sections = [];
  let savedViews = [];
  let isolation = null;
  let frame = 0;
  let markerScale;
  const markers = new Map();

  function members(id) {
    return getItems().filter(item => item.sectionId === id && !item.node.hidden);
  }

  function renderSections() {
    frame = 0;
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
      if (!bounds) continue;
      current.add(section.id);
      let marker = markers.get(section.id);
      if (!marker) {
        marker = document.createElement('div');
        marker.className = 'section-frame';
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'ui-btn ui-btn--sm ui-btn--outline section-handle';
        handle.dataset.section = section.id;
        handle.addEventListener('click', () => select(members(section.id)));
        marker.append(handle);
        layer.append(marker);
        markers.set(section.id, marker);
      }
      if (marker.firstElementChild.textContent !== section.name) marker.firstElementChild.textContent = section.name;
      const padding = 12 / view.scale;
      Object.assign(marker.style, {
        left: (bounds.left - padding) + 'px',
        top: (bounds.top - padding) + 'px',
        width: (bounds.right - bounds.left + 2 * padding) + 'px',
        height: (bounds.bottom - bounds.top + 2 * padding) + 'px',
      });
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
      const assign = button('Add selected', () => {
        const before = history();
        getSelection().forEach(item => { item.sectionId = section.id; });
        changed(before);
        renderLists();
      });
      assign.disabled = ![...getSelection()].some(item => item.sectionId !== section.id);
      const go = button('Go to', () => {
        panel.close();
        exitIsolation();
        select(group);
        fit(group);
      });
      go.disabled = !group.length;
      return row(section, name => {
        const before = history();
        sections = sections.map(entry => entry.id === section.id ? { ...entry, name } : entry);
        section = { ...section, name };
        changed(before);
      }, [go, assign, button('Dissolve', () => {
        const before = history();
        sections = sections.filter(entry => entry.id !== section.id);
        group.forEach(item => { item.sectionId = undefined; });
        changed(before);
        renderLists();
      })]);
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
    panel.querySelector('#section-empty').hidden = Boolean(sections.length);
    panel.querySelector('#views-empty').hidden = Boolean(savedViews.length);
  }

  panel.querySelector('#section-create').addEventListener('submit', event => {
    event.preventDefault();
    const selection = getSelection();
    const input = event.currentTarget.elements.name;
    const name = input.value.trim();
    if (!selection.size || !name) return;
    const before = history();
    const section = { id: crypto.randomUUID(), name };
    sections = [...sections, section];
    selection.forEach(item => { item.sectionId = section.id; });
    input.value = '';
    changed(before);
    renderLists();
  });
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
      panel.querySelector('#section-create button').disabled = !getSelection().size;
      panel.querySelector('#section-create input').disabled = !getSelection().size;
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
    cameraForSave: () => isolation?.camera || view,
    invalidate, members, exitIsolation, toggleIsolation,
  };
}
