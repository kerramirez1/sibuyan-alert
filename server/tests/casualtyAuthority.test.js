import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { calculateReportPriority } from '../utils/reportPriority.js';
import {
    OFFICIAL_CASUALTY_EXPR,
    normalizeVerifyCasualtyCorrection,
    parseOfficialResolutionCasualties,
} from '../utils/casualtyCounts.js';
import { toPublicReport } from '../utils/publicReport.js';
import { toOperationalReport, toOperationalReportSummary } from '../utils/operationalReport.js';
import { buildAnalyticsViewPipeline } from '../services/analyticsViewService.js';
import { broadcastReportVerified, broadcastVerifiedReportToResponders } from '../services/socketService.js';
import { pushTemplates } from '../services/pushService.js';
import { validateCreateReport, validateResolveReport, validateVerifyReport } from '../middleware/validate.js';

const {
    createMock,
    findByIdMock,
    findOneMock,
    findOneAndUpdateMock,
    updateOneMock,
    aggregateMock,
    countDocumentsMock,
    distinctMock,
    findMock,
    userFindMock,
    userCountMock,
    notificationCreateMock,
    processLocationMock,
    getResponseTimeEstimateMock,
} = vi.hoisted(() => ({
    createMock: vi.fn(),
    findByIdMock: vi.fn(),
    findOneMock: vi.fn(),
    findOneAndUpdateMock: vi.fn(),
    updateOneMock: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
    aggregateMock: vi.fn(),
    countDocumentsMock: vi.fn(),
    distinctMock: vi.fn(),
    findMock: vi.fn(),
    userFindMock: vi.fn(),
    userCountMock: vi.fn(),
    notificationCreateMock: vi.fn(),
    processLocationMock: vi.fn(),
    getResponseTimeEstimateMock: vi.fn(),
}));

vi.mock('../models/Report.js', () => ({
    default: {
        create: createMock,
        findById: findByIdMock,
        findOne: findOneMock,
        findOneAndUpdate: findOneAndUpdateMock,
        updateOne: updateOneMock,
        aggregate: aggregateMock,
        countDocuments: countDocumentsMock,
        distinct: distinctMock,
        find: findMock,
    },
}));

vi.mock('../models/User.js', () => ({
    default: {
        find: userFindMock,
        countDocuments: userCountMock,
    },
}));

vi.mock('../models/Municipality.js', () => ({
    default: { findById: vi.fn(), findOne: vi.fn() },
}));

vi.mock('../models/HighRiskZone.js', () => ({
    default: { countDocuments: vi.fn().mockResolvedValue(0), find: vi.fn(() => ({ sort: vi.fn(() => ({ limit: vi.fn(() => ({ select: vi.fn().mockResolvedValue([]) })) })) })) },
}));

vi.mock('../models/Notification.js', () => ({
    default: {
        createAndSend: notificationCreateMock,
    },
}));

vi.mock('../services/locationService.js', () => ({
    processLocation: processLocationMock,
    getResponseTimeEstimate: getResponseTimeEstimateMock,
}));

vi.mock('../services/hazardAreaService.js', () => ({
    describeHazardsAt: vi.fn().mockResolvedValue(null),
}));

vi.mock('../services/emailService.js', () => ({
    sendNewReportAlertEmail: vi.fn().mockResolvedValue({ success: true }),
    sendVerificationEmail: vi.fn().mockResolvedValue({ success: true }),
    sendReportStatusEmail: vi.fn().mockResolvedValue({ success: true }),
    sendResponderInvitationEmail: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../services/pushService.js', async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        sendPushToUser: vi.fn().mockResolvedValue(false),
        sendPushToUsers: vi.fn().mockResolvedValue({ total: 0, successful: 0 }),
    };
});

vi.mock('../services/gridFsService.js', () => ({
    deleteGridFsFilesByUrls: vi.fn().mockResolvedValue({ deleted: 0 }),
    uploadFilesToGridFS: vi.fn().mockResolvedValue([]),
    findGridFsFile: vi.fn(),
    getGridFsBucket: vi.fn(),
    parseGridFsFileId: vi.fn(),
    buildGridFsUrl: vi.fn(),
}));

const { createReport } = await import('../controllers/reportController.js');
const { resolveReport, respondToReport } = await import('../controllers/adminController.js');
const { getAdminAnalytics, getResponderAnalytics } = await import('../controllers/analyticsController.js');

const createRes = () => {
    const res = {};
    res.status = vi.fn(() => res);
    res.json = vi.fn(() => res);
    res.once = vi.fn();
    return res;
};

const createIo = () => {
    const roomEmit = vi.fn();
    const roomEvents = [];
    return {
        emit: vi.fn(),
        to: vi.fn((room) => ({
            emit: (...args) => {
                roomEvents.push({ room, event: args[0], payload: args[1] });
                roomEmit(...args);
            },
        })),
        roomEmit,
        roomEvents,
    };
};

// Evaluates the Mongo aggregation expressions used by analyticsController
// against in-memory report fixtures so we verify the REAL pipeline.
const getPath = (doc, path) => path.split('.').reduce(
    (cur, key) => (cur === null || cur === undefined ? undefined : cur[key]),
    doc,
);

const evalExpr = (doc, expr) => {
    if (typeof expr === 'string' && expr.startsWith('$')) return getPath(doc, expr.slice(1));
    if (expr && typeof expr === 'object' && !Array.isArray(expr)) {
        if (expr.$ifNull) {
            for (const opt of expr.$ifNull) {
                const v = evalExpr(doc, opt);
                if (v !== null && v !== undefined) return v;
            }
            return null;
        }
        if (expr.$eq) return evalExpr(doc, expr.$eq[0]) === evalExpr(doc, expr.$eq[1]);
        if (expr.$ne) return evalExpr(doc, expr.$ne[0]) !== evalExpr(doc, expr.$ne[1]);
        if (expr.$and) return expr.$and.every((c) => Boolean(evalExpr(doc, c)));
        if (expr.$cond) {
            const [cond, t, f] = expr.$cond;
            return evalExpr(doc, cond) ? evalExpr(doc, t) : evalExpr(doc, f);
        }
        if (expr.$add) return expr.$add.reduce((sum, item) => sum + (Number(evalExpr(doc, item)) || 0), 0);
        if (expr.$toLower) {
            const v = evalExpr(doc, expr.$toLower);
            return typeof v === 'string' ? v.toLowerCase() : v;
        }
    }
    return expr;
};

describe('Casualty authority split — server verification gate', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        notificationCreateMock.mockResolvedValue({});
        processLocationMock.mockResolvedValue({
            success: true,
            address: 'Poblacion, Cajidiocan',
            barangay: 'Poblacion',
            barangayAssignment: 'matched',
            municipalityAssignment: 'matched',
            municipalityId: '507f1f77bcf86cd799439001',
            municipalityName: 'Cajidiocan',
            coordinates: { lat: 12.37, lng: 122.68 },
            source: 'gps',
            warnings: [],
        });
        getResponseTimeEstimateMock.mockReturnValue({ minutes: 5 });
        findMock.mockReturnValue({
            select: vi.fn(() => ({
                limit: vi.fn(() => ({
                    lean: vi.fn().mockResolvedValue([]),
                })),
            })),
            sort: vi.fn(() => ({
                limit: vi.fn(() => ({
                    populate: vi.fn().mockResolvedValue([]),
                })),
            })),
        });
        userFindMock.mockReturnValue({
            select: vi.fn().mockResolvedValue([]),
            sort: vi.fn(() => ({ limit: vi.fn(() => ({ select: vi.fn().mockResolvedValue([]) })) })),
        });
        userCountMock.mockResolvedValue(0);
        countDocumentsMock.mockResolvedValue(0);
        distinctMock.mockResolvedValue([]);
    });

    test('createReport discards reporter-supplied fatalities/missing (including legacy queued payloads) and stores possibleFatalitiesObserved', async () => {
        let createdPayload = null;
        createMock.mockImplementation(async (doc) => {
            createdPayload = doc;
            return {
                _id: '507f1f77bcf86cd799439099',
                ...doc,
                priority: calculateReportPriority(doc.severity, doc.casualties, {
                    possibleFatalitiesObserved: doc.possibleFatalitiesObserved,
                }),
                populate: vi.fn().mockResolvedValue(true),
            };
        });

        const io = createIo();
        const req = {
            body: {
                incidentCategory: 'accident',
                incidentType: 'vehicular',
                incidentTime: new Date(Date.now() - 60_000).toISOString(),
                address: 'Poblacion, Cajidiocan',
                lat: '12.37',
                lng: '122.68',
                locationSource: 'map_pin',
                severity: 'minor',
                'casualties[injured]': '2',
                // Legacy queued payload or hostile client sending fatalities/missing
                'casualties[fatalities]': '3',
                'casualties[missing]': '1',
                possibleFatalitiesObserved: 'true',
            },
            files: [],
            user: { _id: 'rep-1', name: 'Juan', role: 'reporter', verificationStatus: 'approved' },
            app: { get: vi.fn().mockReturnValue(io) },
        };
        const res = createRes();

        await createReport(req, res);

        expect(res.status).toHaveBeenCalledWith(201);
        expect(createdPayload.casualties).toEqual({
            injured: 2,
            fatalities: null,
            missing: null,
            recordedBy: null,
            recordedAt: null,
        });
        expect(createdPayload.possibleFatalitiesObserved).toBe(true);

        // Responder room alert carries possibleFatalitiesObserved; public/reporters room does NOT
        const responderAlertCall = io.roomEmit.mock.calls.find(([event]) => event === 'newReportAlert');
        expect(responderAlertCall?.[1]?.possibleFatalitiesObserved).toBe(true);

        const reporterRoomNewReport = io.roomEvents.find(
            ({ room, event }) => room === 'reporters' && event === 'newReport',
        );
        expect(reporterRoomNewReport).toBeDefined();
        expect(reporterRoomNewReport.payload).not.toHaveProperty('possibleFatalitiesObserved');
        expect(reporterRoomNewReport.payload).not.toHaveProperty('casualties');
    });

    test('priority and self-dispatch treat possibleFatalitiesObserved=true as urgent and immediately eligible', async () => {
        expect(
            calculateReportPriority('minor', { injured: null, fatalities: null, missing: null }, { possibleFatalitiesObserved: true }),
        ).toBe('urgent');
        expect(
            calculateReportPriority('minor', { injured: null, fatalities: null, missing: null }, { possibleFatalitiesObserved: false }),
        ).toBe('low');

        // Pending report inside 3-minute window with injured: null, fatalities: null,
        // but possibleFatalitiesObserved: true -> responder self-dispatch succeeds immediately
        const pendingReport = {
            _id: '507f1f77bcf86cd799439011',
            status: 'pending',
            municipalityName: 'Cajidiocan',
            address: 'Poblacion',
            createdAt: new Date(), // 0 seconds old (inside window)
            casualties: { injured: null, fatalities: null, missing: null },
            possibleFatalitiesObserved: true,
            responders: [],
            reporter: { _id: 'rep-1', notificationPreferences: { email: false } },
        };
        findByIdMock.mockReturnValue({ populate: vi.fn().mockResolvedValue(pendingReport) });
        findOneAndUpdateMock.mockImplementation((filter) => {
            const pendingBranch = filter.$or.find((b) => b.status === 'pending');
            expect(pendingBranch.$or).toContainEqual({ possibleFatalitiesObserved: true });
            const updatedDoc = {
                ...pendingReport,
                status: 'responding',
                responders: [{ user: 'resp-1', unitName: 'MDRRMO - Cajidiocan', unitType: 'MDRRMO' }],
                save: vi.fn().mockResolvedValue(true),
                populate: vi.fn().mockResolvedValue(true),
                toObject() { return { ...pendingReport, status: 'responding', responders: this.responders }; },
            };
            return {
                populate: vi.fn().mockResolvedValue(updatedDoc),
            };
        });

        const req = {
            params: { id: pendingReport._id },
            body: { unitName: 'MDRRMO - Cajidiocan', unitType: 'MDRRMO' },
            user: { _id: 'resp-1', name: 'Ramon', role: 'responder', agency: 'MDRRMO', assignedMunicipality: 'Cajidiocan' },
            app: { get: vi.fn().mockReturnValue(createIo()) },
        };
        const res = createRes();

        await respondToReport(req, res);

        expect(res.status).not.toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });

    test('resolveReport requires injured and fatalities (explicit 0 allowed, blank blocked), optional missing, and stamps recordedBy/recordedAt', async () => {
        const makeDoc = (overrides = {}) => ({
            _id: '507f1f77bcf86cd799439022',
            status: 'responding',
            municipalityName: 'Cajidiocan',
            address: 'Poblacion',
            respondedBy: 'resp-1',
            responders: [{ user: 'resp-1', unitName: 'MDRRMO', unitType: 'MDRRMO' }],
            possibleFatalitiesObserved: true,
            casualties: { injured: 1, fatalities: null, missing: null, recordedBy: null, recordedAt: null },
            reporter: { _id: 'rep-1', notificationPreferences: { email: false } },
            save: vi.fn().mockResolvedValue(true),
            populate: vi.fn().mockResolvedValue(true),
            ...overrides,
        });

        // Blank fatalities -> 400
        const blankDoc = makeDoc();
        findByIdMock.mockReturnValue({ populate: vi.fn().mockResolvedValue(blankDoc) });
        const blankRes = createRes();
        await resolveReport({
            params: { id: blankDoc._id },
            body: { resolutionNotes: 'Done', casualties: { injured: 0, fatalities: '' } },
            user: { _id: 'resp-1', role: 'responder', agency: 'MDRRMO', assignedMunicipality: 'Cajidiocan' },
            app: { get: vi.fn().mockReturnValue(createIo()) },
        }, blankRes);
        expect(blankRes.status).toHaveBeenCalledWith(400);
        expect(blankRes.json).toHaveBeenCalledWith(expect.objectContaining({
            success: false,
            message: expect.stringMatching(/fatalities count is required/i),
        }));
        expect(blankDoc.save).not.toHaveBeenCalled();

        // Edge case: toggle ON, responder confirms explicit 0 fatalities and leaves missing blank
        const zeroConfirmedDoc = makeDoc({ possibleFatalitiesObserved: true });
        findByIdMock.mockReturnValue({ populate: vi.fn().mockResolvedValue(zeroConfirmedDoc) });
        const zeroRes = createRes();
        await resolveReport({
            params: { id: zeroConfirmedDoc._id },
            body: { resolutionNotes: 'All victims alive', casualties: { injured: 1, fatalities: 0, missing: '' } },
            user: { _id: 'resp-1', role: 'responder', agency: 'MDRRMO', assignedMunicipality: 'Cajidiocan' },
            app: { get: vi.fn().mockReturnValue(createIo()) },
        }, zeroRes);
        expect(zeroRes.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
        expect(zeroConfirmedDoc.casualties.injured).toBe(1);
        expect(zeroConfirmedDoc.casualties.fatalities).toBe(0);
        expect(zeroConfirmedDoc.casualties.missing).toBeNull();
        expect(zeroConfirmedDoc.casualties.recordedBy).toBe('resp-1');
        expect(zeroConfirmedDoc.casualties.recordedAt).toBeInstanceOf(Date);
        expect(zeroConfirmedDoc.possibleFatalitiesObserved).toBe(true); // history preserved

        // Edge case: toggle OFF, responder finds fatalities at scene
        const foundFatalitiesDoc = makeDoc({ possibleFatalitiesObserved: false });
        findByIdMock.mockReturnValue({ populate: vi.fn().mockResolvedValue(foundFatalitiesDoc) });
        const foundRes = createRes();
        await resolveReport({
            params: { id: foundFatalitiesDoc._id },
            body: { resolutionNotes: 'Confirmed fatalities on scene', casualties: { injured: 0, fatalities: 2, missing: 0 } },
            user: { _id: 'resp-1', role: 'responder', agency: 'MDRRMO', assignedMunicipality: 'Cajidiocan' },
            app: { get: vi.fn().mockReturnValue(createIo()) },
        }, foundRes);
        expect(foundRes.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
        expect(foundFatalitiesDoc.casualties).toEqual(expect.objectContaining({
            injured: 0,
            fatalities: 2,
            missing: 0,
            recordedBy: 'resp-1',
            recordedAt: expect.any(Date),
        }));
    });

    test('validation middleware refuses admin fatalities/missing on verify and blank casualties on resolve, while allowing legacy create payloads', async () => {
        const app = express();
        app.use(express.json());
        app.post('/reports', validateCreateReport, (_req, res) => res.sendStatus(204));
        app.put('/reports/:id/verify', validateVerifyReport, (_req, res) => res.sendStatus(204));
        app.put('/reports/:id/resolve', validateResolveReport, (_req, res) => res.sendStatus(204));

        // Legacy create payload with fatalities/missing succeeds
        await request(app).post('/reports').send({
            incidentCategory: 'accident',
            incidentType: 'vehicular',
            incidentTime: new Date(Date.now() - 60_000).toISOString(),
            address: 'Poblacion, Cajidiocan',
            casualties: { injured: 1, fatalities: 2, missing: 1 },
        }).expect(204);

        // Admin verify with fatalities or missing is refused (400)
        const verifyFatalitiesRes = await request(app)
            .put('/reports/507f1f77bcf86cd799439011/verify')
            .send({ status: 'verified', casualties: { injured: 2, fatalities: 1 } })
            .expect(400);
        expect(verifyFatalitiesRes.body.errors).toContainEqual(expect.objectContaining({
            field: 'casualties.fatalities',
            message: expect.stringMatching(/Only responders/i),
        }));

        await request(app)
            .put('/reports/507f1f77bcf86cd799439011/verify')
            .send({ status: 'verified', casualties: { missing: 0 } })
            .expect(400);

        // Admin verify with injured only succeeds
        await request(app)
            .put('/reports/507f1f77bcf86cd799439011/verify')
            .send({ status: 'verified', casualties: { injured: 3 } })
            .expect(204);

        // Resolve with blank fatalities fails; explicit zeros pass
        await request(app)
            .put('/reports/507f1f77bcf86cd799439011/resolve')
            .send({ resolutionNotes: 'Cleared', casualties: { injured: 0, fatalities: '' } })
            .expect(400);

        await request(app)
            .put('/reports/507f1f77bcf86cd799439011/resolve')
            .send({ resolutionNotes: 'Cleared', casualties: { injured: 0, fatalities: 0 } })
            .expect(204);

        expect(normalizeVerifyCasualtyCorrection({ fatalities: 0 }).ok).toBe(false);
        expect(parseOfficialResolutionCasualties({ casualties: { injured: 0, fatalities: 0 } }).ok).toBe(true);
    });

    test('analytics totals count responder-recorded official casualties only and exclude reporter injured, toggle, and legacy resolved reports', async () => {
        const docs = [
            // 1. Official responder-resolved report: MUST be counted in totals
            {
                _id: 'official',
                status: 'resolved',
                municipalityName: 'Cajidiocan',
                barangay: 'Poblacion',
                possibleFatalitiesObserved: false,
                casualties: {
                    injured: 2,
                    fatalities: 1,
                    missing: 0,
                    recordedBy: 'resp-1',
                    recordedAt: new Date('2026-09-08T04:00:00Z'),
                },
            },
            // 2. Unresolved verified report with reporter injured + toggle on:
            //    incident count +1, casualty totals +0
            {
                _id: 'unresolved-reporter',
                status: 'verified',
                municipalityName: 'Cajidiocan',
                barangay: 'Poblacion',
                possibleFatalitiesObserved: true,
                casualties: {
                    injured: 5,
                    fatalities: null,
                    missing: null,
                    recordedBy: null,
                    recordedAt: null,
                },
            },
            // 3. Legacy resolved report (pre-split, no recordedBy/recordedAt):
            //    incident count +1, casualty totals +0, stored fields preserved untouched
            {
                _id: 'legacy-resolved',
                status: 'resolved',
                municipalityName: 'Cajidiocan',
                barangay: 'Poblacion',
                casualties: {
                    injured: 4,
                    fatalities: 2,
                    missing: 1,
                },
            },
        ];

        aggregateMock.mockImplementation(async (pipeline) => {
            const groupStage = pipeline.find((s) => s.$group);
            if (!groupStage || groupStage.$group.injured === undefined) return [];
            const row = {
                _id: 'poblacion',
                barangay: 'Poblacion',
                count: docs.length,
                injured: docs.reduce((s, d) => s + (Number(evalExpr(d, groupStage.$group.injured.$sum)) || 0), 0),
                fatalities: docs.reduce((s, d) => s + (Number(evalExpr(d, groupStage.$group.fatalities.$sum)) || 0), 0),
                missing: docs.reduce((s, d) => s + (Number(evalExpr(d, groupStage.$group.missing.$sum)) || 0), 0),
            };
            return [row];
        });

        const adminRes = createRes();
        await getAdminAnalytics({ user: { _id: 'admin-1', role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' } }, adminRes);
        const adminRow = adminRes.json.mock.calls[0][0].data.reportsByBarangay[0];
        expect(adminRow).toEqual({ barangay: 'Poblacion', count: 3, injured: 2, fatalities: 1, missing: 0 });

        const responderRes = createRes();
        await getResponderAnalytics({ user: { _id: 'resp-1', role: 'responder', assignedMunicipality: 'Cajidiocan' } }, responderRes);
        const responderRow = responderRes.json.mock.calls[0][0].data.reportsByBarangay[0];
        expect(responderRow).toEqual({ barangay: 'Poblacion', count: 3, injured: 2, fatalities: 1, missing: 0 });

        // D7 analytics_view pipeline also evaluates official-only casualtyTotal
        const viewPipeline = buildAnalyticsViewPipeline();
        const addFields = viewPipeline.find((s) => s.$addFields).$addFields;
        expect(evalExpr(docs[0], addFields.casualtyTotal)).toBe(3); // 2 + 1 + 0
        expect(evalExpr(docs[1], addFields.casualtyTotal)).toBe(0); // unresolved
        expect(evalExpr(docs[2], addFields.casualtyTotal)).toBe(0); // legacy
        expect(evalExpr(docs[2], OFFICIAL_CASUALTY_EXPR)).toBe(false);
        // Legacy stored values were never mutated
        expect(docs[2].casualties).toEqual({ injured: 4, fatalities: 2, missing: 1 });
    });

    test('public serializer and public socket broadcast leak no toggle and no fatality/missing numbers pre-resolution, while responder alerts include warning', () => {
        const preResolutionReport = {
            _id: 'report-pre',
            status: 'verified',
            severity: 'moderate',
            municipalityName: 'Cajidiocan',
            address: 'Poblacion Road',
            incidentCategory: 'accident',
            incidentType: 'vehicular',
            possibleFatalitiesObserved: true,
            casualties: { injured: 2, fatalities: 1, missing: 1, recordedBy: null, recordedAt: null },
        };

        const publicPre = toPublicReport(preResolutionReport);
        expect(publicPre).not.toHaveProperty('possibleFatalitiesObserved');
        expect(publicPre.casualties).toEqual({ injured: 2, fatalities: null, missing: null, recordedAt: null });

        const operationalPre = toOperationalReportSummary(preResolutionReport);
        expect(operationalPre.possibleFatalitiesObserved).toBe(true);

        const io = createIo();
        broadcastReportVerified(io, preResolutionReport);
        const publicVerifiedPayload = io.emit.mock.calls.find(([ev]) => ev === 'reportVerified')[1];
        expect(publicVerifiedPayload).not.toHaveProperty('possibleFatalitiesObserved');
        expect(publicVerifiedPayload.casualties).toEqual({ injured: 2, fatalities: null, missing: null, recordedAt: null });

        broadcastVerifiedReportToResponders(io, preResolutionReport, 'Cajidiocan');
        const responderVerifiedPayload = io.roomEmit.mock.calls.find(([ev]) => ev === 'reportVerifiedAlert')[1];
        expect(responderVerifiedPayload.possibleFatalitiesObserved).toBe(true);

        // Push template carries responder warning when toggle is on
        expect(pushTemplates.newReport(preResolutionReport).message).toMatch(/Possible fatalities reported; confirm on scene/i);

        // After resolution with official responder casualties: public sees official counts (still no toggle, no recordedBy)
        const resolvedAt = new Date('2026-09-08T05:00:00Z');
        const resolvedReport = {
            ...preResolutionReport,
            status: 'resolved',
            casualties: { injured: 2, fatalities: 0, missing: null, recordedBy: { _id: 'resp-1', name: 'Ramon', agency: 'MDRRMO' }, recordedAt: resolvedAt },
        };
        const publicPost = toPublicReport(resolvedReport);
        expect(publicPost).not.toHaveProperty('possibleFatalitiesObserved');
        expect(publicPost.casualties).toEqual({ injured: 2, fatalities: 0, missing: null, recordedAt: resolvedAt });
        expect(publicPost.casualties).not.toHaveProperty('recordedBy');

        const operationalPost = toOperationalReport(resolvedReport);
        expect(operationalPost.casualties.recordedBy).toMatchObject({ id: 'resp-1', name: 'Ramon', agency: 'MDRRMO' });
        expect(operationalPost.casualties.recordedAt).toEqual(resolvedAt);
    });
});
