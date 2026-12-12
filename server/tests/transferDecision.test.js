import { beforeEach, describe, expect, test, vi as jest } from 'vitest';

jest.mock('../models/Report.js', () => ({
    default: {
        findById: jest.fn(),
        findOneAndUpdate: jest.fn(),
    },
}));

jest.mock('../models/User.js', () => ({
    default: {
        find: jest.fn(),
    },
}));

jest.mock('../models/Municipality.js', () => ({
    default: {
        findById: jest.fn(),
    },
}));

jest.mock('../models/Notification.js', () => ({
    default: {
        createAndSend: jest.fn().mockResolvedValue({}),
    },
}));

jest.mock('../services/emailService.js', () => ({
    sendVerificationEmail: jest.fn(),
    sendReportStatusEmail: jest.fn(),
    sendResponderInvitationEmail: jest.fn(),
}));

jest.mock('../services/pushService.js', () => ({
    sendPushToUser: jest.fn(),
    pushTemplates: {},
}));

jest.mock('../services/socketService.js', () => ({
    broadcastVerifiedReportToResponders: jest.fn(),
    broadcastReportVerified: jest.fn(),
    broadcastReportRejected: jest.fn(),
    broadcastReportResolved: jest.fn(),
    broadcastReportTransfer: jest.fn(),
    broadcastTransferRequested: jest.fn(),
    broadcastTransferDecided: jest.fn(),
}));

const {
    decideTransfer,
    deleteReport,
    verifyReport,
} = await import('../controllers/adminController.js');
const { validateTransferDecision } = await import('../middleware/validate.js');
const { default: Report } = await import('../models/Report.js');
const { default: User } = await import('../models/User.js');
const { default: Notification } = await import('../models/Notification.js');
const {
    broadcastReportTransfer,
    broadcastTransferDecided,
} = await import('../services/socketService.js');

const createRes = () => {
    const res = {};
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    return res;
};

const createReport = (overrides = {}) => ({
    _id: 'report-1',
    address: 'Boundary Road',
    status: 'verified',
    municipality: 'muni-cajidiocan',
    municipalityName: 'Cajidiocan',
    originalMunicipality: undefined,
    originalMunicipalityName: undefined,
    responders: [],
    respondedBy: null,
    reporter: { _id: 'reporter-1', name: 'Citizen', notificationPreferences: { browserPush: false } },
    transferHistory: [{
        _id: 'transfer-1',
        fromMunicipality: 'muni-cajidiocan',
        fromMunicipalityName: 'Cajidiocan',
        toMunicipality: 'muni-magdiwang',
        toMunicipalityName: 'Magdiwang',
        reason: 'Closer to Magdiwang emergency station',
        transferredBy: 'origin-admin',
        transferredAt: new Date('2026-07-18T08:00:00.000Z'),
        decision: 'pending',
        decidedBy: null,
        decidedAt: null,
        decisionReason: '',
        acknowledgedBy: null,
        acknowledgedAt: null,
    }],
    deleteOne: jest.fn().mockResolvedValue({}),
    populate: jest.fn().mockResolvedValue({}),
    ...overrides,
});

const mockFindByIdResult = (report) => {
    const populate = jest.fn().mockResolvedValue(report);
    const lean = jest.fn().mockResolvedValue(report);
    const select = jest.fn().mockReturnValue({ lean });
    Report.findById.mockReturnValue({ populate, select });
};

const applyAtomicTransferDecision = (report) => {
    Report.findOneAndUpdate.mockImplementation((filter, update) => {
        const idOk = String(filter?._id) === String(report._id);
        const elem = filter?.transferHistory?.$elemMatch;
        const entryIndex = (report.transferHistory || []).findIndex((entry) => (
            (!elem?._id || String(entry?._id) === String(elem._id))
            && entry?.decision === elem?.decision
            && !entry?.acknowledgedAt
            && !entry?.decidedAt
        ));
        const statusOk = Array.isArray(filter?.status?.$in)
            ? filter.status.$in.includes(report.status)
            : true;
        const clauseOk = (clause) => (clause?.$or || []).some((cond) => {
            const [field, op] = Object.entries(cond)[0];
            if (op?.$exists === false) return report[field] === undefined;
            if (op?.$size !== undefined) return Array.isArray(report[field]) && report[field].length === op.$size;
            if (op === null) return report[field] == null;
            return false;
        });
        const responseOk = (filter?.$and || []).every(clauseOk);
        const matched = idOk && entryIndex !== -1 && statusOk && responseOk;

        if (matched && update?.$set) {
            const targetEntry = { ...report.transferHistory[entryIndex] };
            for (const [key, value] of Object.entries(update.$set)) {
                if (key.startsWith('transferHistory.$.')) {
                    const subKey = key.replace('transferHistory.$.', '');
                    targetEntry[subKey] = value;
                } else {
                    report[key] = value;
                }
            }
            report.transferHistory = report.transferHistory.map((entry, idx) => (
                idx === entryIndex ? targetEntry : entry
            ));
        }

        return {
            populate: jest.fn().mockResolvedValue(matched ? report : null),
        };
    });
};

const runValidationChain = async (chain, { body = {}, params = { id: '64b000000000000000000001' } } = {}) => {
    const req = { body, params, query: {} };
    const res = createRes();

    for (const middleware of chain) {
        let advanced = false;
        await middleware(req, res, () => {
            advanced = true;
        });
        if (!advanced) break;
    }

    return { req, res, passed: res.status.mock.calls.length === 0 };
};

describe('decideTransfer controller', () => {
    let req;
    let res;
    let io;

    beforeEach(() => {
        jest.clearAllMocks();
        io = { emit: jest.fn(), to: jest.fn(() => ({ emit: jest.fn() })) };
        req = {
            params: { id: 'report-1' },
            body: { decision: 'approved' },
            user: {
                _id: 'target-admin',
                name: 'Magdiwang Admin',
                role: 'municipal_admin',
                assignedMunicipality: 'Magdiwang',
            },
            app: { get: jest.fn().mockReturnValue(io) },
        };
        res = createRes();
        User.find.mockReturnValue({
            select: jest.fn().mockResolvedValue([]),
        });
    });

    test('approves pending transfer, moves ownership, sets decision & acknowledgement fields, broadcasts, and alerts responders and origin admin', async () => {
        const report = createReport();
        mockFindByIdResult(report);
        applyAtomicTransferDecision(report);

        User.find.mockImplementation((query) => ({
            select: jest.fn().mockResolvedValue(
                query.role === 'responder'
                    ? [{ _id: 'target-responder-1' }]
                    : [{ _id: 'origin-admin-2' }]
            ),
        }));

        await decideTransfer(req, res);

        const updatedEntry = report.transferHistory[0];
        expect(report.municipality).toBe('muni-magdiwang');
        expect(report.municipalityName).toBe('Magdiwang');
        expect(report.originalMunicipality).toBe('muni-cajidiocan');
        expect(report.originalMunicipalityName).toBe('Cajidiocan');
        expect(report.status).toBe('transferred');

        expect(updatedEntry.decision).toBe('approved');
        expect(updatedEntry.decidedBy).toBe('target-admin');
        expect(updatedEntry.decidedAt).toBeInstanceOf(Date);
        expect(updatedEntry.acknowledgedBy).toBe('target-admin');
        expect(updatedEntry.acknowledgedAt).toBeInstanceOf(Date);

        expect(broadcastReportTransfer).toHaveBeenCalledWith(
            io,
            report,
            'Cajidiocan',
            'Magdiwang',
            'Closer to Magdiwang emergency station'
        );
        expect(broadcastTransferDecided).toHaveBeenCalledWith(io, report, updatedEntry);

        expect(User.find).toHaveBeenCalledWith({
            role: 'responder',
            assignedMunicipality: 'Magdiwang',
        });
        expect(User.find).toHaveBeenCalledWith({
            role: 'municipal_admin',
            assignedMunicipality: 'Cajidiocan',
        });

        expect(Notification.createAndSend).toHaveBeenCalledWith(
            expect.objectContaining({
                recipient: 'target-responder-1',
                type: 'report_transferred',
                data: expect.objectContaining({ reportId: 'report-1' }),
            }),
            io
        );
        expect(Notification.createAndSend).toHaveBeenCalledWith(
            expect.objectContaining({
                recipient: 'origin-admin-2',
                type: 'report_transfer_approved',
                data: expect.objectContaining({ reportId: 'report-1', decision: 'approved' }),
            }),
            io
        );
        expect(Notification.createAndSend).toHaveBeenCalledWith(
            expect.objectContaining({
                recipient: 'origin-admin',
                type: 'report_transfer_approved',
            }),
            io
        );

        expect(res.status).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            message: 'Transfer request approved. Incident assigned to Magdiwang.',
            data: report,
        });
    });

    test('disapproves pending transfer, keeps origin ownership and status untouched, emits transferDecided only, and notifies origin with reason', async () => {
        const report = createReport();
        mockFindByIdResult(report);
        applyAtomicTransferDecision(report);

        req.body = {
            decision: 'disapproved',
            reason: '   Incident lies inside Cajidiocan jurisdiction   ',
        };
        User.find.mockReturnValue({
            select: jest.fn().mockResolvedValue([{ _id: 'origin-admin' }]),
        });

        await decideTransfer(req, res);

        const updatedEntry = report.transferHistory[0];
        expect(report.municipality).toBe('muni-cajidiocan');
        expect(report.municipalityName).toBe('Cajidiocan');
        expect(report.originalMunicipality).toBeUndefined();
        expect(report.originalMunicipalityName).toBeUndefined();
        expect(report.status).toBe('verified');

        expect(updatedEntry.decision).toBe('disapproved');
        expect(updatedEntry.decidedBy).toBe('target-admin');
        expect(updatedEntry.decidedAt).toBeInstanceOf(Date);
        expect(updatedEntry.decisionReason).toBe('Incident lies inside Cajidiocan jurisdiction');
        expect(updatedEntry.acknowledgedBy).toBeNull();
        expect(updatedEntry.acknowledgedAt).toBeNull();

        expect(broadcastReportTransfer).not.toHaveBeenCalled();
        expect(broadcastTransferDecided).toHaveBeenCalledWith(io, report, updatedEntry);

        expect(Notification.createAndSend).toHaveBeenCalledTimes(1);
        expect(Notification.createAndSend).toHaveBeenCalledWith(
            expect.objectContaining({
                recipient: 'origin-admin',
                type: 'report_transfer_disapproved',
                message: expect.stringContaining('Incident lies inside Cajidiocan jurisdiction'),
                data: expect.objectContaining({
                    reportId: 'report-1',
                    reason: 'Incident lies inside Cajidiocan jurisdiction',
                    decision: 'disapproved',
                }),
            }),
            io
        );

        expect(res.json).toHaveBeenCalledWith({
            success: true,
            message: 'Transfer request disapproved. Incident remains with Cajidiocan.',
            data: report,
        });
    });

    test('allows current handling admin to cancel pending transfer, keeps ownership and status untouched, notifies target admin, and emits transferDecided', async () => {
        const report = createReport();
        mockFindByIdResult(report);
        applyAtomicTransferDecision(report);

        req.user = {
            _id: 'origin-admin',
            name: 'Cajidiocan Admin',
            role: 'municipal_admin',
            assignedMunicipality: 'Cajidiocan',
        };
        req.body = { decision: 'cancelled' };
        User.find.mockReturnValue({
            select: jest.fn().mockResolvedValue([{ _id: 'target-admin' }]),
        });

        await decideTransfer(req, res);

        const updatedEntry = report.transferHistory[0];
        expect(report.municipality).toBe('muni-cajidiocan');
        expect(report.municipalityName).toBe('Cajidiocan');
        expect(report.status).toBe('verified');
        expect(updatedEntry.decision).toBe('cancelled');
        expect(updatedEntry.decidedBy).toBe('origin-admin');
        expect(updatedEntry.decidedAt).toBeInstanceOf(Date);

        expect(broadcastReportTransfer).not.toHaveBeenCalled();
        expect(broadcastTransferDecided).toHaveBeenCalledWith(io, report, updatedEntry);

        expect(User.find).toHaveBeenCalledWith({
            role: 'municipal_admin',
            assignedMunicipality: 'Magdiwang',
        });
        expect(Notification.createAndSend).toHaveBeenCalledTimes(1);
        expect(Notification.createAndSend).toHaveBeenCalledWith(
            expect.objectContaining({
                recipient: 'target-admin',
                type: 'report_transfer_cancelled',
                data: expect.objectContaining({
                    reportId: 'report-1',
                    decision: 'cancelled',
                }),
            }),
            io
        );

        expect(res.json).toHaveBeenCalledWith({
            success: true,
            message: 'Transfer request cancelled.',
            data: report,
        });
    });

    test.each([
        ['outside municipal_admin', 'approved', { _id: 'san-fernando-admin', role: 'municipal_admin', assignedMunicipality: 'San Fernando' }],
        ['origin municipal_admin', 'approved', { _id: 'origin-admin', role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' }],
        ['responder in target municipality', 'disapproved', { _id: 'resp-1', role: 'responder', assignedMunicipality: 'Magdiwang' }],
        ['global admin without target assignment', 'disapproved', { _id: 'global-admin', role: 'admin' }],
    ])('returns 403 when %s attempts to %s a transfer request', async (_label, decision, actor) => {
        mockFindByIdResult(createReport());
        req.user = actor;
        req.body = decision === 'disapproved'
            ? { decision, reason: 'Unauthorized attempt to disapprove' }
            : { decision };

        await decideTransfer(req, res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'Only the target municipal administrator can approve or disapprove this transfer request',
        });
        expect(Report.findOneAndUpdate).not.toHaveBeenCalled();
        expect(broadcastTransferDecided).not.toHaveBeenCalled();
    });

    test.each([
        ['target municipal_admin', { _id: 'target-admin', role: 'municipal_admin', assignedMunicipality: 'Magdiwang' }],
        ['outside municipal_admin', { _id: 'san-fernando-admin', role: 'municipal_admin', assignedMunicipality: 'San Fernando' }],
        ['responder', { _id: 'resp-1', role: 'responder', assignedMunicipality: 'Cajidiocan' }],
    ])('returns 403 when %s attempts to cancel a transfer request', async (_label, actor) => {
        mockFindByIdResult(createReport());
        req.user = actor;
        req.body = { decision: 'cancelled' };

        await decideTransfer(req, res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'Only the current handling municipal administrator can cancel this transfer request',
        });
        expect(Report.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('returns 409 when there is no pending transfer request or on double decision', async () => {
        mockFindByIdResult(createReport({ transferHistory: [] }));
        await decideTransfer(req, res);
        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'No pending transfer request for this incident.',
        });

        jest.clearAllMocks();
        res = createRes();
        const alreadyApproved = createReport({
            transferHistory: [{
                _id: 'transfer-1',
                fromMunicipalityName: 'Cajidiocan',
                toMunicipalityName: 'Magdiwang',
                decision: 'approved',
                decidedAt: new Date('2026-07-18T08:10:00.000Z'),
            }],
        });
        mockFindByIdResult(alreadyApproved);
        await decideTransfer(req, res);
        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'No pending transfer request for this incident.',
        });

        jest.clearAllMocks();
        res = createRes();
        // Race condition: pre-read saw pending, atomic write missed because another caller decided first
        Report.findById.mockImplementation(() => ({
            populate: jest.fn().mockResolvedValue(createReport()),
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue({
                status: 'verified',
                transferHistory: [{ _id: 'transfer-1', decision: 'cancelled' }],
            }),
        }));
        Report.findOneAndUpdate.mockReturnValue({
            populate: jest.fn().mockResolvedValue(null),
        });
        await decideTransfer(req, res);
        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'Transfer request has already been decided.',
        });
        expect(broadcastReportTransfer).not.toHaveBeenCalled();
        expect(broadcastTransferDecided).not.toHaveBeenCalled();
    });

    test('returns 409 and keeps request pending when active response started between read and approve write', async () => {
        const preReadReport = createReport();
        Report.findById.mockImplementation(() => ({
            populate: jest.fn().mockResolvedValue(preReadReport),
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue({
                status: 'responding',
                responders: [{ user: 'responder-1' }],
                respondedBy: 'responder-1',
                transferHistory: [{ _id: 'transfer-1', decision: 'pending' }],
            }),
        }));
        Report.findOneAndUpdate.mockReturnValue({
            populate: jest.fn().mockResolvedValue(null),
        });

        await decideTransfer(req, res);

        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'Cannot approve transfer: an active response has already started.',
        });
        expect(preReadReport.transferHistory[0].decision).toBe('pending');
        expect(preReadReport.municipalityName).toBe('Cajidiocan');
        expect(broadcastReportTransfer).not.toHaveBeenCalled();
        expect(broadcastTransferDecided).not.toHaveBeenCalled();
    });

    test('treats legacy transfer entries without decision (or already moved/acknowledged) as approved and returns 409', async () => {
        const legacyNoDecision = createReport({
            status: 'transferred',
            municipalityName: 'Magdiwang',
            transferHistory: [{
                _id: 'transfer-legacy',
                fromMunicipalityName: 'Cajidiocan',
                toMunicipalityName: 'Magdiwang',
                transferredBy: 'origin-admin',
                transferredAt: new Date('2026-07-18T08:00:00.000Z'),
            }],
        });
        mockFindByIdResult(legacyNoDecision);

        await decideTransfer(req, res);

        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'No pending transfer request for this incident.',
        });
        expect(Report.findOneAndUpdate).not.toHaveBeenCalled();

        jest.clearAllMocks();
        res = createRes();
        const legacyHydratedDefault = createReport({
            status: 'transferred',
            municipalityName: 'Magdiwang',
            transferHistory: [{
                _id: 'transfer-legacy-2',
                fromMunicipalityName: 'Cajidiocan',
                toMunicipalityName: 'Magdiwang',
                decision: 'pending',
                acknowledgedAt: new Date('2026-07-18T08:05:00.000Z'),
            }],
        });
        mockFindByIdResult(legacyHydratedDefault);

        await decideTransfer(req, res);

        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'No pending transfer request for this incident.',
        });
    });

    test('blocks deleteReport and verifyReport rejection with 409 while a transfer request is pending', async () => {
        const pendingReport = createReport({ status: 'verified' });
        Report.findById.mockResolvedValue(pendingReport);
        const deleteReq = {
            params: { id: 'report-1' },
            user: {
                _id: 'origin-admin',
                role: 'municipal_admin',
                assignedMunicipality: 'Cajidiocan',
            },
            app: { get: jest.fn().mockReturnValue(io) },
        };
        const deleteRes = createRes();

        await deleteReport(deleteReq, deleteRes);

        expect(deleteRes.status).toHaveBeenCalledWith(409);
        expect(deleteRes.json).toHaveBeenCalledWith({
            success: false,
            message: 'Cannot delete a report while a transfer request is pending.',
        });
        expect(pendingReport.deleteOne).not.toHaveBeenCalled();

        jest.clearAllMocks();
        const rejectablePendingReport = createReport({ status: 'pending' });
        mockFindByIdResult(rejectablePendingReport);
        const rejectReq = {
            params: { id: 'report-1' },
            body: { status: 'rejected', rejectionReason: 'Duplicate report' },
            user: {
                _id: 'origin-admin',
                role: 'municipal_admin',
                assignedMunicipality: 'Cajidiocan',
            },
            app: { get: jest.fn().mockReturnValue(io) },
        };
        const rejectRes = createRes();

        await verifyReport(rejectReq, rejectRes);

        expect(rejectRes.status).toHaveBeenCalledWith(409);
        expect(rejectRes.json).toHaveBeenCalledWith({
            success: false,
            message: 'Cannot reject a report while a transfer request is pending.',
        });
        expect(Report.findOneAndUpdate).not.toHaveBeenCalled();
    });
});

describe('validateTransferDecision middleware', () => {
    test('accepts approved and cancelled without a reason', async () => {
        const approved = await runValidationChain(validateTransferDecision, {
            body: { decision: 'approved' },
        });
        expect(approved.passed).toBe(true);

        const cancelled = await runValidationChain(validateTransferDecision, {
            body: { decision: 'cancelled' },
        });
        expect(cancelled.passed).toBe(true);
    });

    test('requires a 10 to 1000 character trimmed reason for disapproved', async () => {
        const missing = await runValidationChain(validateTransferDecision, {
            body: { decision: 'disapproved' },
        });
        expect(missing.passed).toBe(false);
        expect(missing.res.status).toHaveBeenCalledWith(400);

        const blank = await runValidationChain(validateTransferDecision, {
            body: { decision: 'disapproved', reason: '         ' },
        });
        expect(blank.passed).toBe(false);
        expect(blank.res.status).toHaveBeenCalledWith(400);

        const tooShort = await runValidationChain(validateTransferDecision, {
            body: { decision: 'disapproved', reason: 'Too short' },
        });
        expect(tooShort.passed).toBe(false);
        expect(tooShort.res.status).toHaveBeenCalledWith(400);

        const paddedTooShort = await runValidationChain(validateTransferDecision, {
            body: { decision: 'disapproved', reason: '   123456789   ' },
        });
        expect(paddedTooShort.passed).toBe(false);
        expect(paddedTooShort.res.status).toHaveBeenCalledWith(400);

        const tooLong = await runValidationChain(validateTransferDecision, {
            body: { decision: 'disapproved', reason: 'a'.repeat(1001) },
        });
        expect(tooLong.passed).toBe(false);
        expect(tooLong.res.status).toHaveBeenCalledWith(400);

        const minBoundary = await runValidationChain(validateTransferDecision, {
            body: { decision: 'disapproved', reason: '  1234567890  ' },
        });
        expect(minBoundary.passed).toBe(true);

        const maxBoundary = await runValidationChain(validateTransferDecision, {
            body: { decision: 'disapproved', reason: 'a'.repeat(1000) },
        });
        expect(maxBoundary.passed).toBe(true);
    });
});
