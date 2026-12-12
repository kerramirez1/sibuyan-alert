import mongoose from 'mongoose';
import { getGridFsBucket } from './gridFsService.js';

/**
 * GridFS orphan sweeper (P2-7).
 *
 * Evidence uploads can orphan GridFS files: the file lands in the bucket but
 * the report write fails afterwards (or the report is later deleted without
 * its files). This job deletes files whose metadata.resourceId no longer
 * matches any Report, and logs the counts.
 *
 * Follows the same background-task pattern as the dispatch escalation
 * sweeper: an unref'd interval, a stop function, and skip-on-overlap so a
 * slow database never stacks sweeps.
 */

const ORPHAN_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000; // daily

// F2: age grace. GridFS files land BEFORE Report.create() in createReport,
// so a sweep running in that window must never delete a just-uploaded photo.
// Only files older than this are eligible for deletion.
const ORPHAN_AGE_GRACE_MS = 60 * 60 * 1000; // 1 hour

const isOldEnoughToDelete = (file) => {
    const uploadedAt = file?.metadata?.uploadedAt;
    // Absent or unparsable timestamp: fail safe, skip the file.
    if (!uploadedAt) return false;
    const ts = new Date(uploadedAt).getTime();
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts > ORPHAN_AGE_GRACE_MS;
};

const toObjectIdOrNull = (value) => {
    if (value instanceof mongoose.Types.ObjectId) return value;
    if (typeof value === 'string' && mongoose.isValidObjectId(value)) {
        return new mongoose.Types.ObjectId(value);
    }
    return null;
};

export const sweepGridFsOrphans = async () => {
    const bucket = getGridFsBucket();

    const files = await bucket
        .find(
            { 'metadata.resourceId': { $ne: null } },
            { projection: { 'metadata.resourceId': 1, 'metadata.category': 1, 'metadata.uploadedAt': 1 } }
        )
        .toArray();

    const resourceIds = [];
    const seen = new Set();
    for (const file of files) {
        const resourceId = toObjectIdOrNull(file?.metadata?.resourceId);
        if (!resourceId) continue;
        const key = String(resourceId);
        if (!seen.has(key)) {
            seen.add(key);
            resourceIds.push(resourceId);
        }
    }

    if (resourceIds.length === 0) {
        return { checked: 0, deleted: 0 };
    }

    const Report = mongoose.model('Report');
    const existing = await Report.find({ _id: { $in: resourceIds } })
        .select('_id evidenceVideo.url')
        .lean();
    const existingUrls = new Map(existing.map(report => [String(report._id), report.evidenceVideo?.url]));

    let deleted = 0;
    for (const orphan of files) {
        const id = toObjectIdOrNull(orphan.metadata?.resourceId);
        if (!id) continue;
        if (existingUrls.has(String(id))) {
            if (orphan.metadata.category !== 'report_evidence_video') continue;
            if (existingUrls.get(String(id))?.includes(`/api/files/${orphan._id}/`)) continue;
        }
        // F2: never delete a file still inside the in-flight-upload grace
        // window (or one with no usable timestamp).
        if (!isOldEnoughToDelete(orphan)) continue;
        try {
            await bucket.delete(orphan._id);
            deleted += 1;
        } catch (error) {
            console.warn(
                `GridFS orphan sweep: failed to delete ${orphan._id}:`,
                error?.message || error
            );
        }
    }

    return { checked: resourceIds.length, deleted };
};

export const startGridFsOrphanSweeper = ({ intervalMs } = {}) => {
    const period = Number.isFinite(intervalMs) && intervalMs > 0
        ? intervalMs
        : ORPHAN_SWEEP_INTERVAL_MS;
    let sweepInFlight = false;

    const runSweep = async () => {
        // Skip rather than queue: a slow database must not build a backlog of
        // overlapping sweeps.
        if (sweepInFlight) return;
        sweepInFlight = true;
        try {
            const { checked, deleted } = await sweepGridFsOrphans();
            console.log(
                `🧹 GridFS orphan sweep: checked ${checked} referenced reports, deleted ${deleted} orphan files`
            );
        } catch (error) {
            console.error('GridFS orphan sweep failed:', error?.message || error);
        } finally {
            sweepInFlight = false;
        }
    };

    // Sweep once at startup (dynos restart often; a pure 24h interval might
    // otherwise never fire), then on the daily cadence.
    runSweep();
    const timer = setInterval(runSweep, period);

    // Never hold the process open on account of a background sweep.
    timer.unref?.();

    console.log('🧹 GridFS orphan sweeper started (daily)');

    return () => clearInterval(timer);
};

export default { sweepGridFsOrphans, startGridFsOrphanSweeper };
