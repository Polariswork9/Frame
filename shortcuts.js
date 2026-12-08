'use strict';

function createFrameShortcuts(dialog, { isMac, onChange, setIcon }) {
  const groups = [
    ['Canvas and tools', [
      ['select', 'Select tool', 'V'], ['hand', 'Hand tool', 'H'],
      ['pen', 'Pen', 'P'], ['marker', 'Marker', 'M'], ['eraser', 'Eraser', 'E'],
      ['shape-tool', 'Shape', 'S'], ['note', 'Text note', 'T'], ['section-tool', 'Draw section', 'Shift+S'],
      ['find', 'Find on canvas', 'Mod+F'], ['fit', 'Fit board', 'F'],
      ['zoom-in', 'Zoom in', 'Equal', 'Shift+Equal', 'Plus'], ['zoom-out', 'Zoom out', 'Minus'],
      ['zoom-reset', 'Reset zoom', '0'], ['canvas-only', 'Toggle Canvas Only', 'Mod+Shift+H'],
    ]],
    ['Selection and editing', [
      ['select-all', 'Select all', 'Mod+A'], ['group', 'Group', 'Mod+G'], ['ungroup', 'Ungroup', 'Mod+Shift+G'],
      ['layer-front', 'Bring to front', 'Mod+Shift+RightBracket'], ['layer-back', 'Send to back', 'Mod+Shift+LeftBracket'],
      ['isolate', 'Isolate selection / Show all', 'Mod+Shift+I'],
      ['copy', 'Copy references', 'Mod+C'], ['paste', 'Paste references', 'Mod+V'],
      ['duplicate', 'Duplicate selection', 'Mod+D'], ['delete', 'Delete selection', 'Delete', 'Backspace'],
      ['undo', 'Undo', 'Mod+Z'], ['redo', 'Redo', 'Mod+Shift+Z', 'Mod+Y'],
      ['repeat-action', 'Repeat last edit', 'Mod+Shift+R'],
    ]],
    ['Board and window', [
      ['new', 'New board', 'Mod+N'], ['open', 'Open board', 'Mod+O', 'Mod+L'], ['save', 'Save board', 'Mod+S'],
      ['save-as', 'Save board as', 'Mod+Shift+S'], ['close', 'Close window', 'Mod+W'],
      ['minimize', 'Minimize window', 'Mod+M'], ['maximize', 'Maximize / Restore', 'Mod+Shift+F'],
      ['help', 'Keyboard shortcuts', 'Mod+H'],
    ]],
    ['Video loop', [
      ['loop-set-start', 'Set loop start at playhead', 'I'], ['loop-set-end', 'Set loop end at playhead', 'O'],
    ]],
  ];
  const symbols = { Plus: '+', Equal: '=', Minus: '-', LeftBracket: '[', RightBracket: ']',
    Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Grave: '`' };
  const shiftedSymbols = { '{': '[', '}': ']', '+': '=', '_': '-', '<': ',', '>': '.', '?': '/',
    '|': '\\', ':': ';', '"': "'", '~': '`' };
  const namedKeys = new Set([...Object.keys(symbols), 'Delete', 'Backspace']);
  const modifierKeys = new Set(['Control', 'Meta', 'Shift', 'Alt', 'AltGraph']);
  const platformMod = isMac ? 'Cmd' : 'Ctrl';
  const gestures = [
    ['Pan canvas', 'Middle drag / Space + drag'], ['Zoom canvas', 'Scroll'], ['Move window', 'Right drag'],
    ['Add to selection', 'Shift + click or drag'], ['Select a card in a group', `${platformMod} + click`],
    ['Scale selection', 'Drag a selection corner'], ['Move without snapping', 'Alt + drag'],
    ['Cancel / Exit current mode', 'Esc'], ['Finish editing a note', `${platformMod} + Enter`],
  ];
  const entries = new Map(groups.flatMap(([, rows]) => rows.map(([action, name, ...defaults]) => [action, { name, defaults }])));
  const storageKey = 'frame.keyboard-shortcuts';
  const search = dialog.querySelector('#shortcut-search');
  const categories = dialog.querySelector('#shortcut-category');
  const list = dialog.querySelector('#shortcuts');
  const empty = dialog.querySelector('#shortcut-empty');
  const feedback = dialog.querySelector('#shortcut-feedback');
  const resetAll = dialog.querySelector('#shortcut-reset-all');
  const overrides = new Map();
  let bindings = new Map();
  let recording = null;
  const sections = [];

  const validKey = key => /^[A-Z0-9]$|^F(?:[1-9]|1[0-2])$/.test(key) || namedKeys.has(key);
  const keysFor = action => overrides.has(action) ? [overrides.get(action)] : entries.get(action)?.defaults || [];
  const keyNames = (chord, aria = false) => chord.split('+').map(key => {
    if (key === 'Mod') return isMac ? (aria ? 'Meta' : 'Cmd') : (aria ? 'Control' : 'Ctrl');
    if (key === 'Ctrl' && aria) return 'Control';
    return symbols[key] || key;
  });

  function eventChord(event) {
    if (event.isComposing || event.getModifierState('AltGraph') || (!isMac && event.metaKey)) return null;
    let key = event.key;
    if (event.shiftKey) key = shiftedSymbols[key] || key;
    key = Object.keys(symbols).find(name => symbols[name] === key) || (key?.length === 1 ? key.toUpperCase() : key);
    if (!key || !validKey(key)) return null;
    const modifiers = [];
    if (isMac ? event.metaKey : event.ctrlKey) modifiers.push('Mod');
    if (isMac && event.ctrlKey) modifiers.push('Ctrl');
    if (event.altKey) modifiers.push('Alt');
    if (event.shiftKey) modifiers.push('Shift');
    return [...modifiers, key].join('+');
  }

  function rebuildBindings() {
    bindings = new Map();
    for (const action of entries.keys()) {
      for (const chord of keysFor(action)) bindings.set(chord, action);
    }
  }

  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    for (const [action, chord] of Object.entries(stored)) {
      if (entries.has(action) && typeof chord === 'string' && /^(?:Mod\+)?(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?\w+$/.test(chord) &&
          validKey(chord.split('+').at(-1))) overrides.set(action, chord);
    }
    for (;;) {
      rebuildBindings();
      const rejected = [...entries.keys()].flatMap(action => keysFor(action).flatMap(chord =>
        bindings.get(chord) === action ? [] : [overrides.has(action) ? action : bindings.get(chord)]));
      if (!rejected.length) break;
      for (const action of rejected) overrides.delete(action);
    }
  } catch {
    overrides.clear();
  }
  rebuildBindings();

  function keycap(label) {
    const key = document.createElement('kbd');
    key.className = 'ui-kbd';
    key.textContent = label;
    return key;
  }

  function icon(name) {
    const element = document.createElement('i');
    setIcon(element, name);
    return element;
  }

  function setFeedback(text, failed = false) {
    feedback.textContent = text;
    feedback.hidden = !text;
    feedback.toggleAttribute('data-error', failed);
  }

  function addSection(name) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.className = 'ui-subheading';
    heading.textContent = name;
    const rows = document.createElement('ul');
    rows.className = 'ui-list';
    section.append(heading, rows);
    list.append(section);
    categories.add(new Option(name, name));
    const group = { name, section, rows, controls: [] };
    sections.push(group);
    return group;
  }

  function addRow(group, name, action, gesture) {
    const row = document.createElement('li');
    row.className = 'ui-list-item shortcut-row';
    const label = document.createElement('span');
    label.textContent = name;
    const buttons = document.createElement('div');
    buttons.className = 'shortcut-controls';
    row.append(label, buttons);
    group.rows.append(row);
    const control = { row, name, action, gesture };
    group.controls.push(control);
    if (!action) {
      buttons.append(keycap(gesture));
      return;
    }
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'ui-btn ui-btn--sm ui-btn--ghost shortcut-edit';
    const keyDisplay = document.createElement('span');
    keyDisplay.className = 'shortcut-keys';
    edit.append(keyDisplay, icon('pen'));
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost';
    reset.title = `Reset ${name} to default`;
    reset.setAttribute('aria-label', reset.title);
    reset.append(icon('reload'));
    buttons.append(edit, reset);
    Object.assign(control, { edit, keyDisplay, reset });
    edit.addEventListener('click', () => {
      if (recording === control) {
        stopRecording();
        return;
      }
      recording = control;
      setFeedback(`Press a new shortcut for ${name}. Esc cancels.`);
      refresh();
    });
    edit.addEventListener('blur', () => { if (recording === control) stopRecording(); });
    reset.addEventListener('click', () => {
      if (!canAssign(action, entries.get(action).defaults)) return;
      edit.focus();
      overrides.delete(action);
      save(`${name} restored to default.`);
    });
  }

  for (const [name, rows] of groups) {
    const group = addSection(name);
    for (const [action, label] of rows) addRow(group, label, action);
  }
  const gesturesGroup = addSection('Gestures and fixed keys');
  for (const [label, gesture] of gestures) addRow(gesturesGroup, label, null, gesture);

  function filter() {
    const terms = search.value.toLowerCase().replaceAll('+', ' ').trim().split(/\s+/);
    for (const group of sections) {
      for (const { row, name, action, gesture } of group.controls) {
        const notes = action ? keysFor(action).map(chord => keyNames(chord).join(' ')).join(' ') : gesture;
        const haystack = `${group.name} ${name} ${notes}`.toLowerCase().replaceAll('+', ' ');
        row.hidden = !terms.every(term => haystack.includes(term));
      }
      group.section.hidden = Boolean(categories.value && categories.value !== group.name) ||
        group.controls.every(({ row }) => row.hidden);
    }
    empty.hidden = sections.some(({ section }) => !section.hidden);
  }

  function refresh() {
    for (const group of sections) {
      for (const control of group.controls) {
        if (!control.action) continue;
        const { name, action, edit, keyDisplay, reset } = control;
        const active = recording === control;
        const [primary, ...alternates] = keysFor(action).map(chord => keyNames(chord).join(' + '));
        keyDisplay.replaceChildren(keycap(active ? 'Press keys…' : primary));
        if (!active) for (const alternate of alternates) keyDisplay.append(keycap(alternate));
        edit.setAttribute('aria-pressed', String(active));
        edit.setAttribute('aria-label', `Change ${name} shortcut, ${primary}`);
        reset.hidden = !overrides.has(action);
      }
    }
    resetAll.disabled = !overrides.size;
    filter();
  }

  function stopRecording() {
    if (!recording) return;
    recording = null;
    setFeedback('');
    refresh();
  }

  function canAssign(action, keys) {
    for (const chord of keys) {
      const conflict = bindings.get(chord);
      if (conflict && conflict !== action) {
        setFeedback(`${keyNames(chord).join(' + ')} is already used by ${entries.get(conflict).name}.`, true);
        return false;
      }
    }
    return true;
  }

  function save(message) {
    const focused = document.activeElement;
    rebuildBindings();
    recording = null;
    try {
      localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(overrides)));
      setFeedback(message);
    } catch {
      setFeedback('Shortcuts are updated for this session. Preferences could not be saved.', true);
    }
    refresh();
    if (focused?.closest('.shortcut-row')?.hidden) search.focus();
    onChange();
  }

  search.addEventListener('input', filter);
  categories.addEventListener('change', filter);
  resetAll.addEventListener('click', () => {
    search.focus();
    overrides.clear();
    save('Default shortcuts restored.');
  });
  dialog.addEventListener('close', stopRecording);
  dialog.addEventListener('keydown', event => {
    if (!recording || event.target !== recording.edit || event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      stopRecording();
      return;
    }
    if (event.repeat || modifierKeys.has(event.key)) return;
    const chord = eventChord(event);
    if (!chord) {
      setFeedback('Use a letter, number, symbol, or function key. Navigation keys stay reserved.', true);
      return;
    }
    const { action, name } = recording;
    if (!canAssign(action, [chord])) return;
    const defaults = entries.get(action).defaults;
    if (chord === defaults[0] && defaults.every(key => !bindings.has(key) || bindings.get(key) === action)) overrides.delete(action);
    else overrides.set(action, chord);
    save(`${name} set to ${keyNames(chord).join(' + ')}.`);
  });

  refresh();
  return {
    action: event => bindings.get(eventChord(event)),
    label: action => keysFor(action)[0] ? keyNames(keysFor(action)[0]).join(' + ') : '',
    aria: action => keysFor(action).map(chord => keyNames(chord, true).join('+')).join(' '),
    open() {
      search.value = '';
      categories.value = '';
      list.scrollTop = 0;
      setFeedback('');
      filter();
      dialog.showModal();
      search.focus();
    },
  };
}
