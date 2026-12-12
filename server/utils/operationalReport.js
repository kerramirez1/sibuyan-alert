import { getEntityId } from './reportAccess.js';
import { resolveDispatchPolicy } from '../config/dispatchPolicy.js';
import { getReportIncidentTypeLabel } from './incidentTypeLabel.js';
import { buildReportEvidenceObject } from './publicReport.js';
import { toSerializableCount } from './casualtyCounts.js';
import { getRespondingAgencies } from './reportAgencies.js';

const toPlainObject = (value) => (
    typeof value?.toObject === 'function' ? value.toObject({ virtuals: false }) : value || {}
);

const pickPerson = (person, { includeEmail = false } = {}) => {
    const value = toPlainObject(person);
    if (!value || (!value.name && !value._id)) return null;

    return {
        id: getEntityId(value),
        name: value.name || 'Unknown user',
        ...(includeEmail && value.email ? { email: value.email } : {}),
        ...(value.agency ? { agency: value.agency } : {}),
        ...(value.assignedMunicipality ? { assignedMunicipality: value.assignedMunicipality } : {}),
        ...(typeof value.isVerified === 'boolean' ? { isVerified: value.isVerified } : {}),
    };
};

const pickRecordedBy = (person) => {
    if (!person) return null;
    const picked = pickPerson(person);
    if (picked) return picked;
    const id = getEntityId(person);
    return id ? { id } : null;
};

const pickResponder = (entry) => {
    const value = toPlainObject(entry);
    return {
        id: getEntityId(value),
        user: pickPerson(value.user),
        unitName: value.unitName || '',
        unitType: value.unitType || '',
        respondedAt: value.respondedAt || null,
        notes: value.notes || '',
    };
};

const resolveTransferDecision = (value, source) => {
    if (!value?.decision) return 'approved';
    if (
        value.decision === 'pending'
        && (
            Boolean(value.acknowledgedAt)
            || Boolean(value.decidedAt)
            || (Boolean(value.toMunicipalityName) && value.toMunicipalityName === source?.municipalityName)
        )
    ) {
        return 'approved';
    }
    return value.decision;
};

const pickTransfer = (entry, includeAdministrative, source) => {
    const value = toPlainObject(entry);
    return {
        id: getEntityId(value),
        fromMunicipalityName: value.fromMunicipalityName || '',
        toMunicipalityName: value.toMunicipalityName || '',
        transferredAt: value.transferredAt || null,
        decision: resolveTransferDecision(value, source),
        decidedAt: value.decidedAt || null,
        decidedBy: pickPerson(value.decidedBy),
        acknowledgedAt: value.acknowledgedAt || null,
        transferredBy: pickPerson(value.transferredBy),
        acknowledgedBy: pickPerson(value.acknowledgedBy),
        ...(includeAdministrative ? { reason: value.reason || '', decisionReason: value.decisionReason || '' } : {}),
    };
};

const pickUpdate = (entry) => {
    const value = toPlainObject(entry);
    return {
        id: getEntityId(value),
        author: pickPerson(value.author),
        authorRole: value.authorRole || '',
        message: value.message || '',
        tag: value.tag || 'general',
        createdAt: value.createdAt || null,
    };
};

const getTransferEntries = (source) => (
    Array.isArray(source?.transferHistory) ? source.transferHistory : []
);

const getPhysicalMunicipalityName = (source) => (
    source?.physicalMunicipalityName
    || source?.originalMunicipalityName
    || getTransferEntries(source)[0]?.fromMunicipalityName
    || source?.municipalityName
    || source?.municipality?.name
    || ''
);

/**
 * Dispatch acknowledgement state.
 *
 * Surfaced so an administrator can see that a verified incident has gone
 * unacknowledged, instead of having to infer it from an empty responder list.
 * `unacknowledged` is the single flag the UI needs to raise the alarm.
 */
const pickDispatch = (source) => {
    const value = toPlainObject(source?.dispatch);
    return {
        alertedAt: value.alertedAt || null,
        ackDeadlineAt: value.ackDeadlineAt || null,
        acknowledgedAt: value.acknowledgedAt || null,
        acknowledgedBy: pickPerson(value.acknowledgedBy),
        escalationCount: Number(value.escalationCount) || 0,
        lastEscalatedAt: value.lastEscalatedAt || null,
        unacknowledged: !value.acknowledgedAt
            && Boolean(value.alertedAt)
            && source?.status === 'verified',
    };
};

const buildCore = (source, includeVideo) => ({
    _id: getEntityId(source),
    incidentCategory: source.incidentCategory,
    incidentType: source.incidentType || source.accidentType,
    // Staff see the reporter's own words for an 'other' report, both as
    // the raw detail and inside the resolved label.
    incidentCategoryDetail: source.incidentCategoryDetail || '',
    incidentTypeLabel: getReportIncidentTypeLabel(source),
    title: source.title,
    description: source.description || '',
    address: source.address,
    barangay: source.barangay,
    barangayPsgcCode: source.barangayPsgcCode,
    locationConfidence: source.locationConfidence,
    coordinates: source.coordinates,
    locationCapture: source.locationCapture,
    municipality: source.municipality && typeof source.municipality === 'object'
        ? { id: getEntityId(source.municipality), name: source.municipality.name, code: source.municipality.code }
        : undefined,
    municipalityName: source.municipalityName,
    originalMunicipalityName: source.originalMunicipalityName,
    physicalMunicipalityName: getPhysicalMunicipalityName(source),
    incidentTime: source.incidentTime || source.accidentTime,
    reportedAt: source.reportedAt,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    status: source.status,
    severity: source.severity,
    priority: source.priority,
    viewCount: Number(source.viewCount) || 0,
    // null means "not recorded" and must stay distinct from 0 ("none").
    // Shared with the public serializer so both feeds agree.
    casualties: {
        injured: toSerializableCount(source.casualties?.injured),
        fatalities: toSerializableCount(source.casualties?.fatalities),
        missing: toSerializableCount(source.casualties?.missing),
        recordedBy: pickRecordedBy(source.casualties?.recordedBy),
        recordedAt: source.casualties?.recordedAt || null,
    },
    possibleFatalitiesObserved: Boolean(source.possibleFatalitiesObserved),
    verifiedAt: source.verifiedAt,
    respondedAt: source.respondedAt,
    resolvedAt: source.resolvedAt,
    // Self-dispatch (responding before verification). The marker is the raw
    // fact; selfDispatchOpensAt is computed here, from the server policy, so
    // the client never hardcodes the waiting window: for a pending report it
    // is the moment a no-casualty report becomes respondable while still
    // unverified. Reports that already have casualties never wait, which the
    // client derives from the casualty counts themselves.
    preVerificationResponseAt: source.preVerificationResponseAt || null,
    selfDispatchOpensAt: source.status === 'pending' && source.createdAt
        ? new Date(new Date(source.createdAt).getTime() + resolveDispatchPolicy().preVerificationWindowMs).toISOString()
        : null,
    // Closed as false information at resolve time. Operational payloads
    // carry it (badge + analytics derivation on the client); the public
    // serializer does not.
    isFalseInformation: source.isFalseInformation === true,
    dispatch: pickDispatch(source),
    ...(includeVideo ? {
        evidenceVideo: source.evidenceVideo ?? null,
        videoExpected: Boolean(source.videoExpected),
        videoPending: Boolean(source.videoExpected && !source.evidenceVideo?.url && !['resolved', 'rejected'].includes(source.status)),
    } : {}),
});

export const toOperationalReportSummary = (report, { includeVideo = true } = {}) => {
    const source = toPlainObject(report);
    const evidence = buildReportEvidenceObject(source, { isOperational: true });
    return {
        ...buildCore(source, includeVideo),
        reporter: pickPerson(source.reporter),
        respondedBy: pickPerson(source.respondedBy),
        resolvedBy: pickPerson(source.resolvedBy),
        responderAgency: source.responderAgency || null,
        // Full multi-unit set. Without this the operational feed fell back to
        // `responderAgency`, which describes only the first unit.
        respondingAgencies: getRespondingAgencies(source),
        responders: (source.responders || []).map(pickResponder),
        evidence,
        evidenceCount: evidence.evidenceCount,
        resolutionImages: Array.isArray(source.resolutionImages) ? source.resolutionImages : [],
        updateCount: Array.isArray(source.reportUpdates) ? source.reportUpdates.length : 0,
        transferCount: Array.isArray(source.transferHistory) ? source.transferHistory.length : 0,
        // Names-only transfer trail (no reasons, actors, or transfer timestamps)
        // so queue rows can show provenance and gate origin-only actions. The
        // exception is the decision state and timestamp: this projection is the
        // only shape the queue and the map receive, and without those fields
        // they could not distinguish pending transfer requests from approved
        // transfers. Actor identity and reasons stay in `toOperationalReport`.
        transferTrail: (source.transferHistory || []).map((entry) => {
            const value = toPlainObject(entry);
            return {
                fromMunicipalityName: value.fromMunicipalityName || '',
                toMunicipalityName: value.toMunicipalityName || '',
                decision: resolveTransferDecision(value, source),
                decidedAt: value.decidedAt || null,
                acknowledgedAt: value.acknowledgedAt || null,
            };
        }),
        detailAccess: 'operational',
        detailCompleteness: 'summary',
    };
};

export const toOperationalReport = (
    report,
    { includeReporterContact = false, includeAdministrative = false, includeVideo = true } = {},
) => {
    const source = toPlainObject(report);
    const evidence = buildReportEvidenceObject(source, { isOperational: true });
    return {
        ...buildCore(source, includeVideo),
        reporter: pickPerson(source.reporter, { includeEmail: includeReporterContact }),
        images: Array.isArray(source.images) ? source.images : [],
        resolutionImages: Array.isArray(source.resolutionImages) ? source.resolutionImages : [],
        evidence,
        evidenceCount: evidence.evidenceCount,
        verifiedBy: pickPerson(source.verifiedBy),
        respondedBy: pickPerson(source.respondedBy),
        resolvedBy: pickPerson(source.resolvedBy),
        responderAgency: source.responderAgency || null,
        // Full multi-unit set. Without this the operational feed fell back to
        // `responderAgency`, which describes only the first unit.
        respondingAgencies: getRespondingAgencies(source),
        responders: (source.responders || []).map(pickResponder),
        reportUpdates: (source.reportUpdates || []).map(pickUpdate),
        transferHistory: (source.transferHistory || [])
            .map((entry) => pickTransfer(entry, includeAdministrative, source)),
        resolutionNotes: source.resolutionNotes || '',
        ...(includeAdministrative ? { rejectionReason: source.rejectionReason || '' } : {}),
        detailAccess: 'operational',
        detailCompleteness: 'full',
    };
};

export default { toOperationalReport, toOperationalReportSummary };

