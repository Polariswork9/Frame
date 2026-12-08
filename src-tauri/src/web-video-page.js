'use strict';

function startFrameVideo(config) {
  if (config.captureOnly) document.addEventListener('play', event => {
    if (event.target.tagName !== 'VIDEO') return;
    event.target.muted = true;
    event.target.pause();
  }, true);
  const state = { active: true, playing: config.playing, muted: config.muted !== false, repeats: true, range: [0, 100], time: config.time };
  let { pixels, interval } = config.preview;
  const paint = document.createElement('canvas');
  const context = paint.getContext('2d', { alpha: false });
  let lastFrame = -1;
  let sampleAt = 0;
  let frameAt = 0;
  let timer;
  let encoding = false;
  let stopped = false;
  let loadingSince = performance.now();
  let hasFrame = false;
  let previousVideo;
  const encrypted = new WeakSet();
  const observed = new WeakSet();
  let capture;
  let nextSample = {};
  const notify = data => Object.assign(nextSample, data);
  window.frameVideoSnapshot = () => {
    if (!nextSample.status && !nextSample.jpeg) return null;
    const result = nextSample;
    nextSample = {};
    return result;
  };
  // Keep the full-resolution PNG separate from the adaptive JPEG preview.
  window.frameVideoCapture = (token, offset, time) => {
    if (offset === null) {
      const job = capture = { token, data: null, time };
      setTimeout(() => { if (capture === job) capture = undefined; }, 20000);
      void captureFrame(job);
      return true;
    }
    if (capture?.token !== token) return '!The video frame is no longer available.';
    if (offset < 0) {
      capture = undefined;
      return true;
    }
    return capture.data?.startsWith('!') ? capture.data : capture.data?.slice(offset, offset + 524288) ?? null;
  };

  async function captureFrame(job) {
    try {
      const direct = Number.isFinite(job.time);
      const deadline = performance.now() + (direct ? 12000 : 2000);
      let positioned = !direct;
      let video;
      while (capture === job && performance.now() < deadline) {
        video = currentVideo();
        if (encrypted.has(video)) throw new Error('This video uses protected playback.');
        if (direct && video) {
          video.muted = true;
          video.pause();
          if (!positioned && video.readyState >= 1) {
            video.currentTime = Number.isFinite(video.duration) ? Math.min(job.time, Math.max(0, video.duration - .001)) : job.time;
            positioned = true;
          }
        }
        if (positioned && !Number.isFinite(state.seek) && video?.readyState >= 2 && !video.seeking && video.videoWidth) break;
        video = null;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      if (capture !== job) return;
      if (!video) throw new Error('Wait for the video frame to load.');
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob || blob.size > 128 * 1024 * 1024) throw new Error('This frame is too large to capture.');
      const reader = new FileReader();
      reader.onload = () => { job.data = reader.result.split(',')[1]; };
      reader.onerror = () => { job.data = '!The video frame could not be encoded.'; };
      reader.readAsDataURL(blob);
    } catch (error) {
      job.data = '!' + (error.name === 'SecurityError' ? 'This video provider restricts frame capture.' : error.message);
    }
  }
  window.frameVideoControl = (action, value) => {
    if (action === 'show') {
      state.active = true;
      loadingSince = performance.now();
    }
    if (action === 'hide') {
      state.active = false;
      previousVideo?.pause();
    }
    if (action === 'play') {
      if (!state.playing && value === true && !hasFrame) loadingSince = performance.now();
      state.playing = value === true;
    }
    if (action === 'preview') {
      if (pixels !== value.pixels) lastFrame = -1;
      pixels = value.pixels;
      interval = value.interval;
      frameAt = 0;
    }
    if (action === 'mute') state.muted = value !== false;
    if (action === 'seek') {
      state.seek = value;
      frameAt = 0;
    }
    if (action === 'loop') {
      state.repeats = value.enabled;
      state.range = value.range;
    }
    if (action === 'close') {
      state.active = false;
      stopped = true;
    }
    if (['show', 'hide', 'play', 'seek', 'preview', 'close'].includes(action)) tick();
  };

  function currentVideo() {
    if (config.captureOnly) {
      if (!observed.has(document)) {
        observed.add(document);
        document.addEventListener('encrypted', event => encrypted.add(event.target), true);
      }
      return document.querySelector('video');
    }
    let selector = 'video';
    if (config.provider === 'tiktok' && !location.pathname.split('/').includes(config.postId)) return null;
    if (config.provider === 'youtube') {
      if (new URLSearchParams(location.search).get('v') !== config.postId ||
          document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting')) return null;
      selector = 'video.html5-main-video';
    }
    const documents = [document];
    for (const owner of documents) {
      if (!observed.has(owner)) {
        observed.add(owner);
        owner.addEventListener('encrypted', event => encrypted.add(event.target), true);
      }
      for (const iframe of owner.querySelectorAll('iframe')) {
        if (iframe.contentDocument) documents.push(iframe.contentDocument);
      }
    }
    return documents.flatMap(owner => [...owner.querySelectorAll(selector)])
      .filter(video => video.clientWidth >= 50 && video.clientHeight >= 35 && video.checkVisibility())
      .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  }

  function advance() {
    const video = currentVideo();
    if ((!video || previousVideo !== video || !state.active) && previousVideo) {
      previousVideo.muted = true;
      if (!state.active || !state.playing) previousVideo.pause();
    }
    if (video !== previousVideo) lastFrame = -1;
    previousVideo = video;
    const now = performance.now();
    if (state.active && state.playing && !hasFrame && now - loadingSince > 25000) {
      fail(video, 'Frame could not start a public video on this page.');
      return;
    }
    if (!video) return;
    video.muted = !hasFrame || !state.active || state.muted;
    if (stopped || !state.active || !state.playing) {
      if (!video.paused) video.pause();
      if (stopped || !state.active) return;
    }
    if (encrypted.has(video)) {
      fail(video, 'This video uses protected playback.');
      return;
    }
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (state.time > 0 && duration) {
      video.currentTime = Math.min(duration, state.time);
      state.time = 0;
    }
    if (Number.isFinite(state.seek) && duration) {
      video.currentTime = Math.min(100, Math.max(0, state.seek)) * duration / 100;
      delete state.seek;
    }
    if (state.playing) {
      const [start, end] = state.range.map(percent => percent * duration / 100);
      if (duration && state.repeats && !video.seeking &&
          (video.ended || video.currentTime < start - .12 || video.currentTime >= end)) {
        video.currentTime = start;
      }
      if (video.paused && !video.ended) {
        video.play().catch(() => {});
      }
    }
    if (!video.videoWidth || !video.videoHeight) return;
    if (now >= sampleAt) {
      sampleAt = now + 180;
      notify({ status: { state: 'video', width: video.videoWidth, height: video.videoHeight,
        duration, time: video.currentTime, ended: video.ended && (!state.repeats || !duration), muted: video.muted } });
    }
    if (encoding || now + 5 < frameAt || video.readyState < 2 || video.seeking || lastFrame === video.currentTime) return;
    const scale = Math.min(1, pixels / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    if (paint.width !== width) paint.width = width;
    if (paint.height !== height) paint.height = height;
    try {
      context.drawImage(video, 0, 0, width, height);
      lastFrame = video.currentTime;
      frameAt = now + interval;
      encoding = true;
      paint.toBlob(blob => {
        if (!blob || !state.active || stopped) { encoding = false; return; }
        const reader = new FileReader();
        reader.onloadend = () => {
          encoding = false;
          if (typeof reader.result === 'string' && state.active && !stopped) {
            hasFrame = true;
            notify({ jpeg: reader.result.split(',')[1] });
          }
        };
        reader.readAsDataURL(blob);
      }, 'image/jpeg', .8);
    } catch {
      encoding = false;
      fail(video, 'The site restricts video-only preview for this post.');
    }
  }

  function fail(video, message) {
    stopped = true;
    if (video) {
      video.muted = true;
      video.pause();
    }
    notify({ status: { state: 'error', width: video?.videoWidth, height: video?.videoHeight, message } });
  }

  function tick() {
    clearTimeout(timer);
    if (stopped || !state.active) return;
    advance();
    if (stopped) return;
    const [start, end] = state.range;
    const customLoop = state.repeats && (start > 0 || end < 100);
    const delay = !hasFrame ? 50 : !state.playing ? 100 :
      customLoop ? Math.min(50, Math.max(16, frameAt - performance.now())) : interval;
    timer = setTimeout(tick, delay);
  }
  if (!config.captureOnly) tick();
}
