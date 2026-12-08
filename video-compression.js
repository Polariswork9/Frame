import { ALL_FORMATS, Conversion, Input, Mp4OutputFormat, Output, StreamTarget, UrlSource, WebMOutputFormat } from 'mediabunny';

let reply;
function request(message, transferable = []) {
  return new Promise((resolve, reject) => {
    reply = ({ error }) => error ? reject(new Error(error)) : resolve();
    self.postMessage(message, transferable);
  });
}

self.onmessage = async ({ data }) => {
  if (data.type === 'reply') {
    reply(data);
    return;
  }
  const { src, profile } = data;
  const input = new Input({
    source: new UrlSource(src, { maxCacheSize: 16 * 1024 * 1024, getRetryDelay: () => null }),
    formats: ALL_FORMATS,
  });
  const maxEdge = profile === 'small' ? 1280 : 1920;
  const maxShortEdge = profile === 'small' ? 720 : 1080;
  let lastProgress = -1;
  try {
    const formats = [
      ['mp4', 'avc', 'aac', new Mp4OutputFormat({ fastStart: false })],
      ['webm', 'vp9', 'opus', new WebMOutputFormat()],
    ];
    for (const [extension, codec, audioCodec, format] of formats) {
      const writable = new WritableStream({
        write: ({ position, data }) => {
          const copy = data.slice();
          return request({ type: 'write', position, data: copy }, [copy.buffer]);
        },
      });
      const conversion = await Conversion.init({
        input,
        output: new Output({ format, target: new StreamTarget(writable, { chunked: true, chunkSize: 1024 * 1024 }) }),
        video: async track => {
          const width = await track.getDisplayWidth();
          const height = await track.getDisplayHeight();
          const scale = Math.min(1, maxEdge / Math.max(width, height), maxShortEdge / Math.min(width, height));
          const pixels = width * height * scale * scale;
          const bitrate = Math.round(Math.max(180_000, pixels * (profile === 'small' ? 1.1 : 1.9)));
          return {
            width: Math.max(2, Math.round(width * scale / 2) * 2),
            height: Math.max(2, Math.round(height * scale / 2) * 2),
            fit: 'fill',
            allowTransformationMetadata: false,
            forceTranscode: true,
            codec,
            bitrate,
          };
        },
        audio: { codec: audioCodec, bitrate: profile === 'small' ? 96000 : 128000 },
        showWarnings: false,
      });
      if (!conversion.isValid || conversion.discardedTracks.length ||
          !conversion.utilizedTracks.some(track => track.isVideoTrack())) continue;
      await request({ type: 'begin', extension });
      conversion.onProgress = progress => {
        const percent = Math.min(99, Math.floor(progress * 100));
        if (percent !== lastProgress) {
          lastProgress = percent;
          self.postMessage({ type: 'progress', percent });
        }
      };
      await conversion.execute();
      self.postMessage({ type: 'done' });
      return;
    }
    throw new Error('The Windows video encoders could not keep all tracks in this file.');
  } catch (error) {
    self.postMessage({ type: 'error', error: error.message || String(error) });
  } finally {
    input.dispose();
  }
};
