import { hasOfficialCasualties, toSerializableCount } from './casualtyCounts.js';
import { getReportIncidentTypeLabel } from './incidentTypeLabel.js';
import { getRespondingAgencies } from './reportAgencies.js';

const getDocumentValue = (document, key) => document?.[key];

const getEntityId = (entity) => {
    if (!entity) return '';
    const id = entity._id ?? entity.id ?? entity;
    return id?.toString?.() || String(id);
};

const CURRENT_REDACTION_VERSION = '3.4';
const CURRENT_DETECTOR_VERSION = 'picojs-facefinder-2.3';

const buildRedactedPreviewUrl = (reportId, index, redactionVersion = CURRENT_REDACTION_VERSION) => (
    `/api/reports/${reportId}/evidence/${index}/preview?rv=${encodeURIComponent(
        redactionVersion === CURRENT_REDACTION_VERSION ? redactionVersion : CURRENT_REDACTION_VERSION
    )}`
);

const getPublicMunicipality = (municipality) => {
    if (!municipality || typeof municipality !== 'object') return undefined;
    const value = {};
    if (municipality.name) value.name = municipality.name;
    if (municipality.code) value.code = municipality.code;
    return Object.keys(value).length ? value : undefined;
};

const getPhysicalMunicipalityName = (report) => (
    getDocumentValue(report, 'physicalMunicipalityName')
    || getDocumentValue(report, 'originalMunicipalityName')
    || (Array.isArray(report?.transferHistory) ? report.transferHistory[0]?.fromMunicipalityName : '')
    || getDocumentValue(report, 'municipalityName')
    || report?.municipality?.name
    || ''
);

const EVIDENCE_PENDING_WINDOW_MS = 30 * 60 * 1000;

/**
 * Classifies the pending-evidence state for the UI.
 *
 * 'uploading' is a claim about the reporter's link, so it is only made while
 * evidence is still moving. Once the window passes without activity the
 * honest answer is 'incomplete' — the photos may never arrive, because the
 * reporter can close the app after phase 1.
 */
const describeEvidenceUpload = (report, receivedCount) => {
    const expected = Math.max(0, Math.min(5, Number(report?.evidenceExpected) || 0));
    const pending = Math.max(0, expected - receivedCount);
    if (pending === 0) return { expected, pending: 0, uploadStatus: 'complete' };

    const lastActivity = report?.evidenceLastActivityAt
        ? new Date(report.evidenceLastActivityAt).getTime()
        : NaN;
    const isRecent = Number.isFinite(lastActivity)
        && (Date.now() - lastActivity) < EVIDENCE_PENDING_WINDOW_MS;

    return { expected, pending, uploadStatus: isRecent ? 'uploading' : 'incomplete' };
};

/**
 * Builds normalized evidence descriptor based strictly on server authorization.
 */
export const buildReportEvidenceObject = (report, { isOwner = false, isOperational = false } = {}) => {
    const rawImages = Array.isArray(report?.images) ? report.images : [];
    const count = rawImages.length;
    const reportId = getEntityId(report?._id || report?.id);

    if (count === 0) {
        return {
            evidenceCount: 0,
            count: 0,
            viewerAccess: 'none',
            accessLevel: 'none',
            items: [],
            ...describeEvidenceUpload(report, count),
        };
    }

    if (isOwner || isOperational) {
        return {
            evidenceCount: count,
            count,
            viewerAccess: 'original',
            accessLevel: 'original',
            items: rawImages.map((source, index) => ({
                id: String(index),
                index,
                redactedPreviewUrl: buildRedactedPreviewUrl(reportId, index),
                previewUrl: source,
                originalUrl: source,
                accessLevel: 'original',
                alt: `Incident evidence photo ${index + 1}`,
                redactionType: 'none',
                detectionStatus: 'no_faces_detected',
                isOwner,
            })),
            ...describeEvidenceUpload(report, count),
        };
    }

    return {
        evidenceCount: count,
        count,
        viewerAccess: 'redacted',
        accessLevel: 'redacted',
        items: rawImages.map((_, index) => {
            const evidenceMetadata = Array.isArray(report?.evidenceMetadata) ? report.evidenceMetadata : [];
            const meta = evidenceMetadata.find((m) => Number(m?.index) === index) || evidenceMetadata[index];
            const metadataIsCurrent = meta?.redactionVersion === CURRENT_REDACTION_VERSION
                && meta?.detectorVersion === CURRENT_DETECTOR_VERSION;
            const detectionStatus = metadataIsCurrent ? (meta?.detectionStatus || 'processing') : 'processing';
            const redactionType = metadataIsCurrent
                ? (meta?.redactionType || (detectionStatus === 'no_faces_detected' ? 'none' : 'privacy_preview'))
                : 'privacy_preview';

            let alt = `Incident evidence photo ${index + 1}`;
            if (detectionStatus === 'faces_detected') {
                alt = `Incident evidence photo ${index + 1}, faces blurred for privacy`;
            } else if (
                detectionStatus === 'detector_failed'
                || detectionStatus === 'derivative_failed'
                || detectionStatus === 'invalid_image'
                || redactionType === 'fallback_blur'
                || redactionType === 'svg_fallback'
            ) {
                alt = `Incident evidence photo ${index + 1}, privacy-safe preview`;
            }

            return {
                id: String(index),
                index,
                redactedPreviewUrl: buildRedactedPreviewUrl(reportId, index, meta?.redactionVersion),
                previewUrl: buildRedactedPreviewUrl(reportId, index, meta?.redactionVersion),
                accessLevel: 'redacted',
                alt,
                redactionType: 'public_soft_blur',
                detectionStatus,
                redactionVersion: metadataIsCurrent ? meta.redactionVersion : CURRENT_REDACTION_VERSION,
                detectorVersion: metadataIsCurrent ? meta.detectorVersion : CURRENT_DETECTOR_VERSION,
            };
        }),
        ...describeEvidenceUpload(report, count),
    };


};

/**
 * Build the only report representation allowed on public feeds.
 * The allowlist is intentional: new private model fields do not become public
 * automatically when the Report schema evolves.
 */
export const toPublicReport = (report, { viewerId, isOperational = false } = {}) => {
    const reporterId = getEntityId(getDocumentValue(report, 'reporter'));
    const currentViewerId = getEntityId(viewerId);
    const isOwner = Boolean(currentViewerId && reporterId && currentViewerId === reporterId);
    const municipality = getPublicMunicipality(getDocumentValue(report, 'municipality'));
    const casualties = getDocumentValue(report, 'casualties') || {};
    const officialCasualtiesRecorded = hasOfficialCasualties(report);
    const evidence = buildReportEvidenceObject(report, { isOwner, isOperational });

    const publicReport = {
        _id: getEntityId(getDocumentValue(report, '_id')),
        incidentCategory: getDocumentValue(report, 'incidentCategory'),
        incidentType: getDocumentValue(report, 'incidentType'),
        // The label is resolved here so every client shows the same words.
        // An 'other' report reads "Other — <detail>" only for the owner and
        // staff; everyone else gets "Other incident" and never the detail.
        incidentTypeLabel: getReportIncidentTypeLabel(report, { publicView: !(isOwner || isOperational) }),
        ...(isOwner || isOperational
            ? { incidentCategoryDetail: getDocumentValue(report, 'incidentCategoryDetail') || '' }
            : {}),
        title: getDocumentValue(report, 'title'),
        description: getDocumentValue(report, 'description') || '',
        address: getDocumentValue(report, 'address'),
        barangay: getDocumentValue(report, 'barangay'),
        municipalityName: getDocumentValue(report, 'municipalityName'),
        // Where the incident physically happened, snapshotted at intake.
        // `municipalityName` is rewritten by a transfer to the handling office,
        // so without this a public viewer of a transferred incident sees the
        // receiving municipality rather than the one where it occurred.
        // Deliberately the name only: the transfer trail itself stays
        // operational, so inter-office coordination history is not published.
        originalMunicipalityName: getDocumentValue(report, 'originalMunicipalityName'),
        physicalMunicipalityName: getPhysicalMunicipalityName(report),
        coordinates: getDocumentValue(report, 'coordinates'),
        incidentTime: getDocumentValue(report, 'incidentTime'),
        status: getDocumentValue(report, 'status'),
        severity: getDocumentValue(report, 'severity'),
        casualties: officialCasualtiesRecorded
            ? {
                injured: toSerializableCount(casualties.injured),
                fatalities: toSerializableCount(casualties.fatalities),
                missing: toSerializableCount(casualties.missing),
                recordedAt: casualties.recordedAt,
            }
            : {
                injured: toSerializableCount(casualties.injured),
                // Pre-resolution and legacy unverified counts never expose
                // fatality or missing figures on public surfaces.
                fatalities: null,
                missing: null,
                recordedAt: null,
            },
        respondingAgencies: getRespondingAgencies(report),
        verifiedAt: getDocumentValue(report, 'verifiedAt'),
        respondedAt: getDocumentValue(report, 'respondedAt'),
        resolvedAt: getDocumentValue(report, 'resolvedAt'),
        createdAt: getDocumentValue(report, 'createdAt'),
        updatedAt: getDocumentValue(report, 'updatedAt'),
        isOwnedByCurrentUser: isOwner,
        evidence,
        evidenceCount: evidence.evidenceCount,
    };

    if (isOwner || isOperational) {
        publicReport.images = Array.isArray(report?.images) ? report.images : [];
    }
    // Resolution photos are public proof of resolution: visible to every
    // viewer, including guests, unblurred.
    publicReport.resolutionImages = Array.isArray(report?.resolutionImages) ? report.resolutionImages : [];

    if (municipality) publicReport.municipality = municipality;
    return publicReport;
};

export default toPublicReport;
