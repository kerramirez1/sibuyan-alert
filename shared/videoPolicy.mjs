export const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
export const VIDEO_MAX_MB = 20;
export const VIDEO_MAX_BYTES = VIDEO_MAX_MB * 1024 * 1024;
export const VIDEO_MAX_SECONDS = 30;

export const validDuration = seconds => Number.isFinite(seconds) && seconds > 0 && seconds <= VIDEO_MAX_SECONDS;

export const matchesVideoSignature = (bytes, type) => {
    if (type === 'video/webm') {
        return [0x1a, 0x45, 0xdf, 0xa3].every((value, i) => bytes[i] === value);
    }
    return VIDEO_TYPES.includes(type) && [102, 116, 121, 112].every((value, i) => bytes[i + 4] === value);
};

export const validVideoAttachment = (file, durationSeconds) => Boolean(
    file && VIDEO_TYPES.includes(file.type) && file.size > 0 && file.size <= VIDEO_MAX_BYTES && validDuration(durationSeconds)
);
