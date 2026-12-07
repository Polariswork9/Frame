const id = new URLSearchParams(location.search).get('id');
let player;
let ready = false;
let playing = false;
let muted = true;
let range = [0, 100];
let loopEnabled = true;

function send(type, data = {}) {
  window.parent.postMessage({ source: 'frame-youtube', type, ...data }, '*');
}

window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    videoId: id,
    playerVars: { autoplay: 0, controls: 0, playsinline: 1, rel: 0, origin: location.origin },
    events: {
      onReady() {
        ready = true;
        if (muted) player.mute();
        else player.unMute();
        if (playing) player.playVideo();
        send('ready');
      },
      onStateChange({ data }) {
        if (data !== YT.PlayerState.ENDED) return;
        if (playing && loopEnabled) {
          player.seekTo(player.getDuration() * range[0] / 100, true);
          player.playVideo();
        } else {
          playing = false;
          send('ended');
        }
      },
      onError({ data }) { send('error', { code: data }); },
      onAutoplayBlocked() { send('blocked'); },
    },
  });
};

window.addEventListener('message', event => {
  const trusted = ['null', 'http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost'];
  if (event.source !== window.parent || !trusted.includes(event.origin) || event.data?.source !== 'frame-board') return;
  const { type, value } = event.data;
  if (type === 'loop' && Array.isArray(value?.range)) {
    range = value.range;
    loopEnabled = value.enabled === true;
  }
  if (type === 'play') {
    playing = value === true;
    if (ready) {
      if (playing) player.playVideo();
      else player.pauseVideo();
    }
  }
  if (type === 'mute') {
    muted = value !== false;
    if (ready) {
      if (muted) player.mute();
      else player.unMute();
    }
  }
  if (type === 'seek' && ready && Number.isFinite(value)) player.seekTo(player.getDuration() * value / 100, true);
});

if (/^[\w-]{11}$/.test(id || '')) {
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  script.onerror = () => send('error', { code: 'network' });
  document.head.append(script);
  setInterval(() => {
    if (!ready) return;
    const duration = player.getDuration();
    if (!duration) return;
    const time = player.getCurrentTime();
    if (playing && loopEnabled && (time < duration * range[0] / 100 - 0.15 ||
      (range[1] < 100 && time >= duration * range[1] / 100))) {
      player.seekTo(duration * range[0] / 100, true);
    }
    send('time', { time, duration });
  }, 150);
}
