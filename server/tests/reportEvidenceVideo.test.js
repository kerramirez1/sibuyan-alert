import { beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { access } from 'node:fs/promises';
import { BufferTarget, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output, WebMOutputFormat } from 'mediabunny';
import Report from '../models/Report.js';
import { getGridFsBucket, uploadFilesToGridFS } from '../services/gridFsService.js';
import routes from '../routes/reports.js';

vi.mock('../models/Report.js', () => ({ default: { findById: vi.fn(), findOneAndUpdate: vi.fn() } }));
vi.mock('../middleware/auth.js', () => ({
    protect: (req, res, next) => next(),
    optionalAuth: (req, res, next) => next(),
}));
vi.mock('../services/gridFsService.js', async original => ({
    ...await original(), getGridFsBucket: vi.fn(), uploadFilesToGridFS: vi.fn(),
}));

const id = '64b100000000000000000001';
const owner = '64b100000000000000000002';
const fileId = '64b100000000000000000003';
const url = `/api/files/${fileId}/clip.mp4`;
const app = express();
const emit = vi.fn();
const except = vi.fn().mockReturnThis();
app.set('io', { to: room => ({ except, emit: (...args) => emit(room, ...args) }) });
app.use((req, res, next) => {
    req.user = { _id: req.get('viewer') || owner, role: 'reporter', isVerified: true };
    next();
});
app.use('/reports', routes);

const media = async (duration, webm = false) => {
    const target = new BufferTarget();
    const output = new Output({ target, format: webm ? new WebMOutputFormat() : new Mp4OutputFormat() });
    const source = new EncodedVideoPacketSource('vp9');
    output.addVideoTrack(source);
    await output.start();
    const packet = new EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, 0, 0, 0]), 'key', 0, duration);
    await source.add(packet, { decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 16, codedHeight: 16 } });
    await output.finalize();
    return Buffer.from(target.buffer);
};

const upload = (bytes, duration = '10', type = 'video/mp4', key = 'video-1', viewer = owner) => {
    const req = request(app).post(`/reports/${id}/evidence-video`).set('viewer', viewer).field('videoId', key);
    if (duration !== null) req.field('durationSeconds', duration);
    return req.attach('video', bytes, { filename: 'clip.mp4', contentType: type });
};

describe('private video evidence', () => {
    let report;
    let files;
    beforeEach(() => {
        report = { _id: id, reporter: owner, status: 'pending', municipalityName: 'Cajidiocan', images: Array(5).fill('photo'), videoExpected: true };
        files = [];
        Report.findById.mockImplementation(async () => report);
        Report.findOneAndUpdate.mockImplementation(async (query, update) => Object.assign(report, update.$set));
        getGridFsBucket.mockReturnValue({
            find: query => ({ limit: () => ({ toArray: async () => files.filter(f => f.metadata.videoId === query['metadata.videoId']) }) }),
        });
        uploadFilesToGridFS.mockImplementation(async ([file], metadata) => {
            files.push({ _id: fileId, filename: 'clip.mp4', length: file.size, metadata: { ...metadata, mimeType: file.mimetype } });
            return [{ url }];
        });
    });

    test('accepts MP4 alongside five photos, scopes updates, removes temp bytes and reconciles retries', async () => {
        const clip = await media(30);
        const { body } = await upload(clip, '30').expect(200);
        expect(body.data).toMatchObject({ url, durationSeconds: 30, sizeBytes: clip.length, mimeType: 'video/mp4' });
        expect(files[0].metadata).toMatchObject({
            category: 'report_evidence_video', visibility: 'private', ownerId: owner, resourceId: id,
            municipalityName: 'Cajidiocan', videoId: 'video-1',
        });
        expect(emit).toHaveBeenCalledWith('municipality_Cajidiocan', 'reportEvidenceUpdated',
            expect.objectContaining({ hasVideo: true, videoPending: false, evidenceCount: 5 }));
        expect(emit.mock.calls.map(([room]) => room)).toEqual(['municipality_Cajidiocan', 'reporters']);
        expect(emit.mock.calls[1][2]).toEqual(emit.mock.calls[0][2]);
        expect(JSON.stringify(emit.mock.calls)).not.toContain(url);
        await expect(access(uploadFilesToGridFS.mock.calls[0][0][0].path)).rejects.toThrow();
        await upload(clip, '30').expect(200);
        report.evidenceVideo = null;
        await upload(clip, '30').expect(200);
        expect(report.evidenceVideo.url).toBe(url);
        await upload(clip, '30', 'video/mp4', 'another').expect(409);
        expect(uploadFilesToGridFS).toHaveBeenCalledTimes(1);
    });
    test('rejects a spoofed type, unsupported type and both false and missing durations', async () => {
        await upload(Buffer.from('fake movie')).expect(400);
        await upload(await media(1), '1', 'video/avi').expect(400);
        await upload(await media(31), '5').expect(400);
        for (const duration of [null, '0', '-1', '31', 'NaN']) await upload(await media(1), duration).expect(400);
        expect(uploadFilesToGridFS).not.toHaveBeenCalled();
    });
    test('rejects files over 20 MB with the video limit', async () => {
        const res = await upload(Buffer.alloc(20 * 1024 * 1024 + 1)).expect(400);
        expect(res.body.message).toContain('20 MB');
    });
    test('late uploads notify the reviewing admins without sending a video URL', async () => {
        report.status = 'verified';
        report.transferHistory = [{ fromMunicipalityName: 'Cajidiocan', toMunicipalityName: 'Magdiwang', decision: 'pending' }];
        await upload(await media(10)).expect(200);
        expect(except).toHaveBeenCalledWith('municipality_Magdiwang_responders');
        expect(emit).toHaveBeenCalledWith('municipality_Magdiwang', 'reportEvidenceUpdated',
            expect.objectContaining({ hasVideo: true, videoPending: false }));
        expect(JSON.stringify(emit.mock.calls)).not.toContain(url);
    });
    test('denies unrelated reporters and closed reports', async () => {
        const clip = await media(10);
        await upload(clip, '10', 'video/mp4', 'id', 'different').expect(403);
        for (const status of ['resolved', 'rejected']) {
            report.status = status;
            const res = await upload(clip).expect(400);
            expect(res.body.code).toBe('REPORT_CLOSED');
        }
        expect(uploadFilesToGridFS).not.toHaveBeenCalled();
    });
    test('accepts a QuickTime container without requiring local codec support', async () => {
        const clip = await media(10);
        clip.write('qt  ', 8);
        await upload(clip, '10', 'video/quicktime').expect(200);
    });
    test('accepts WebM and enforces its EBML signature', async () => {
        await upload(await media(10), '10', 'video/webm').expect(400);
        await upload(await media(10, true), '10', 'video/webm').expect(200);
    });
});
