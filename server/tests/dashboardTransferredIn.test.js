import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildMunicipalReportScope } from '../utils/analyticsScope.js';

/**
 * reports.transferredIn — the incoming-transfer count behind the admin
 * dashboard's Pending reports card.
 *
 * Fixture-evaluated against the REAL Mongo query shapes both stats
 * endpoints build (no DB), in the adminAnalyticsAccuracy style. The
 * count must be the transferred-IN set only: approved transfers whose
 * current municipality is the admin's. Transferred-out copies, pending
 * transfer requests, other municipalities' reports, locally dismissed
 * copies, and transfers that already moved on to responding must never
 * be counted.
 */

const fixtures = () => {
    const users = [
        { _id: 'admin-caj', role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' },
        { _id: 'rep-1', role: 'reporter', verificationStatus: 'approved' },
    ];

    const base = {
        barangay: 'Poblacion',
        reporter: 'rep-1',
        casualties: { injured: 0, fatalities: 0, missing: 0 },
        createdAt: new Date('2026-09-08T01:00:00+08:00'),
    };

    const reports = [
        {
            // Transferred IN, approved, still awaiting Cajidiocan: counted.
            ...base,
            _id: 't1', status: 'transferred', municipalityName: 'Cajidiocan',
            originalMunicipalityName: 'Magdiwang',
            transferHistory: [{
                fromMunicipalityName: 'Magdiwang',
                toMunicipalityName: 'Cajidiocan',
                decision: 'approved',
            }],
        },
        {
            // Second transferred IN (from San Fernando): counted.
            ...base,
            _id: 't8', status: 'transferred', municipalityName: 'Cajidiocan',
            originalMunicipalityName: 'San Fernando',
            transferHistory: [{
                fromMunicipalityName: 'San Fernando',
                toMunicipalityName: 'Cajidiocan',
                decision: 'approved',
            }],
        },
        {
            // Transferred OUT of Cajidiocan: still in the origin office's
            // touched scope (reports.transferred counts it), never in
            // transferredIn.
            ...base,
            _id: 't2', status: 'transferred', municipalityName: 'San Fernando',
            originalMunicipalityName: 'Cajidiocan',
            transferHistory: [{
                fromMunicipalityName: 'Cajidiocan',
                toMunicipalityName: 'San Fernando',
                decision: 'approved',
            }],
        },
        {
            // Pending transfer request targeting Cajidiocan, not yet
            // approved. Status is already 'transferred' from an earlier
            // hop, so the queue's Transfer filter shows it to the target
            // admin for a decision — but it is still Magdiwang's report
            // and must not be counted as transferred in.
            ...base,
            _id: 't3', status: 'transferred', municipalityName: 'Magdiwang',
            originalMunicipalityName: 'Magdiwang',
            transferHistory: [{
                fromMunicipalityName: 'Magdiwang',
                toMunicipalityName: 'Cajidiocan',
                decision: 'pending',
            }],
        },
        {
            // Other municipalities only: invisible to Cajidiocan entirely.
            ...base,
            _id: 't4', status: 'transferred', municipalityName: 'San Fernando',
            originalMunicipalityName: 'Magdiwang',
            transferHistory: [{
                fromMunicipalityName: 'Magdiwang',
                toMunicipalityName: 'San Fernando',
                decision: 'approved',
            }],
        },
        {
            // Transferred in, then dismissed from Cajidiocan's own queue:
            // the shared scope hides it from count and list alike.
            ...base,
            _id: 't5', status: 'transferred', municipalityName: 'Cajidiocan',
            originalMunicipalityName: 'Magdiwang',
            hiddenFromMunicipalities: ['Cajidiocan'],
            transferHistory: [{
                fromMunicipalityName: 'Magdiwang',
                toMunicipalityName: 'Cajidiocan',
                decision: 'approved',
            }],
        },
        {
            // Transferred in and already being responded to: status moved
            // on, so it leaves the count and the Transfer filter together.
            ...base,
            _id: 't6', status: 'responding', municipalityName: 'Cajidiocan',
            originalMunicipalityName: 'Magdiwang',
            transferHistory: [{
                fromMunicipalityName: 'Magdiwang',
                toMunicipalityName: 'Cajidiocan',
                decision: 'approved',
            }],
        },
        {
            // The office's own pending report: reports.pending keeps its
            // exact meaning alongside the new field.
            ...base,
            _id: 't7', status: 'pending', municipalityName: 'Cajidiocan',
        },
    ];
    return { users, reports };
};

const getPath = (doc, path) => path.split('.').reduce(
    (current, key) => (current === null || current === undefined ? undefined : current[key]),
    doc,
);

const matchCondition = (value, condition) => {
    if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
        return Object.entries(condition).every(([operator, expected]) => {
            switch (operator) {
                // Mongo $ne on an array field matches only when NO element equals.
                case '$ne': return Array.isArray(value) ? !value.includes(expected) : value !== expected;
                case '$in': return Array.isArray(expected) && expected.includes(value);
                case '$nin': return Array.isArray(expected) && !expected.includes(value);
                case '$gte': return value >= expected;
                case '$gt': return value > expected;
                case '$lte': return value <= expected;
                case '$lt': return value < expected;
                case '$exists': return expected ? value !== undefined : value === undefined;
                // $elemMatch: some array element matches the subquery.
                case '$elemMatch': return Array.isArray(value)
                    && value.some((element) => matchDoc(element, expected));
                default: return false;
            }
        });
    }
    return value === condition;
};

const matchDoc = (doc, query = {}) => Object.entries(query).every(([key, condition]) => {
    if (key === '$and') return condition.every((clause) => matchDoc(doc, clause));
    if (key === '$or') return condition.some((clause) => matchDoc(doc, clause));
    return matchCondition(getPath(doc, key), condition);
});

const chainable = (rows) => {
    const query = Promise.resolve(rows);
    query.sort = () => chainable(rows);
    query.limit = (n) => chainable(rows.slice(0, n));
    query.populate = () => chainable(rows);
    query.select = () => chainable(rows);
    return query;
};

vi.mock('../models/User.js', () => ({ default: { countDocuments: vi.fn(), find: vi.fn() } }));
vi.mock('../models/Report.js', () => ({
    default: {
        countDocuments: vi.fn(),
        distinct: vi.fn(),
        find: vi.fn(),
        aggregate: vi.fn(),
    },
}));
vi.mock('../models/HighRiskZone.js', () => ({ default: { countDocuments: vi.fn() } }));

const { getAdminAnalytics } = await import('../controllers/analyticsController.js');
const { getDashboardStats } = await import('../controllers/adminController.js');
const { default: Report } = await import('../models/Report.js');
const { default: User } = await import('../models/User.js');

const createResponse = () => {
    const res = {};
    res.status = vi.fn(() => res);
    res.json = vi.fn(() => res);
    return res;
};

describe('reports.transferredIn (in-memory fixtures)', () => {
    const { users, reports } = fixtures();
    const cajidiocanAdmin = { _id: 'admin-caj', role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-08T07:00:00.000Z'));

        Report.countDocuments.mockImplementation(async (query = {}) => (
            reports.filter((doc) => matchDoc(doc, query)).length
        ));
        Report.distinct.mockImplementation(async (field, query = {}) => {
            const values = new Set();
            for (const doc of reports.filter((d) => matchDoc(d, query))) {
                const value = getPath(doc, field);
                if (value !== null && value !== undefined) values.add(String(value));
            }
            return [...values];
        });
        Report.find.mockImplementation((query = {}) => chainable(
            reports.filter((doc) => matchDoc(doc, query)),
        ));
        // The endpoints' aggregations (by-municipality, by-day, barangay)
        // are not under test here; the counts are.
        Report.aggregate.mockResolvedValue([]);
        User.countDocuments.mockImplementation(async (query = {}) => (
            users.filter((doc) => matchDoc(doc, query)).length
        ));
        User.find.mockImplementation((query = {}) => chainable(
            users.filter((doc) => matchDoc(doc, query)),
        ));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test('getAdminAnalytics counts only approved transfers currently held here', async () => {
        const res = createResponse();
        await getAdminAnalytics({ user: cajidiocanAdmin }, res);

        const data = res.json.mock.calls[0][0].data;
        // t1 + t8 transferred in. t2 transferred out, t3 pending request,
        // t4 other municipalities, t5 dismissed locally, t6 responding.
        expect(data.reports.transferredIn).toBe(2);
        // Existing meanings untouched: pending is the office's own (t7);
        // transferred is the touched-scope status count (t1, t2, t8).
        expect(data.reports.pending).toBe(1);
        expect(data.reports.transferred).toBe(3);
        expect(data.reports.total).toBe(5);
    });

    test('getDashboardStats reports the identical transferredIn (same shape)', async () => {
        const res = createResponse();
        await getDashboardStats({ user: cajidiocanAdmin }, res);

        const data = res.json.mock.calls[0][0].data;
        expect(data.reports.transferredIn).toBe(2);
        expect(data.reports.pending).toBe(1);
        expect(data.reports.transferred).toBe(3);
        expect(data.reports.total).toBe(5);
    });

    test('count agrees with the queue Transfer filter set, pinned to this office', async () => {
        // The queue filter exactly as getAllReports composes it for a
        // municipal_admin: touched scope OR pending-request-to-me, with
        // status 'transferred'. Built from the real shared scope builder,
        // not re-derived.
        const queueScopeClause = {
            $or: [
                buildMunicipalReportScope('Cajidiocan'),
                {
                    transferHistory: {
                        $elemMatch: {
                            toMunicipalityName: 'Cajidiocan',
                            decision: 'pending',
                        },
                    },
                },
            ],
        };
        const queueSet = reports
            .filter((doc) => matchDoc(doc, { $and: [queueScopeClause], status: 'transferred' }))
            .map((doc) => doc._id)
            .sort();
        // The raw Transfer filter is deliberately broader: it also lists
        // the transferred-out copy (t2) and the pending request awaiting
        // this admin's decision (t3).
        expect(queueSet).toEqual(['t1', 't2', 't3', 't8']);

        // The transferred-in subset of that list — current municipality
        // is this office — is exactly what the card counts.
        const transferredInSet = reports
            .filter((doc) => matchDoc(doc, {
                $and: [queueScopeClause],
                status: 'transferred',
                municipalityName: 'Cajidiocan',
            }))
            .map((doc) => doc._id)
            .sort();
        expect(transferredInSet).toEqual(['t1', 't8']);

        // And the endpoints' construction (shared scope + status +
        // current-municipality pin) selects that same set, so count and
        // list agree by construction.
        const pinnedSet = reports
            .filter((doc) => matchDoc(doc, {
                ...buildMunicipalReportScope('Cajidiocan'),
                status: 'transferred',
                municipalityName: 'Cajidiocan',
            }))
            .map((doc) => doc._id)
            .sort();
        expect(pinnedSet).toEqual(transferredInSet);

        const analyticsRes = createResponse();
        await getAdminAnalytics({ user: cajidiocanAdmin }, analyticsRes);
        const dashboardRes = createResponse();
        await getDashboardStats({ user: cajidiocanAdmin }, dashboardRes);
        expect(analyticsRes.json.mock.calls[0][0].data.reports.transferredIn)
            .toBe(transferredInSet.length);
        expect(dashboardRes.json.mock.calls[0][0].data.reports.transferredIn)
            .toBe(transferredInSet.length);
    });
});
