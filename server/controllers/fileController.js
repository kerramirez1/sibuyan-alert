import mongoose from 'mongoose';
import { findGridFsFile, getGridFsBucket, sanitizeFilename } from '../services/gridFsService.js';
import Report from '../models/Report.js';
import { canReviewIncomingVideo, canViewReportEvidence, getEntityId } from '../utils/reportAccess.js';

export const canReadFile = async (file, user, { findReportById = Report.findById.bind(Report) } = {}) => {
    const isVideo = file.metadata?.category === 'report_evidence_video';
    if (isVideo && (!user || user.role === 'ordinary')) return false;
    if (!isVideo && file.metadata?.visibility !== 'private') return true;

    // Public proof of resolution — readable by everyone, including
    // unauthenticated guests. Placed before the user check because the
    // result does not depend on who is asking.
    if (file.metadata?.category === 'resolution') return true;

    if (!user) return false;
    const ownerId = getEntityId(file.metadata?.ownerId);
    const userId = getEntityId(user);
    if (ownerId && userId && ownerId === userId) return true;

    if (isVideo || file.metadata?.category === 'report_evidence') {
        const reportId = getEntityId(file.metadata?.resourceId);
        if (!reportId) return false;

        const report = await findReportById(reportId);
        return canViewReportEvidence(user, report) || (isVideo && canReviewIncomingVideo(user, report));
    }

    return user.role === 'municipal_admin'
        && Boolean(user.assignedMunicipality)
        && user.assignedMunicipality === file.metadata?.municipalityName;
};

const encodeDispositionFilename = (filename) =>
    encodeURIComponent(filename).replace(/['()*]/g, (character) =>
        `%${character.charCodeAt(0).toString(16).toUpperCase()}`
    );

// HTTP's last byte is inclusive. GridFS uses an exclusive end.
const parseVideoRange = (header, length) => {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
    if (!match || (!match[1] && !match[2])) return null;
    const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(length, Number(match[2]) + 1) : length;
    if (start >= end || start >= length) return null;
    return { start, end };
};

export const streamFile = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        const file = await findGridFsFile(req.params.id);
        if (!file) {
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        if (!await canReadFile(file, req.user)) {
            return res.status(req.user ? 403 : 401).json({
                success: false,
                message: req.user ? 'Not authorized to access this file' : 'Authentication required',
            });
        }

        const mimeType = file.metadata?.mimeType || file.contentType || 'application/octet-stream';
        const filename = sanitizeFilename(file.metadata?.originalName || file.filename);
        const isPrivate = file.metadata?.visibility === 'private' || file.metadata?.category === 'report_evidence_video';
        const etag = `"${file._id}-${file.length}"`;

        res.set({
            'Content-Type': mimeType,
            'Content-Length': file.length,
            'Content-Disposition': `inline; filename="${filename}"; filename*=UTF-8''${encodeDispositionFilename(filename)}`,
            'Cache-Control': isPrivate ? 'private, no-store' : 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
            ETag: etag,
        });

        const video = mimeType.startsWith('video/');
        if (video) res.set('Accept-Ranges', 'bytes');
        if (req.headers['if-none-match'] === etag) {
            return res.status(304).end();
        }

        let range;
        if (video && req.headers.range && (!req.headers['if-range'] || req.headers['if-range'] === etag)) {
            range = parseVideoRange(req.headers.range, file.length);
            if (!range) {
                return res.status(416).set({
                    'Content-Range': `bytes */${file.length}`,
                    'Content-Length': 0,
                }).end();
            }
            res.status(206).set({
                'Content-Range': `bytes ${range.start}-${range.end - 1}/${file.length}`,
                'Content-Length': range.end - range.start,
            });
        }
        const bucket = getGridFsBucket();
        const downloadStream = range ? bucket.openDownloadStream(file._id, range) : bucket.openDownloadStream(file._id);
        if (video) res.once('close', () => downloadStream.destroy());
        downloadStream.once('error', (error) => {
            console.error('GridFS stream error:', error);
            if (!res.headersSent) {
                res.status(500).json({ success: false, message: 'Failed to read file' });
            } else {
                res.destroy(error);
            }
        });
        downloadStream.pipe(res);
    } catch (error) {
        console.error('File delivery error:', error);
        if (!res.headersSent) {
            if (error?.message === 'MongoDB is not connected') {
                return res.status(503).json({ success: false, code: 'STORAGE_UNAVAILABLE', message: 'Storage temporarily unavailable. Please retry.' });
            }
            res.status(500).json({ success: false, message: 'Failed to read file' });
        }
    }
};
