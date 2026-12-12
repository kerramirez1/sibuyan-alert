const CASUALTY_FIELDS = ['injured', 'fatalities', 'missing'];

/**
 * Strict boolean parsing for the reporter-observed early warning flag.
 * Accepts boolean true or multipart string 'true' only.
 */
export const parsePossibleFatalitiesObserved = (value) => (
    value === true || value === 'true'
);

/**
 * True only when the report carries official responder-recorded casualties
 * saved at resolution (both recordedBy and recordedAt present).
 */
export const hasOfficialCasualties = (report) => Boolean(
    report?.status === 'resolved'
    && report?.casualties?.recordedAt
    && report?.casualties?.recordedBy
);

/**
 * MongoDB aggregation expression matching reports that carry official
 * responder-recorded casualties. Unresolved reports and legacy resolved
 * reports whose casualties came from the reporter evaluate to false so they
 * never enter official analytics totals (stored values remain untouched).
 */
export const OFFICIAL_CASUALTY_EXPR = Object.freeze({
    $and: [
        { $eq: ['$status', 'resolved'] },
        { $ne: [{ $ifNull: ['$casualties.recordedAt', null] }, null] },
        { $ne: [{ $ifNull: ['$casualties.recordedBy', null] }, null] },
    ],
});

/**
 * MongoDB $group accumulator for a single official casualty field.
 */
export const officialCasualtySumExpr = (field) => ({
    $sum: {
        $cond: [
            OFFICIAL_CASUALTY_EXPR,
            { $ifNull: [`$casualties.${field}`, 0] },
            0,
        ],
    },
});

/**
 * Fail-closed whole-number coercion for people counts.
 * Anything that is not a finite, non-negative number becomes 0 —
 * NaN can never reach the database to poison $sum aggregations.
 */
export const toValidatedCount = (value) => {
    const count = Number(value ?? 0);
    if (!Number.isFinite(count) || count < 0) return 0;
    return Math.floor(count);
};

/**
 * Strict non-negative safe integer parser for explicit inputs.
 * Returns the integer on success, or null when invalid.
 */
const parseStrictNonNegativeInt = (raw) => {
    if (typeof raw === 'boolean' || raw === null || raw === undefined) return null;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed === '' || !/^\d+$/.test(trimmed)) return null;
        const parsed = Number(trimmed);
        return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
    }
    if (typeof raw === 'number') {
        return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
    }
    return null;
};

const isBlankInput = (value) => (
    value === undefined
    || value === null
    || (typeof value === 'string' && value.trim() === '')
);

/**
 * Reads a casualty field from either a JSON body ({ casualties: { injured } })
 * or a multipart FormData body ({ 'casualties[injured]': '0' }).
 */
export const readCasualtyInputField = (body, field) => {
    if (!body || typeof body !== 'object') return undefined;
    if (body.casualties && typeof body.casualties === 'object' && !Array.isArray(body.casualties)) {
        if (body.casualties[field] !== undefined) return body.casualties[field];
    }
    return body[`casualties[${field}]`];
};

/**
 * Validates an admin verify-time casualty correction.
 * Admins may only correct the reporter-entered `injured` count — they cannot
 * set `fatalities` or `missing`, which are responder-only at resolution.
 *
 * Returns `{ ok: true, injured }` (number or null if explicitly cleared)
 * or `{ ok: false, message }`.
 */
export const normalizeVerifyCasualtyCorrection = (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return { ok: false, message: 'Casualty counts must be non-negative whole numbers' };
    }
    if (
        (Object.prototype.hasOwnProperty.call(input, 'fatalities') && input.fatalities !== undefined)
        || (Object.prototype.hasOwnProperty.call(input, 'missing') && input.missing !== undefined)
    ) {
        return {
            ok: false,
            message: 'Only responders can record fatalities or missing counts at resolution',
        };
    }
    if (!Object.prototype.hasOwnProperty.call(input, 'injured') || isBlankInput(input.injured)) {
        return { ok: true, injured: null };
    }
    const injured = parseStrictNonNegativeInt(input.injured);
    if (injured === null) {
        return { ok: false, message: 'Injured count must be a non-negative whole number' };
    }
    return { ok: true, injured };
};

/**
 * Validates official responder-recorded casualties at incident resolution.
 * - `injured` and `fatalities` are REQUIRED (explicit 0 is valid; blank is not).
 * - `missing` is OPTIONAL (blank stays null; explicit 0 is preserved as 0).
 *
 * Returns `{ ok: true, casualties: { injured, fatalities, missing } }`
 * or `{ ok: false, message }`.
 */
export const parseOfficialResolutionCasualties = (body) => {
    const rawInjured = readCasualtyInputField(body, 'injured');
    const rawFatalities = readCasualtyInputField(body, 'fatalities');
    const rawMissing = readCasualtyInputField(body, 'missing');

    if (isBlankInput(rawInjured)) {
        return {
            ok: false,
            message: 'Official injured count is required to resolve an incident (enter 0 if none).',
        };
    }
    const injured = parseStrictNonNegativeInt(rawInjured);
    if (injured === null) {
        return {
            ok: false,
            message: 'Official injured count must be a non-negative whole number.',
        };
    }

    if (isBlankInput(rawFatalities)) {
        return {
            ok: false,
            message: 'Official fatalities count is required to resolve an incident (enter 0 if none).',
        };
    }
    const fatalities = parseStrictNonNegativeInt(rawFatalities);
    if (fatalities === null) {
        return {
            ok: false,
            message: 'Official fatalities count must be a non-negative whole number.',
        };
    }

    let missing = null;
    if (!isBlankInput(rawMissing)) {
        const parsedMissing = parseStrictNonNegativeInt(rawMissing);
        if (parsedMissing === null) {
            return {
                ok: false,
                message: 'Official missing count must be a non-negative whole number.',
            };
        }
        missing = parsedMissing;
    }

    return {
        ok: true,
        casualties: { injured, fatalities, missing },
    };
};

/**
 * Validates a full casualty counts object ({ injured, fatalities, missing }).
 * Every supplied field must be a non-negative whole number; omitted fields
 * fall back to 0. Returns the sanitized object, or null when invalid.
 */
export const normalizeCasualtyCounts = (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const corrected = {};
    for (const field of CASUALTY_FIELDS) {
        const raw = input[field] ?? 0;
        const count = typeof raw === 'string' ? (raw.trim() === '' ? 0 : Number(raw)) : raw;
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;
        corrected[field] = count;
    }
    return corrected;
};

/**
 * Whole-number coercion that PRESERVES the absence of a value.
 *
 * `toValidatedCount` collapses "not recorded" and "zero" into 0. On a casualty
 * field that is the difference between "nobody was hurt" and "we do not know" —
 * and an emergency viewer reads a displayed 0 as the former. This variant
 * returns null for absent or blank input so the distinction survives to the UI,
 * where `formatCasualtyMetric` already renders it as "Not recorded".
 *
 * Input that was supplied but is unparseable still fails closed to 0 rather
 * than null: a supplied value is a recorded attempt, not an omission. (In
 * practice the request validator rejects such input before it reaches here.)
 */
export const toOptionalCount = (value) => {
    if (value === undefined || value === null || value === '') return null;
    return toValidatedCount(value);
};

/**
 * Normalises a stored casualty count for API serialization.
 *
 * Shared by both report serializers so the public feed and the operational
 * feed can never disagree about what a casualty number means:
 *   - absent / blank  -> null  ("not recorded")
 *   - negative or NaN -> 0     (fails closed; a stored count is never negative)
 *   - anything else   -> the whole number
 */
export const toSerializableCount = (value) => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return 0;
    return Math.floor(number);
};

export default {
    parsePossibleFatalitiesObserved,
    hasOfficialCasualties,
    OFFICIAL_CASUALTY_EXPR,
    officialCasualtySumExpr,
    toValidatedCount,
    toOptionalCount,
    toSerializableCount,
    readCasualtyInputField,
    normalizeVerifyCasualtyCorrection,
    parseOfficialResolutionCasualties,
    normalizeCasualtyCounts,
};
