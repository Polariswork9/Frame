import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny';

export async function openFrameReader(src) {
  const input = new Input({
    source: new UrlSource(src, { maxCacheSize: 8 * 1024 * 1024, getRetryDelay: () => null }),
    formats: ALL_FORMATS,
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw new Error('Frame stepping is unavailable for this codec.');
    const frames = new VideoSampleSink(track);
    return {
      async step(time, direction) {
        // Resolve adjacent presentation timestamps, including variable-rate media.
        const epsilon = 0.00005;
        const current = await frames.getSample(time + epsilon);
        const timestamp = current?.timestamp;
        current?.close();
        if (direction < 0) {
          if (timestamp === undefined) return null;
          const previous = await frames.getSample(timestamp - epsilon);
          const result = previous?.timestamp ?? null;
          previous?.close();
          return result;
        }
        const start = timestamp === undefined ? time : timestamp + epsilon;
        for await (const next of frames.samples(start)) {
          const result = next.timestamp;
          next.close();
          if (timestamp === undefined || result > timestamp + epsilon) return result;
        }
        return null;
      },
      dispose: () => input.dispose(),
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}
