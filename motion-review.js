'use strict';

function createMotionReview(dialog, formatTime) {
  const clips = dialog.querySelector('.motion-review-clips');
  const timeline = dialog.querySelector('#review-position');
  const time = dialog.querySelector('#review-time');
  const play = dialog.querySelector('#review-play');
  const speed = dialog.querySelector('#review-speed');
  const loop = dialog.querySelector('#review-loop');
  const loopTools = dialog.querySelector('#review-loop-tools');
  const inPoint = dialog.querySelector('#review-in');
  const outPoint = dialog.querySelector('#review-out');
  const range = dialog.querySelector('#review-range');
  const message = dialog.querySelector('#review-status');
  const frameButtons = [...dialog.querySelectorAll('[data-frame-step]')];
  let state = null;

  function duration(review) {
    return review.tracks.every(track => Number.isFinite(track.video.duration) && track.video.duration > 0)
      ? Math.min(...review.tracks.map(track => track.video.duration - track.anchor)) : 0;
  }

  const position = review => Math.max(0, review.tracks[0].video.currentTime - review.tracks[0].anchor);

  function refresh(review) {
    if (state !== review) return;
    const available = duration(review);
    timeline.max = available;
    timeline.disabled = !available;
    timeline.value = Math.min(position(review), available);
    timeline.style.setProperty('--value', available ? position(review) / available * 100 : 0);
    time.textContent = formatTime(position(review)) + ' / ' + formatTime(available);
    play.disabled = !available;
    play.textContent = review.playing ? 'Pause' : 'Play';
    loop.disabled = inPoint.disabled = outPoint.disabled = !available;
    loop.setAttribute('aria-pressed', String(review.loop));
    loopTools.hidden = !review.loop;
    range.textContent = formatTime(review.start) + ' – ' + formatTime(review.end ?? available);
    frameButtons.forEach(button => {
      button.disabled = !available || review.stepping || review.tracks[0].stream;
    });
    for (const track of review.tracks) {
      track.seek.max = Number.isFinite(track.video.duration) ? track.video.duration : 0;
      track.seek.value = track.video.currentTime;
      track.seek.style.setProperty('--value', track.seek.max > 0 ? track.video.currentTime / track.seek.max * 100 : 0);
      track.stamp.textContent = formatTime(track.video.currentTime);
      track.sync.disabled = !track.seek.max || track.video.seeking;
      track.anchorLabel.textContent = 'Sync at ' + formatTime(track.anchor);
    }
  }

  function seek(review, where) {
    const offset = Math.min(duration(review), Math.max(0, where));
    for (const track of review.tracks) {
      const target = track.anchor + offset;
      if (Math.abs(track.video.currentTime - target) > 0.000001) track.video.currentTime = target;
    }
    refresh(review);
  }

  function buffered(video) {
    const ready = () => !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const events = ['seeked', 'loadeddata', 'canplay', 'error', 'emptied'];
      const finish = error => {
        clearTimeout(timer);
        events.forEach(event => video.removeEventListener(event, check));
        if (error) reject(new Error(error));
        else resolve();
      };
      const check = event => {
        if (event.type === 'error' || event.type === 'emptied') finish('A clip stopped loading.');
        else if (ready()) finish();
      };
      const timer = setTimeout(() => finish('A clip took too long to seek.'), 5000);
      events.forEach(event => video.addEventListener(event, check));
    });
  }

  function pause(review) {
    review.playing = false;
    review.pending = false;
    review.playToken++;
    cancelAnimationFrame(review.frame);
    review.tracks.forEach(track => track.video.pause());
    refresh(review);
  }

  function tick(review) {
    if (state !== review || !review.playing) return;
    const elapsed = position(review);
    if (review.loop && elapsed >= (review.end ?? duration(review)) - 0.008) {
      start(review, review.start);
      return;
    } else if (!review.loop && elapsed >= duration(review) - 0.008) {
      pause(review);
      return;
    } else if (!review.tracks[0].video.seeking) {
      for (const track of review.tracks.slice(1)) {
        const expected = track.anchor + elapsed;
        if (!track.video.seeking && Math.abs(track.video.currentTime - expected) > 0.09) track.video.currentTime = expected;
      }
    }
    refresh(review);
    review.frame = requestAnimationFrame(() => tick(review));
  }

  async function start(review, offset) {
    if (!duration(review) || review.stepping) return;
    cancelAnimationFrame(review.frame);
    if (offset === undefined) {
      offset = position(review);
      if (review.loop && (offset < review.start || offset >= (review.end ?? duration(review)) - 0.02)) offset = review.start;
      else if (offset >= duration(review) - 0.02) offset = 0;
    }
    message.textContent = '';
    const token = ++review.playToken;
    review.playing = true;
    review.pending = true;
    review.tracks.forEach(track => track.video.pause());
    seek(review, offset);
    try {
      await Promise.all(review.tracks.map(track => buffered(track.video)));
      if (!review.playing || state !== review || token !== review.playToken) return;
      await Promise.all(review.tracks.map(track => track.video.play()));
      if (review.playing && state === review && token === review.playToken) {
        review.pending = false;
        tick(review);
      }
    } catch (error) {
      if (review.playing && state === review && token === review.playToken) {
        pause(review);
        message.textContent = 'Playback could not start.';
      }
    }
  }

  function textButton(label, style = 'ui-btn--ghost') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-btn ui-btn--sm ' + style;
    button.textContent = label;
    return button;
  }

  function mountTrack(review, item, index) {
    const letter = index === 0 ? 'A' : 'B';
    const clip = document.createElement('section');
    clip.className = 'motion-review-clip';
    const heading = document.createElement('h3');
    heading.textContent = review.count > 1 ? letter + ' · ' + item.name : item.name;
    heading.title = item.name;
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    const controls = document.createElement('div');
    controls.className = 'motion-review-track';
    const stamp = document.createElement('output');
    stamp.className = 'ui-mono';
    const slider = document.createElement('input');
    slider.className = 'ui-range';
    slider.type = 'range';
    slider.min = 0;
    slider.step = 0.001;
    slider.max = 0;
    slider.setAttribute('aria-label', 'Seek clip ' + letter);
    const anchorLabel = document.createElement('span');
    anchorLabel.className = 'ui-mono';
    const sync = textButton('Set sync point', 'ui-btn--outline');
    const sound = textButton('Sound');
    sound.setAttribute('aria-pressed', 'false');
    const track = { video, seek: slider, stamp, anchor: 0, anchorLabel, sync,
      stream: /^https?:\/\//i.test(item.path), source: item.src };
    video.addEventListener('loadedmetadata', () => refresh(review));
    video.addEventListener('timeupdate', () => { if (!review.playing) refresh(review); });
    video.addEventListener('seeked', () => refresh(review));
    video.addEventListener('error', () => {
      if (state === review) {
        pause(review);
        message.textContent = 'Clip ' + letter + ' could not load.';
      }
    });
    video.addEventListener('ended', () => {
      if (review.pending) return;
      if (state === review && review.playing && review.loop && duration(review)) {
        start(review, review.start);
      } else if (state === review && review.playing) pause(review);
    });
    slider.addEventListener('input', () => {
      pause(review);
      video.currentTime = Number(slider.value);
    });
    sound.addEventListener('click', () => {
      video.muted = !video.muted;
      sound.setAttribute('aria-pressed', String(!video.muted));
    });
    const setAnchor = seconds => {
      pause(review);
      track.anchor = Math.min(seconds, Math.max(0, video.duration - 0.02));
      review.start = 0;
      review.end = null;
      seek(review, 0);
    };
    sync.addEventListener('click', () => setAnchor(video.currentTime));
    controls.append(stamp, slider, sound);
    if (review.count > 1) controls.append(sync, anchorLabel);
    clip.append(heading, video, controls);
    if (item.videoNotes?.length) {
      const notes = document.createElement('div');
      notes.className = 'motion-review-notes';
      notes.setAttribute('aria-label', 'Notes for clip ' + letter);
      for (const note of item.videoNotes) {
        const button = textButton(formatTime(note.time) + ' · ' + note.text, 'ui-btn--outline');
        button.title = note.text;
        button.addEventListener('click', () => {
          if (!Number.isFinite(video.duration)) return;
          pause(review);
          const shared = note.time - track.anchor;
          if (shared >= 0 && shared <= duration(review)) seek(review, shared);
          else video.currentTime = Math.min(video.duration, note.time);
        });
        notes.append(button);
      }
      clip.append(notes);
    }
    clips.append(clip);
    video.src = item.src;
    return track;
  }

  async function step(review, direction) {
    if (review.stepping || !duration(review)) return;
    pause(review);
    const track = review.tracks[0];
    review.stepping = true;
    refresh(review);
    try {
      track.reader ??= import('./motion-frames.js').then(module => module.openFrameReader(track.source));
      const reader = await track.reader;
      if (state !== review) return;
      const target = await reader.step(track.video.currentTime, direction);
      if (state === review && target !== null) seek(review, target + 0.00001 - track.anchor);
    } catch (error) {
      if (state === review) message.textContent = error.message;
    } finally {
      review.stepping = false;
      refresh(review);
    }
  }

  timeline.addEventListener('input', () => {
    if (!state) return;
    const offset = Number(timeline.value);
    pause(state);
    seek(state, offset);
  });
  play.addEventListener('click', () => state && (state.playing ? pause(state) : start(state)));
  speed.addEventListener('change', () => state?.tracks.forEach(track => { track.video.playbackRate = Number(speed.value); }));
  loop.addEventListener('click', () => {
    if (!state) return;
    state.loop = !state.loop;
    refresh(state);
  });
  inPoint.addEventListener('click', () => {
    if (!state) return;
    state.start = Math.min(position(state), Math.max(0, (state.end ?? duration(state)) - 0.02));
    refresh(state);
  });
  outPoint.addEventListener('click', () => {
    if (!state) return;
    state.end = Math.min(duration(state), Math.max(position(state), state.start + 0.02));
    refresh(state);
  });
  dialog.querySelector('#review-reset').addEventListener('click', () => {
    if (!state) return;
    state.start = 0;
    state.end = null;
    refresh(state);
  });
  frameButtons.forEach(button => button.addEventListener('click', () => state && step(state, Number(button.dataset.frameStep))));
  dialog.addEventListener('close', () => {
    if (!state) return;
    const review = state;
    state = null;
    pause(review);
    for (const track of review.tracks) {
      track.reader?.then(reader => reader.dispose()).catch(() => {});
      track.video.removeAttribute('src');
      track.video.load();
    }
    clips.replaceChildren();
    review.onClose();
  });
  document.addEventListener('visibilitychange', () => { if (state && document.hidden) pause(state); });

  return {
    open(items, onClose) {
      const review = { count: items.length, tracks: [], frame: 0, playing: false, playToken: 0, loop: false, start: 0, end: null, onClose };
      state = review;
      clips.classList.toggle('paired', items.length === 2);
      review.tracks = items.map((item, index) => mountTrack(review, item, index));
      speed.value = '1';
      message.textContent = review.tracks[0].stream ? 'Frame stepping is available for local clips.' : '';
      refresh(review);
      dialog.showModal();
    },
  };
}
