import { Input, MP4, QTFF, WEBM } from 'mediabunny';

export const openVideo = (source, type) => new Input({
    source,
    formats: type === 'video/webm' ? [WEBM] : [MP4, QTFF],
});

// Demux without decoding. HEVC QuickTime files remain valid evidence on
// devices without an HEVC decoder. Include audio in the duration ceiling.
export const inspectVideo = async (source, type) => {
    const input = openVideo(source, type);
    try {
        const track = await input.getPrimaryVideoTrack();
        if (!track || !(await track.computeDuration() > 0)) throw new Error('Missing video track');
        const durationSeconds = await input.computeDuration();
        if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('Invalid duration');
        return { durationSeconds, hasAudio: Boolean(await input.getPrimaryAudioTrack()) };
    } finally {
        input.dispose();
    }
};
