// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BufferTarget, Conversion, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from 'mediabunny';
import { checkVideo, trimVideo, UNSUPPORTED_TRIM } from '../utils/evidenceVideo';

const makeMovie = async duration => {
    const target = new BufferTarget();
    const output = new Output({ target, format: new Mp4OutputFormat() });
    const source = new EncodedVideoPacketSource('vp9');
    output.addVideoTrack(source);
    await output.start();
    const packet = new EncodedPacket(Uint8Array.of(0x82, 0x49, 0x83, 0x42, 0, 0, 0, 0), 'key', 0, duration);
    await source.add(packet, { decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 16, codedHeight: 16 } });
    await output.finalize();
    return new File([target.buffer], 'incident.mp4', { type: 'video/mp4' });
};

afterEach(() => vi.restoreAllMocks());

describe('device video inspection and cut', () => {
    test('reads container timestamps without a device decoder and rejects spoofed bytes', async () => {
        const file = await makeMovie(61);
        expect(await checkVideo(file)).toMatchObject({ file, durationSeconds: 61, hasAudio: false });
        await expect(checkVideo(new File(['invalid'], 'video.mp4', { type: 'video/mp4' }))).rejects.toThrow(/MP4/);
    });

    test('limits the selected segment and bitrate, reports progress and verifies the resulting container', async () => {
        const clip = await checkVideo(await makeMovie(70));
        const cut = await makeMovie(30);
        const progress = vi.fn();
        const init = vi.spyOn(Conversion, 'init').mockImplementation(async options => ({
            isValid: true,
            utilizedTracks: [{ type: 'video' }],
            async execute() {
                this.onProgress(0.5);
                options.output.target.buffer = await cut.arrayBuffer();
            },
        }));
        const result = await trimVideo(clip, 14, new AbortController().signal, progress);
        const [options] = init.mock.calls[0];
        expect(options.trim).toEqual({ start: 14, end: 44 });
        expect((options.video.bitrate + options.audio.bitrate) * 30 / 8).toBeLessThan(20 * 1024 * 1024);
        expect(result.durationSeconds).toBe(30);
        expect(result.file).not.toBe(clip.file);
        expect(progress).toHaveBeenCalledWith(50);
    });

    test('never returns a silent result if audio cannot be encoded', async () => {
        const file = await makeMovie(60);
        const execute = vi.fn();
        vi.spyOn(Conversion, 'init').mockResolvedValue({
            isValid: true, utilizedTracks: [{ type: 'video' }], execute,
        });
        await expect(trimVideo({ file, hasAudio: true }, 0, new AbortController().signal, vi.fn()))
            .rejects.toThrow(UNSUPPORTED_TRIM);
        expect(execute).not.toHaveBeenCalled();
    });

    test('aborts a running conversion without returning any output', async () => {
        const file = await makeMovie(60);
        const controller = new AbortController();
        const cancel = vi.fn(async () => {});
        vi.spyOn(Conversion, 'init').mockResolvedValue({
            isValid: true, utilizedTracks: [{ type: 'video' }], cancel,
            execute: async () => controller.abort(),
        });
        await expect(trimVideo({ file }, 0, controller.signal, vi.fn())).rejects.toMatchObject({ name: 'AbortError' });
        expect(cancel).toHaveBeenCalledTimes(1);
    });
});
