import { getIncidentTypeLabel, getReportIncidentTypeLabel } from '../config/incidentTypes';

export const formatIncidentLabel = (value, fallback = 'Incident', report = null) => {
    // An 'other' report is labelled by its category and detail, not by the
    // bare type value: the type alone would read as the accident category's
    // "Other road incident", which is a different thing.
    if (report?.incidentCategory === 'other') {
        return getReportIncidentTypeLabel(report, fallback);
    }
    if (!value || typeof value !== 'string') return fallback;
    return getIncidentTypeLabel(value, fallback);
};

export const POSSIBLE_FATALITIES_WARNING_TEXT = 'Possible fatalities reported — confirm on scene.';

/**
 * True only when the report carries official responder-recorded casualties
 * recorded at resolution. Public payloads carry `recordedAt`; operational
 * payloads carry both `recordedAt` and `recordedBy`.
 */
export const hasOfficialCasualties = (report) => Boolean(
    report?.status === 'resolved'
    && (report?.casualties?.recordedAt || report?.casualties?.recordedBy)
);

/**
 * Normalizes a single casualty metric value.
 * - Non-negative finite number (or string representation of integer): returns integer >= 0.
 * - Explicit 0 is preserved as 0.
 * - null, undefined, '', NaN, negative, or invalid non-numeric string: returns 'Not recorded'.
 */
export const formatCasualtyMetric = (value) => {
    if (value === null || value === undefined || value === '') {
        return 'Not recorded';
    }
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) {
        return 'Not recorded';
    }
    return Math.floor(num);
};

/**
 * Normalizes a complete casualties object into individual metric values and aggregates.
 * Used across MapIncidentDetails and IncidentDetailsCoreSection.
 */
export const normalizeCasualties = (casualties) => {
    const raw = casualties && typeof casualties === 'object' ? casualties : {};
    const injured = formatCasualtyMetric(raw.injured);
    const fatalities = formatCasualtyMetric(raw.fatalities);
    const missing = formatCasualtyMetric(raw.missing);

    const injuredNum = typeof injured === 'number' ? injured : 0;
    const fatalitiesNum = typeof fatalities === 'number' ? fatalities : 0;
    const missingNum = typeof missing === 'number' ? missing : 0;
    const totalPeopleAffected = injuredNum + fatalitiesNum + missingNum;

    const hasRecordedValue = typeof injured === 'number' || typeof fatalities === 'number' || typeof missing === 'number';
    const hasAnyNonZero = injuredNum > 0 || fatalitiesNum > 0 || missingNum > 0;
    const isAllZeroOrUnrecorded = !hasAnyNonZero;

    return {
        injured,
        fatalities,
        missing,
        injuredNum,
        fatalitiesNum,
        missingNum,
        totalPeopleAffected,
        hasRecordedValue,
        hasAnyNonZero,
        isAllZeroOrUnrecorded,
    };
};

export const getIncidentDetailViewModel = (report = {}) => {
    const typeLabel = getReportIncidentTypeLabel(report);
    const municipality = getPhysicalMunicipality(report) || report.municipality?.name || '';
    const locationParts = [report.address, report.barangay, municipality]
        .filter(Boolean)
        .filter((value, index, values) => values.indexOf(value) === index);
    const respondingAgencies = Array.from(new Set([
        ...(Array.isArray(report.respondingAgencies) ? report.respondingAgencies : []),
        report.responderAgency,
    ].filter(Boolean)));
    const safetyIndicators = [];

    if (report.roadBlocked) safetyIndicators.push('Road blocked');

    return {
        id: report._id || report.id || '',
        status: report.status || 'verified',
        severity: report.severity || 'moderate',
        typeLabel,
        title: report.title || `${typeLabel} incident`,
        location: locationParts.join(', ') || 'Verified location unavailable',
        barangay: report.barangay || 'Not specified',
        municipality: municipality || 'Not specified',
        incidentTime: report.incidentTime || report.createdAt || null,
        updatedAt: report.updatedAt || report.verifiedAt || null,
        description: report.description?.trim() || 'No description provided.',
        respondingAgencies,
        safetyIndicators,
        isOwnedByCurrentUser: Boolean(report.isOwnedByCurrentUser),
    };
};

/**
 * Physical (event) municipality: where the incident actually happened.
 * Transfer rewrites `municipalityName` to the handling office, so every
 * location string must use this — never the handling municipality.
 * Chain: origin snapshot → first transfer origin → current → ref object.
 */
export const getPhysicalMunicipality = (report = {}) => {
    if (!report) return '';
    const origin = report.physicalMunicipalityName
        || report.originalMunicipalityName
        || (Array.isArray(report.transferHistory) && report.transferHistory.length > 0
            ? report.transferHistory[0]?.fromMunicipalityName
            : report.transferTrail?.[0]?.fromMunicipalityName)
        || report.municipalityName
        || report.municipality?.name
        || '';
    return String(origin || '').trim();
};

/**
 * Viewer-aware transfer line for detail views.
 * - Origin office viewer ("mine, sent away") → "Transferred to {current}".
 * - Report owner viewing their own incident → "Transferred to {current}".
 * - Everyone else (target office, guests) → "Transferred from {origin}".
 * Returns '' when there is no transfer to disclose.
 */
export const getTransferLine = (report = {}, viewer = {}) => {
    const origin = getTransferOrigin(report);
    if (!origin) return '';
    const current = report?.municipalityName || report?.municipality?.name || '';
    const assigned = viewer?.assignedMunicipality?.trim().toLowerCase() || '';
    const isOriginViewer = Boolean(assigned) && assigned === origin.trim().toLowerCase();
    if ((isOriginViewer || viewer?.isOwner) && current) {
        return `Transferred to ${current}`;
    }
    return `Transferred from ${origin}`;
};

/**
 * Origin municipality for transferred incidents (display helper).
 *
 * Transfer rewrites the handling municipality so the receiving office owns
 * the queue, RBAC scope, and alerts — but the physical incident location
 * never moves. Returns the origin name only when the report actually went
 * through a transfer and the origin differs from current handling;
 * otherwise null (nothing to disambiguate).
 */
export const getTransferOrigin = (report = {}) => {
    if (!report) return null;
    // Summaries carry a names-only trail; full details carry transferHistory.
    const history = Array.isArray(report.transferHistory) && report.transferHistory.length > 0
        ? report.transferHistory
        : report.transferTrail;
    if (!Array.isArray(history) || history.length === 0) return null;
    const current = report.municipalityName || report.municipality?.name || '';
    const origin = report.originalMunicipalityName
        || history[0]?.fromMunicipalityName
        || '';
    if (!origin) return null;
    if (current && origin.toLowerCase() === current.toLowerCase()) return null;
    return origin;
};

