import { body, param, validationResult } from 'express-validator';
import {
    isValidSibuyanAddress,
    SIBUYAN_MUNICIPALITY_NAMES,
} from '../config/sibuyanLocations.js';
import { isPasswordPolicyCompliant, PASSWORD_POLICY_MESSAGE } from '../utils/passwordPolicy.js';
import {
    INCIDENT_CATEGORY_NAMES,
    isSupportedIncidentType,
} from '../config/incidentCategories.js';
import { CREATABLE_UNIT_TYPES, RESPONDER_UNIT_TYPES } from '../config/responderUnits.js';
import { cleanupTempUploadFiles, collectRequestFiles } from './upload.js';
import { parseOfficialResolutionCasualties } from '../utils/casualtyCounts.js';

// Intake validates reporter-supplied `injured` only. Old offline-queued
// payloads that still include `fatalities` or `missing` are never rejected
// here; the create controller discards those fields (stored null).
const REPORT_COUNT_FIELDS = [
    ['casualties', 'injured'],
];

const readNestedOrMultipartValue = (bodyValue, group, field) => (
    bodyValue?.[group]?.[field] ?? bodyValue?.[`${group}[${field}]`]
);

const isNonNegativeSafeInteger = (value) => {
    if (value === undefined || value === null || value === '') return true;
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0;
};

/**
 * Middleware to check validation results and return errors if any.
 * Must be placed AFTER the validation rules in the middleware chain.
 */
export const handleValidationErrors = (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({
            success: false,
            message: 'Validation failed',
            errors: errors.array().map((e) => ({
                field: e.path,
                message: e.msg,
            })),
        });
    }
    next();
};

// ===================== AUTH VALIDATORS =====================

export const validateLogin = [
    body('email')
        .trim()
        .notEmpty().withMessage('Email is required')
        .isEmail().withMessage('Please enter a valid email'),
    body('password')
        .notEmpty().withMessage('Password is required'),
    handleValidationErrors,
];

export const validateRegister = [
    body('email')
        .trim()
        .notEmpty().withMessage('Email is required')
        .isEmail().withMessage('Please enter a valid email'),
    body('password')
        .notEmpty().withMessage('Password is required')
        .custom(isPasswordPolicyCompliant).withMessage(PASSWORD_POLICY_MESSAGE),
    body('name')
        .trim()
        .notEmpty().withMessage('Name is required')
        .isLength({ max: 100 }).withMessage('Name cannot exceed 100 characters'),
    body('municipality')
        .trim()
        .notEmpty().withMessage('Municipality is required')
        .isIn(SIBUYAN_MUNICIPALITY_NAMES).withMessage('Invalid municipality'),
    body('barangay')
        .trim()
        .notEmpty().withMessage('Barangay is required')
        .custom((barangay, { req }) => isValidSibuyanAddress(req.body.municipality, barangay))
        .withMessage('Barangay does not belong to the selected municipality'),
    handleValidationErrors,
];

export const validateForgotPassword = [
    body('email')
        .trim()
        .notEmpty().withMessage('Email is required')
        .isEmail().withMessage('Please enter a valid email'),
    handleValidationErrors,
];

export const validateResetPassword = [
    param('token')
        .notEmpty().withMessage('Reset token is required'),
    body('password')
        .notEmpty().withMessage('Password is required')
        .custom(isPasswordPolicyCompliant).withMessage(PASSWORD_POLICY_MESSAGE),
    handleValidationErrors,
];

// ===================== REPORT VALIDATORS =====================

/**
 * 400 handler for the report-create chain. Evidence files sit on disk by the
 * time validation runs (uploadReportImages precedes it in the route chain),
 * so a rejected request must delete its temp files. cleanupTempUploadFiles
 * only removes files that actually have a disk path, so memory-storage
 * uploads are untouched. Response shape is identical to
 * handleValidationErrors — this just adds cleanup first.
 */
const handleCreateReportValidationErrors = async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        // F4: disk temp files must not survive a rejected request.
        await cleanupTempUploadFiles(collectRequestFiles(req));
    }
    return handleValidationErrors(req, res, next);
};

export const validateCreateReport = [
    body().custom((_, { req }) => {
        const incidentTime = req.body.incidentTime || req.body.accidentTime;
        if (!incidentTime) throw new Error('Incident time is required');
        if (Number.isNaN(Date.parse(incidentTime))) {
            throw new Error('Incident time must be a valid date');
        }
        // Root prevention for the dispatch-queue future-date bug: reject
        // incident times more than an hour ahead (grace covers reporter clock
        // skew). Already-filed future rows are handled at display/sort time;
        // stored values are never mutated to fix display.
        if (Date.parse(incidentTime) - Date.now() > 60 * 60 * 1000) {
            throw new Error('Incident time cannot be in the future');
        }

        const category = req.body.incidentCategory || 'accident';
        const type = req.body.incidentType || req.body.accidentType || 'vehicular';
        if (!INCIDENT_CATEGORY_NAMES.includes(category)) {
            throw new Error('Invalid incident category');
        }
        if (!isSupportedIncidentType(category, type)) {
            throw new Error('Invalid incident type');
        }

        // The 'other' category has no type list to pick from: the reporter
        // must say what the incident is, in a short free-text detail. Any
        // other category must never carry a detail — a stale client value
        // is dropped here so it can never be stored or shown.
        if (category === 'other') {
            const detail = typeof req.body.incidentCategoryDetail === 'string'
                ? req.body.incidentCategoryDetail.trim()
                : '';
            if (!detail) {
                throw new Error('Please specify the incident');
            }
            if (detail.length > 60) {
                throw new Error('Incident detail cannot exceed 60 characters');
            }
            req.body.incidentCategoryDetail = detail;
        } else if (req.body.incidentCategoryDetail !== undefined) {
            req.body.incidentCategoryDetail = '';
        }

        for (const [group, field] of REPORT_COUNT_FIELDS) {
            const value = readNestedOrMultipartValue(req.body, group, field);
            if (!isNonNegativeSafeInteger(value)) {
                throw new Error(`${field} must be a non-negative whole number`);
            }
        }
        return true;
    }),
    body().custom((_, { req }) => {
        const hasLat = req.body.lat !== undefined && req.body.lat !== '';
        const hasLng = req.body.lng !== undefined && req.body.lng !== '';
        if (hasLat !== hasLng) throw new Error('Latitude and longitude must be provided together');
        return true;
    }),
    body('address')
        .custom((value, { req }) => {
            const trimmedVal = (value || '').trim();
            const hasLat = req.body.lat !== undefined && req.body.lat !== '';
            const hasLng = req.body.lng !== undefined && req.body.lng !== '';
            if (!trimmedVal && (!hasLat || !hasLng)) {
                throw new Error('Address is required when coordinates are not provided');
            }
            return true;
        }),
    body('lat')
        .optional({ checkFalsy: true })
        .isFloat({ min: -90, max: 90 }).withMessage('Latitude must be between -90 and 90'),
    body('lng')
        .optional({ checkFalsy: true })
        .isFloat({ min: -180, max: 180 }).withMessage('Longitude must be between -180 and 180'),
    body('locationSource')
        .optional({ checkFalsy: true })
        .isIn(['gps', 'map_pin', 'search', 'address_geocoded', 'legacy']).withMessage('Invalid location source'),
    body('locationAccuracy')
        .optional({ checkFalsy: true })
        .isFloat({ min: 0, max: 100000 }).withMessage('Location accuracy must be between 0 and 100000 meters'),
    body('locationCapturedAt')
        .optional({ checkFalsy: true })
        .isISO8601().withMessage('Location capture time must be a valid ISO date'),
    body('severity')
        .optional({ checkFalsy: true })
        .isIn(['minor', 'moderate', 'severe', 'critical']).withMessage('Invalid severity level'),
    body('description')
        .optional({ checkFalsy: true })
        .isLength({ max: 2000 }).withMessage('Description cannot exceed 2000 characters'),
    // Set by the client only after the reporter dismisses a possible-duplicate
    // warning. Multipart bodies always arrive as strings.
    body('confirmDistinct')
        .optional({ checkFalsy: true })
        .isIn(['true', 'false']).withMessage('confirmDistinct must be "true" or "false"'),
    // Reporter-observed early warning toggle ("Possible fatalities at the scene").
    // Multipart bodies arrive as strings; JSON bodies may send booleans.
    body('possibleFatalitiesObserved')
        .optional({ values: 'null' })
        .custom((value) => {
            if (value === '' || typeof value === 'boolean' || value === 'true' || value === 'false') {
                return true;
            }
            throw new Error('possibleFatalitiesObserved must be a boolean');
        }),
    // Client-generated idempotency key for offline report replays.
    body('clientReportId')
        .optional({ checkFalsy: true })
        .isLength({ max: 100 }).withMessage('clientReportId cannot exceed 100 characters'),
    handleCreateReportValidationErrors,
];

export const validateMongoIdParam = [
    param('id').isMongoId().withMessage('Invalid resource ID'),
    handleValidationErrors,
];

// ===================== ADMIN VALIDATORS =====================

export const validateVerifyReporter = [
    param('id')
        .isMongoId().withMessage('Invalid user ID'),
    body('status')
        .notEmpty().withMessage('Status is required')
        .isIn(['approved', 'rejected']).withMessage('Status must be approved or rejected'),
    body('feedback')
        .optional()
        .isLength({ max: 500 }).withMessage('Feedback cannot exceed 500 characters'),
    handleValidationErrors,
];

/**
 * A municipal administrator provisions a responder account for their own office.
 *
 * `role`, `assignedMunicipality` and `password` are REJECTED rather than ignored.
 * The server decides all three — the role is always `responder`, the municipality
 * always comes from the session, and the credential is set by the responder
 * themselves from the emailed invitation. Silently dropping a supplied value
 * would let a cross-municipality or role-escalation attempt read as a success,
 * and a 400 is the honest answer to a field the client should not be sending.
 */
export const validateCreateResponder = [
    body('name')
        .trim()
        .notEmpty().withMessage('Name is required')
        .isLength({ max: 100 }).withMessage('Name cannot exceed 100 characters'),
    body('email')
        .trim()
        .notEmpty().withMessage('Email is required')
        .isEmail().withMessage('Please enter a valid email'),
    body('agency')
        .trim()
        .notEmpty().withMessage('Agency is required')
        .isIn(CREATABLE_UNIT_TYPES)
        .withMessage(`Agency must be one of: ${CREATABLE_UNIT_TYPES.join(', ')}`),
    // Optional. The Add-responder form no longer collects a unit name, so
    // requiring it here would reject every request the current UI sends. It is
    // still validated when present, so a stale client cannot store a malformed
    // value.
    body('responderUnit')
        .optional({ values: 'falsy' })
        .trim()
        .isLength({ min: 2, max: 100 }).withMessage('Responder unit must be between 2 and 100 characters'),
    body('role')
        .not().exists().withMessage('Role is assigned by the server and cannot be supplied'),
    body('assignedMunicipality')
        .not().exists().withMessage('Municipality is derived from your account and cannot be supplied'),
    body('password')
        .not().exists().withMessage('The responder sets their own password from the invitation email'),
    handleValidationErrors,
];

/**
 * Provisioning a municipal_admin account for the caller's own municipality.
 *
 * The server decides all three — the role is always `municipal_admin`, the
 * municipality always comes from the session, and the credential is set by
 * the new admin themselves from the emailed invitation. Silently dropping a
 * supplied value would let a cross-municipality or role-escalation attempt
 * read as a success, and a 400 is the honest answer to a field the client
 * should not be sending.
 */
export const validateCreateAdmin = [
    body('name')
        .trim()
        .notEmpty().withMessage('Name is required')
        .isLength({ max: 100 }).withMessage('Name cannot exceed 100 characters'),
    body('email')
        .trim()
        .notEmpty().withMessage('Email is required')
        .isEmail().withMessage('Please enter a valid email'),
    body('assignedMunicipality')
        .not().exists().withMessage('Municipality is derived from your account and cannot be supplied'),
    body('role')
        .not().exists().withMessage('Role is assigned by the server and cannot be supplied'),
    body('password')
        .not().exists().withMessage('The admin sets their own password from the invitation email'),
    handleValidationErrors,
];

export const validateVerifyReport = [
    param('id')
        .isMongoId().withMessage('Invalid report ID'),
    body('status')
        .notEmpty().withMessage('Status is required')
        .isIn(['verified', 'rejected']).withMessage('Status must be verified or rejected'),
    body('rejectionReason')
        .optional()
        .isLength({ max: 500 }).withMessage('Rejection reason cannot exceed 500 characters'),
    // Optional admin casualty correction — limited to reporter-entered `injured`.
    // Only responders hold authority to record fatalities or missing counts at
    // resolution, so supplying those fields on verify is rejected.
    body('casualties.injured')
        .optional({ values: 'null' })
        .custom((value) => {
            if (value === '') return true;
            if (typeof value === 'boolean') return false;
            const num = Number(value);
            return Number.isInteger(num) && num >= 0;
        })
        .withMessage('Injured count must be a non-negative whole number'),
    body('casualties.fatalities')
        .not().exists().withMessage('Only responders can record fatalities or missing counts at resolution'),
    body('casualties.missing')
        .not().exists().withMessage('Only responders can record fatalities or missing counts at resolution'),
    handleValidationErrors,
];

export const validateRespondToReport = [
    param('id')
        .isMongoId().withMessage('Invalid report ID'),
    body('unitName')
        .optional()
        .trim()
        .isLength({ max: 100 }).withMessage('Unit name cannot exceed 100 characters'),
    body('unitType')
        .optional()
        .isIn(RESPONDER_UNIT_TYPES).withMessage('Invalid unit type'),
    handleValidationErrors,
];

/**
 * 400 handler for the resolve chain. Resolution photos sit on disk by the
 * time validation runs (uploadResolutionPhotos precedes it in the route
 * chain), so a rejected request must delete its temp files. Response shape
 * is identical to handleValidationErrors — this just adds cleanup first.
 */
const handleResolveValidationErrors = async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        // F5: disk temp files must not survive a rejected request.
        await cleanupTempUploadFiles(collectRequestFiles(req));
    }
    return handleValidationErrors(req, res, next);
};

const resolveReportRules = [
    param('id')
        .isMongoId().withMessage('Invalid report ID'),
    body('resolutionNotes')
        .optional()
        .isLength({ max: 1000 }).withMessage('Resolution notes cannot exceed 1000 characters'),
    body().custom((_, { req }) => {
        const parsed = parseOfficialResolutionCasualties(req.body);
        if (!parsed.ok) {
            throw new Error(parsed.message);
        }
        return true;
    }),
];

export const validateResolveReport = [...resolveReportRules, handleValidationErrors];

// Multipart variant for PUT /api/admin/reports/:id/resolve: same rules,
// but a 400 also deletes the temp files multer already wrote.
export const validateResolveReportWithFiles = [...resolveReportRules, handleResolveValidationErrors];

export const validateTransferReport = [
    param('id')
        .isMongoId().withMessage('Invalid report ID'),
    body('targetMunicipalityId')
        .notEmpty().withMessage('Target municipality ID is required')
        .isMongoId().withMessage('Invalid target municipality ID'),
    body('reason')
        .notEmpty().withMessage('Transfer reason is required')
        .isLength({ min: 10 }).withMessage('Reason must be at least 10 characters long')
        .isLength({ max: 1000 }).withMessage('Reason cannot exceed 1000 characters'),
    handleValidationErrors,
];

export const validateTransferDecision = [
    param('id')
        .isMongoId().withMessage('Invalid report ID'),
    body('decision')
        .notEmpty().withMessage('Decision is required')
        .isIn(['approved', 'disapproved', 'cancelled'])
        .withMessage('Decision must be approved, disapproved, or cancelled'),
    body('reason')
        .custom((value, { req }) => {
            const decision = req.body?.decision;
            if (value === undefined || value === null) {
                if (decision === 'disapproved') {
                    throw new Error('Disapproval reason is required');
                }
                return true;
            }
            if (typeof value !== 'string') {
                throw new Error('Reason must be a string');
            }
            const trimmed = value.trim();
            req.body.reason = trimmed;
            if (decision === 'disapproved') {
                if (!trimmed) {
                    throw new Error('Disapproval reason is required');
                }
                if (trimmed.length < 10) {
                    throw new Error('Reason must be at least 10 characters long');
                }
            }
            if (trimmed.length > 1000) {
                throw new Error('Reason cannot exceed 1000 characters');
            }
            return true;
        }),
    handleValidationErrors,
];
