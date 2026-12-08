'use strict';

const searchItemLabels = {
  image: 'Image', video: 'Video', youtube: 'Video', tiktok: 'Video', webvideo: 'Video',
  text: 'Text note', drawing: 'Drawing', audio: 'Audio', file: 'File', model: '3D model', website: 'Website',
};

function normalizeSearchText(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd');
}

function searchExcerpt(text, terms) {
  const line = text.trim().replace(/\s+/g, ' ');
  const normalized = normalizeSearchText(line);
  const match = terms.find(term => normalized.includes(term));
  const start = match ? Math.max(0, normalized.indexOf(match) - 24) : 0;
  return (start ? '…' : '') + line.slice(start, start + 140) + (start + 140 < line.length ? '…' : '');
}

function findCanvasMatches(items, query, formatTime) {
  const terms = query.split(/\s+/);
  const matches = [];
  for (const item of items) {
    const label = searchItemLabels[item.type] || 'Reference';
    const source = item.path || '';
    const title = item.type === 'text' ? source.trim() || label : item.name || label;
    const titleKey = normalizeSearchText(title);
    const fields = item.type === 'text' ? titleKey : titleKey + ' ' + normalizeSearchText(source);
    if (terms.every(term => fields.includes(term))) {
      const rank = titleKey === query ? 0 : terms.every(term => titleKey.includes(term)) ? 1 : 2;
      matches.push({ item, title, label, detail: item.type === 'text' ? '' : source, rank });
    }
    for (const note of item.videoNotes || []) {
      const time = formatTime(note.time);
      const noteKey = normalizeSearchText(note.text) + ' ' + time;
      if (terms.some(term => noteKey.includes(term)) &&
          terms.every(term => noteKey.includes(term) || fields.includes(term))) {
        matches.push({ item, note, title, detail: note.text, label: time, rank: 1 });
      }
    }
  }
  return matches.sort((a, b) => a.rank - b.rank);
}

function createBoardSearch(dialog, { getItems, formatTime, onJump }) {
  const input = dialog.querySelector('input');
  const list = dialog.querySelector('[role="listbox"]');
  const status = dialog.querySelector('[role="status"]');
  const actions = dialog.querySelector('.search-navigation');
  const previous = actions.querySelector('[data-previous]');
  const next = actions.querySelector('[data-next]');
  const pageSize = 6;
  let matches = [];
  let terms = [];
  let active = 0;

  function render() {
    list.hidden = !matches.length;
    actions.hidden = matches.length < 2;
    input.setAttribute('aria-expanded', String(Boolean(matches.length)));
    const summary = matches.length ? (active + 1) + ' of ' + matches.length :
      terms.length ? 'No matches on this board' : 'Search names, sources and notes';
    if (status.textContent !== summary) status.textContent = summary;
    const start = Math.floor(active / pageSize) * pageSize;
    const rows = matches.slice(start, start + pageSize).map(({ title, label, detail }, index) => {
      const position = start + index;
      const row = document.createElement('li');
      row.className = 'ui-menu-item search-result';
      row.id = 'search-result-' + position;
      row.dataset.index = position;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(position === active));
      row.setAttribute('aria-posinset', String(position + 1));
      row.setAttribute('aria-setsize', String(matches.length));
      const name = document.createElement('strong');
      name.className = 'search-result-title';
      name.textContent = searchExcerpt(title, terms);
      const meta = document.createElement('span');
      meta.className = 'search-result-meta';
      meta.textContent = label;
      row.append(name, meta);
      if (detail) {
        const excerpt = document.createElement('small');
        excerpt.className = 'search-result-detail';
        excerpt.textContent = searchExcerpt(detail, terms);
        row.append(excerpt);
      }
      return row;
    });
    list.replaceChildren(...rows);
    if (matches.length) {
      const current = rows[active - start];
      input.setAttribute('aria-activedescendant', current.id);
      current.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function refresh(keepSelection = false) {
    const current = keepSelection ? matches[active] : null;
    const query = normalizeSearchText(input.value.trim());
    terms = query ? query.split(/\s+/) : [];
    matches = terms.length ? findCanvasMatches(getItems(), query, formatTime) : [];
    active = current ? Math.max(0, matches.findIndex(result => result.item === current.item && result.note === current.note)) : 0;
    render();
  }

  function move(direction) {
    if (matches.length < 2) return;
    active = (active + matches.length + direction) % matches.length;
    render();
    input.focus();
  }

  function jump(position) {
    const match = matches[position];
    if (!match?.item.node.isConnected) return;
    active = position;
    dialog.close();
    onJump(match);
  }

  input.addEventListener('input', event => { if (!event.isComposing) refresh(); });
  input.addEventListener('compositionend', () => refresh());
  input.addEventListener('keydown', event => {
    if (event.isComposing || !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') jump(active);
    else move(event.key === 'ArrowUp' ? -1 : 1);
  });
  list.addEventListener('click', event => {
    const row = event.target.closest('[data-index]');
    if (row) jump(Number(row.dataset.index));
  });
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));

  return {
    open() {
      if (!dialog.open) dialog.showModal();
      refresh(true);
      input.focus();
      input.select();
    },
    refresh() {
      if (dialog.open) refresh(true);
    },
    reset() {
      if (dialog.open) dialog.close();
      input.value = '';
      matches = [];
      active = 0;
    },
  };
}
