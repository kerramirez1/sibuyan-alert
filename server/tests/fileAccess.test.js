import { describe, expect, test, vi as jest } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { Readable } from 'node:stream';
import { canReadFile, streamFile } from '../controllers/fileController.js';
import * as grid from '../services/gridFsService.js';
import Report from '../models/Report.js';
import { parseGridFsFileId, sanitizeFilename } from '../services/gridFsService.js';
import { readImageDimensions, validateUploadContent, readUploadBuffer, cleanupTempUploadFiles } from '../middleware/upload.js';

describe('private evidence video delivery', () => {
    test('checks access before serving full, partial or conditional responses', async () => {
        const id = '64b100000000000000000001';
        const file = {
            _id: id, length: 10, filename: 'clip.mp4',
            metadata: { mimeType: 'video/mp4', visibility: 'private', category: 'report_evidence_video', ownerId: 'owner', resourceId: 'report' },
        };
        jest.spyOn(grid, 'findGridFsFile').mockResolvedValue(file);
        const bytes = Buffer.from('0123456789');
        const openDownloadStream = jest.fn((key, options) => Readable.from([bytes.subarray(options?.start, options?.end)]));
        jest.spyOn(grid, 'getGridFsBucket').mockReturnValue({ openDownloadStream });
        const report = { reporter: 'owner', municipalityName: 'Cajidiocan', status: 'verified' };
        jest.spyOn(Report, 'findById').mockResolvedValue(report);
        const app = express();
        app.get('/:id', (req, res) => {
            const role = req.get('role');
            if (role) req.user = { _id: role === 'reporter' ? 'owner' : role, role, assignedMunicipality: req.get('municipality') || 'Cajidiocan' };
            return streamFile(req, res);
        });
        const get = (role = 'reporter') => request(app).get('/' + id).set('role', role);
        await get('').set('Range', 'bytes=1-3').expect(401);
        await get('ordinary').expect(403);
        expect(openDownloadStream).not.toHaveBeenCalled();
        for (const role of ['municipal_admin', 'responder', 'reporter']) {
            await get(role).expect(200).expect('Content-Length', '10').expect('Cache-Control', 'private, no-store');
        }
        const partial = await get().set('Range', 'bytes=2-5').expect(206)
            .expect('Content-Range', 'bytes 2-5/10').expect('Content-Length', '4').expect('Accept-Ranges', 'bytes');
        expect(openDownloadStream).toHaveBeenLastCalledWith(id, { start: 2, end: 6 });
        await get().set('If-None-Match', partial.headers.etag).expect(304);
        await get().set('Range', 'bytes=-3').expect(206).expect('Content-Range', 'bytes 7-9/10');
        await get().set('Range', 'bytes=3-').expect(206).expect('Content-Range', 'bytes 3-9/10');
        for (const value of ['bytes=10-', 'bytes=5-2', 'bytes=-0', 'bytes=0-1,4-5', 'invalid']) {
            await get().set('Range', value).expect(416).expect('Content-Range', 'bytes */10');
        }
        const transfer = { fromMunicipalityName: 'Cajidiocan', toMunicipalityName: 'Magdiwang', decision: 'pending' };
        report.transferHistory = [transfer];
        const review = () => get('municipal_admin').set('municipality', 'Magdiwang').set('Range', 'bytes=1-4');
        await review().expect(206).expect('Content-Range', 'bytes 1-4/10');
        await get('responder').set('municipality', 'Magdiwang').expect(403);
        await get('municipal_admin').set('municipality', 'San Fernando').expect(403);
        file.metadata.category = 'report_evidence';
        await review().expect(403);
        file.metadata.category = 'report_evidence_video';
        for (const decision of ['cancelled', 'disapproved']) {
            transfer.decision = decision;
            await review().expect(403);
        }
        transfer.decision = 'pending';
        transfer.decidedAt = new Date();
        await review().expect(403);
        transfer.decidedAt = null;
        report.municipalityName = 'San Fernando';
        await review().expect(403);
        transfer.decision = 'approved';
        report.municipalityName = 'Magdiwang';
        await review().expect(206);
        report.municipalityName = 'Cajidiocan';

        file.metadata.mimeType = 'image/png';
        await get().set('Range', 'bytes=2-5').expect(200).expect('Content-Length', '10');
    });
});

const privateFile = {
    metadata: {
        visibility: 'private',
        ownerId: { toString: () => 'owner-1' },
        municipalityName: 'Cajidiocan',
    },
};

describe('GridFS file authorization', () => {
    test('allows public media without authentication', async () => {
        await expect(canReadFile({ metadata: { visibility: 'public' } }, null)).resolves.toBe(true);
    });

    test('denies private identity media without authentication', async () => {
        await expect(canReadFile(privateFile, null)).resolves.toBe(false);
    });

    test('allows the file owner but not a retired global administrator role', async () => {
        await expect(canReadFile(privateFile, { _id: 'owner-1', role: 'reporter' })).resolves.toBe(true);
        await expect(canReadFile(privateFile, { _id: 'legacy-admin-1', role: 'admin' })).resolves.toBe(false);
    });

    test('limits municipal administrators to their municipality', async () => {
        await expect(canReadFile(privateFile, {
            _id: 'municipal-admin-1',
            role: 'municipal_admin',
            assignedMunicipality: 'Cajidiocan',
        })).resolves.toBe(true);
        await expect(canReadFile(privateFile, {
            _id: 'municipal-admin-2',
            role: 'municipal_admin',
            assignedMunicipality: 'Magdiwang',
        })).resolves.toBe(false);
    });

    test('does not grant responders access to private identity media', async () => {
        await expect(canReadFile(privateFile, {
            _id: 'responder-1',
            role: 'responder',
            assignedMunicipality: 'Cajidiocan',
        })).resolves.toBe(false);
    });

    test('allows eligible in-scope responders to read report evidence', async () => {
        const file = {
            metadata: {
                visibility: 'private',
                category: 'report_evidence',
                resourceId: 'report-1',
                ownerId: 'reporter-1',
            },
        };
        const findReportById = jest.fn().mockResolvedValue({
            _id: 'report-1',
            reporter: 'reporter-1',
            municipalityName: 'Cajidiocan',
            status: 'verified',
            responders: [],
        });

        await expect(canReadFile(file, {
            _id: 'responder-1',
            role: 'responder',
            assignedMunicipality: 'Cajidiocan',
        }, { findReportById })).resolves.toBe(true);
        expect(findReportById).toHaveBeenCalledWith('report-1');
    });

    test('denies report evidence when the responder is out of scope', async () => {
        const file = {
            metadata: {
                visibility: 'private',
                category: 'report_evidence',
                resourceId: 'report-1',
            },
        };
        const findReportById = jest.fn().mockResolvedValue({
            _id: 'report-1',
            reporter: 'reporter-1',
            municipalityName: 'Cajidiocan',
            status: 'verified',
            responders: [],
        });

        await expect(canReadFile(file, {
            _id: 'responder-1',
            role: 'responder',
            assignedMunicipality: 'Magdiwang',
        }, { findReportById })).resolves.toBe(false);
    });
});

describe('GridFS URL utilities', () => {
    test('sanitizes unsafe filenames', () => {
        expect(sanitizeFilename('../identity\r\ncard.pdf')).toBe('identity_card.pdf');
    });

    test('extracts only valid GridFS ids from delivery URLs', () => {
        const id = '507f1f77bcf86cd799439011';
        expect(parseGridFsFileId(`/api/files/${id}/photo.jpg`)?.toString()).toBe(id);
        expect(parseGridFsFileId('/api/files/not-an-id/photo.jpg')).toBeNull();
    });
});

describe('upload content validation', () => {
    test('accepts a file whose binary signature matches its MIME type', async () => {
        const req = {
            file: {
                originalname: 'photo.png',
                mimetype: 'image/png',
                buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            },
        };
        const next = jest.fn();
        await validateUploadContent(req, {}, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    test('rejects MIME spoofing before database storage', async () => {
        const req = {
            files: [{
                originalname: 'fake.jpg',
                mimetype: 'image/jpeg',
                buffer: Buffer.from('not an image'),
            }],
        };
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis(),
        };
        const next = jest.fn();
        await validateUploadContent(req, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
    });

    test('reads and accepts safe dimensions for identity images', async () => {
        const buffer = Buffer.alloc(24);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
        buffer.writeUInt32BE(1200, 16);
        buffer.writeUInt32BE(750, 20);
        const file = { fieldname: 'idDocument', originalname: 'id.png', mimetype: 'image/png', buffer };
        expect(readImageDimensions(file)).toEqual({ width: 1200, height: 750 });

        const next = jest.fn();
        await validateUploadContent({ files: { idDocument: [file] } }, {}, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    test('rejects identity images with unreadable or unsafe dimensions', async () => {
        const buffer = Buffer.alloc(24);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer);
        buffer.writeUInt32BE(200, 16);
        buffer.writeUInt32BE(120, 20);
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis(),
        };
        const next = jest.fn();

        await validateUploadContent({ files: { idDocument: [{
            fieldname: 'idDocument',
            originalname: 'tiny.png',
            mimetype: 'image/png',
            buffer,
        }] } }, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/480 × 300/) }));
    });
});

describe('P2-11 disk-backed evidence uploads', () => {
    const writeTempJpeg = async () => {
        const tmp = path.join(os.tmpdir(), `p211-test-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
        // Minimal JPEG header: SOI + APP0 marker is enough for the signature check.
        await fs.writeFile(tmp, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));
        return tmp;
    };

    test('readUploadBuffer reads disk-backed files (no buffer)', async () => {
        const tmp = await writeTempJpeg();
        try {
            const buffer = await readUploadBuffer({ path: tmp, originalname: 'p.jpg', mimetype: 'image/jpeg' });
            expect(buffer[0]).toBe(0xff);
            expect(buffer[1]).toBe(0xd8);
        } finally {
            await fs.unlink(tmp).catch(() => {});
        }
    });

    test('validateUploadContent accepts a disk-backed file whose signature matches', async () => {
        const tmp = await writeTempJpeg();
        const files = [{ path: tmp, originalname: 'p.jpg', mimetype: 'image/jpeg' }];
        try {
            const next = jest.fn();
            await validateUploadContent({ files }, {}, next);
            expect(next).toHaveBeenCalledTimes(1);
        } finally {
            await cleanupTempUploadFiles(files);
        }
    });

    test('cleanupTempUploadFiles removes disk temp files and ignores memory files', async () => {
        const tmp = await writeTempJpeg();
        await cleanupTempUploadFiles([
            { path: tmp, originalname: 'p.jpg' },
            { buffer: Buffer.from([1, 2, 3]), originalname: 'mem.jpg' },
        ]);
        await expect(fs.access(tmp)).rejects.toThrow();
    });

    test('readUploadBuffer rejects a file with neither buffer nor path', async () => {
        await expect(readUploadBuffer({ originalname: 'empty.jpg' })).rejects.toThrow('no readable content');
    });
});

describe('resolution photo file authorization', () => {
    // Resolution photos are public proof of resolution: readable by
    // everyone, including unauthenticated guests, with no report lookup.
    const resolutionFile = {
        metadata: {
            visibility: 'private',
            category: 'resolution',
            resourceId: 'report-1',
            ownerId: 'uploader-responder',
            municipalityName: 'Cajidiocan',
        },
    };

    test("the report's reporter can read resolution photos", async () => {
        const find = jest.fn();
        await expect(canReadFile(resolutionFile, {
            _id: 'reporter-1',
            role: 'reporter',
        }, { findReportById: find })).resolves.toBe(true);
        expect(find).not.toHaveBeenCalled();
    });

    test('an assigned responder who did not upload can read resolution photos', async () => {
        await expect(canReadFile(resolutionFile, {
            _id: 'assigned-responder-2',
            role: 'responder',
            assignedMunicipality: 'Cajidiocan',
        }, { findReportById: jest.fn() })).resolves.toBe(true);
    });

    test('a same-municipality municipal admin can read resolution photos', async () => {
        await expect(canReadFile(resolutionFile, {
            _id: 'municipal-admin-1',
            role: 'municipal_admin',
            assignedMunicipality: 'Cajidiocan',
        }, { findReportById: jest.fn() })).resolves.toBe(true);
    });

    test('the uploading responder can read their own resolution photos', async () => {
        await expect(canReadFile(resolutionFile, {
            _id: 'uploader-responder',
            role: 'responder',
            assignedMunicipality: 'Cajidiocan',
        }, { findReportById: jest.fn() })).resolves.toBe(true);
    });

    test('a cross-municipality municipal admin can read resolution photos', async () => {
        await expect(canReadFile(resolutionFile, {
            _id: 'municipal-admin-2',
            role: 'municipal_admin',
            assignedMunicipality: 'Magdiwang',
        }, { findReportById: jest.fn() })).resolves.toBe(true);
    });

    test('another reporter can read resolution photos', async () => {
        await expect(canReadFile(resolutionFile, {
            _id: 'reporter-2',
            role: 'reporter',
        }, { findReportById: jest.fn() })).resolves.toBe(true);
    });

    test('anonymous requests can read resolution photos', async () => {
        const find = jest.fn();
        await expect(canReadFile(resolutionFile, null, { findReportById: find })).resolves.toBe(true);
        expect(find).not.toHaveBeenCalled();
    });

    test('a missing report does not deny access — resolution photos are public', async () => {
        const find = jest.fn().mockResolvedValue(null);
        await expect(canReadFile(resolutionFile, {
            _id: 'reporter-1',
            role: 'reporter',
        }, { findReportById: find })).resolves.toBe(true);
        expect(find).not.toHaveBeenCalled();
    });
});

describe('resolution photo public access — evidence stays gated', () => {
    test('still denies guests report evidence', async () => {
        const file = {
            metadata: {
                visibility: 'private',
                category: 'report_evidence',
                resourceId: 'report-1',
            },
        };
        const findReportById = jest.fn().mockResolvedValue({
            _id: 'report-1',
            reporter: 'reporter-1',
            municipalityName: 'Cajidiocan',
            status: 'verified',
            responders: [],
        });

        await expect(canReadFile(file, null, { findReportById })).resolves.toBe(false);
        // Guests are denied before any report lookup happens.
        expect(findReportById).not.toHaveBeenCalled();
    });
});
