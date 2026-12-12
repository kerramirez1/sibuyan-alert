import { BlobSource, BufferTarget, Conversion, Mp4OutputFormat, Output, WebMOutputFormat } from 'mediabunny';
import { inspectVideo, openVideo } from '../../../shared/evidenceVideo.mjs';
import { matchesVideoSignature, validVideoAttachment, VIDEO_MAX_BYTES, VIDEO_MAX_SECONDS, VIDEO_TYPES } from '../../../shared/videoPolicy.mjs';

export { VIDEO_TYPES, VIDEO_MAX_SECONDS };

export const UNSUPPORTED_TRIM = 'This browser cannot trim this video with its audio. Choose a video of 30 seconds or less.';

export const checkVideo = async file => {
    if (!VIDEO_TYPES.includes(file.type) || !matchesVideoSignature(new Uint8Array(await file.slice(0, 8).arrayBuffer()), file.type)) {
        throw new Error('Choose an MP4, WebM or MOV video.');
    }
    const info = await inspectVideo(new BlobSource(file), file.type).catch(() => {
        throw new Error('Cannot read this video. Choose another MP4, WebM or MOV.');
    });
    if (info.durationSeconds <= VIDEO_MAX_SECONDS && file.size > VIDEO_MAX_BYTES) {
        throw new Error('Video exceeds 20 MB. Choose a smaller file.');
    }
    return { file, ...info };
};

// Only the container reader and writer ship with the app. The browser does
// the encoding. Never silently discard audio when a codec is unavailable.
export const trimVideo = async (clip, start, signal, progress) => {
    const input = openVideo(new BlobSource(clip.file), clip.file.type);
    let conversion;
    const cancel = () => { conversion?.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel);
    try {
        const track = await input.getPrimaryVideoTrack();
        const width = await track.getDisplayWidth();
        const height = await track.getDisplayHeight();
        const scale = Math.min(1, 1280 / Math.max(width, height));
        const even = n => Math.max(2, 2 * Math.round(n * scale / 2));
        // At 3.128 Mbit/s the 30 s budget is 11.73 MB, leaving ample room
        // for muxing, keyframes and encoder overshoot. Check real bytes too.
        for (const mp4 of [true, false]) {
            signal.throwIfAborted();
            const target = new BufferTarget();
            const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target });
            conversion = await Conversion.init({
                input, output, tracks: 'primary', copy: false, tags: {}, showWarnings: false,
                // Audio codecs pad their last packet. Leave a small margin
                // for that padding so a 30 s cut stays inside the hard limit.
                trim: { start, end: start + VIDEO_MAX_SECONDS - (clip.hasAudio ? 0.08 : 0) },
                video: {
                    codec: mp4 ? 'avc' : 'vp8', bitrate: 3_000_000, frameRate: 30,
                    width: even(width), height: even(height), fit: 'contain',
                },
                audio: { codec: mp4 ? 'aac' : 'opus', bitrate: 128_000, numberOfChannels: 2, sampleRate: 48000 },
            });
            signal.throwIfAborted();
            if (!conversion.isValid || !conversion.utilizedTracks.some(t => t.type === 'video')
                || (clip.hasAudio && !conversion.utilizedTracks.some(t => t.type === 'audio'))) continue;
            conversion.onProgress = fraction => progress(Math.min(99, Math.floor(fraction * 100)));
            await conversion.execute();
            signal.throwIfAborted();
            const file = new File([target.buffer], mp4 ? 'incident.mp4' : 'incident.webm', {
                type: mp4 ? 'video/mp4' : 'video/webm',
            });
            const result = await checkVideo(file);
            if (!validVideoAttachment(file, result.durationSeconds) || (clip.hasAudio && !result.hasAudio)) {
                throw new Error('Trimmed output failed validation');
            }
            return result;
        }
        throw new Error(UNSUPPORTED_TRIM);
    } finally {
        signal.removeEventListener('abort', cancel);
        input.dispose();
    }
};
