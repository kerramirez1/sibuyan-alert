import { beforeEach, describe, expect, test, vi as jest } from 'vitest';

// Mock dependencies
jest.mock('../models/Report.js', () => ({
    default: {
        findById: jest.fn(),
        findOneAndUpdate: jest.fn(),
        updateOne: jest.fn(),
    },
}));

jest.mock('../models/Municipality.js', () => ({
    default: {
        findById: jest.fn(),
    },
}));

jest.mock('../models/User.js', () => ({
    default: {
        find: jest.fn(),
    },
}));

jest.mock('../models/Notification.js', () => ({
    default: {
        createAndSend: jest.fn().mockResolvedValue({}),
    },
}));

jest.mock('../services/socketService.js', () => ({
    broadcastVerifiedReportToResponders: jest.fn(),
    broadcastReportVerified: jest.fn(),
    broadcastReportRejected: jest.fn(),
    broadcastReportTransfer: jest.fn(),
    broadcastTransferRequested: jest.fn(),
    broadcastTransferDecided: jest.fn(),
    broadcastMultiUnitResponse: jest.fn(),
}));

const { transferReport, respondToReport } = await import('../controllers/adminController.js');
const { default: Report } = await import('../models/Report.js');
const { default: Municipality } = await import('../models/Municipality.js');
const { default: User } = await import('../models/User.js');
const { default: Notification } = await import('../models/Notification.js');
const {
    broadcastReportTransfer,
    broadcastTransferRequested,
} = await import('../services/socketService.js');

const createRes = () => {
    const res = {};
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    return res;
};

describe('transferReport controller', () => {
    let req;
    let res;
    let io;

    beforeEach(() => {
        jest.clearAllMocks();
        io = { emit: jest.fn(), to: jest.fn(() => ({ emit: jest.fn() })) };
        req = {
            params: { id: 'report123' },
            body: {
                targetMunicipalityId: 'muni456',
                reason: 'Geographically closer to Magdiwang station',
            },
            app: {
                get: jest.fn().mockReturnValue(io),
            },
            user: {
                _id: 'adminUser123',
                role: 'municipal_admin',
                assignedMunicipality: 'Cajidiocan',
            },
        };
        res = createRes();
    });

    test('returns 404 if report is not found', async () => {
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(null);

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                message: 'Report not found',
            })
        );
    });

    test('returns 400 if report status is not transferable', async () => {
        const mockReport = {
            status: 'pending', // Pending is not transferable
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(mockReport);

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                message: expect.stringContaining('Cannot transfer a report with status'),
            })
        );
    });

    test('returns 400 if report has an ongoing response', async () => {
        const mockReport = {
            status: 'responding',
            responders: [{ user: 'responder-1' }],
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(mockReport);

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                message: 'Cannot transfer an incident with an ongoing response.',
            })
        );
    });

    test('returns 403 if admin does not have access to current report municipality', async () => {
        const mockReport = {
            status: 'verified',
            municipalityName: 'Magdiwang', // Admin is assigned to Cajidiocan
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(mockReport);

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                message: expect.stringContaining('Not authorized to manage or transfer reports'),
            })
        );
    });

    test('returns 404 if target municipality does not exist', async () => {
        const mockReport = {
            status: 'verified',
            municipalityName: 'Cajidiocan',
            transferHistory: [],
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(mockReport);
        Municipality.findById.mockResolvedValue(null);

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                message: 'Target municipality not found',
            })
        );
    });

    test('returns 400 if transferring to the same municipality', async () => {
        const mockReport = {
            status: 'verified',
            municipality: 'muni123',
            municipalityName: 'Cajidiocan',
            transferHistory: [],
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(mockReport);

        const mockTargetMuni = {
            _id: 'muni123',
            name: 'Cajidiocan',
        };
        Municipality.findById.mockResolvedValue(mockTargetMuni);

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                message: 'Cannot transfer to the current handling municipality',
            })
        );
    });

    test('creates a pending transfer request without moving ownership, notifies only target municipal admins, and broadcasts transferRequested', async () => {
        const mockReport = {
            _id: 'report123',
            status: 'verified',
            municipality: 'muniCajidiocan',
            municipalityName: 'Cajidiocan',
            originalMunicipality: undefined,
            originalMunicipalityName: undefined,
            address: 'Coastal Road',
            transferHistory: [],
            responders: [],
            respondedBy: null,
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(mockReport);

        const mockTargetMuni = {
            _id: 'muniMagdiwang',
            name: 'Magdiwang',
        };
        Municipality.findById.mockResolvedValue(mockTargetMuni);
        User.find.mockReturnValue({
            select: jest.fn().mockResolvedValue([{ _id: 'targetAdmin1' }]),
        });

        // Emulates the atomic request claim: status/no-pending/no-active-response
        // filter and $push update applied to the in-memory mock report while
        // keeping ownership and status unchanged.
        Report.findOneAndUpdate.mockImplementation((filter, update) => {
            const statusOk = Array.isArray(filter?.status?.$in)
                ? filter.status.$in.includes(mockReport.status)
                : true;
            const idOk = filter?._id === undefined || String(filter._id) === String(mockReport._id);
            const noPendingOk = filter?.['transferHistory.decision']?.$ne === 'pending'
                ? !(mockReport.transferHistory || []).some((entry) => entry?.decision === 'pending')
                : true;
            const clauseOk = (clause) => (clause?.$or || []).some((cond) => {
                const [field, op] = Object.entries(cond)[0];
                if (op?.$exists === false) return mockReport[field] === undefined;
                if (op?.$size !== undefined) {
                    return Array.isArray(mockReport[field]) && mockReport[field].length === op.$size;
                }
                if (op === null) return mockReport[field] == null;
                return false;
            });
            const matched = statusOk && idOk && noPendingOk && (filter?.$and || []).every(clauseOk);
            if (matched) {
                const pushed = update?.$push?.transferHistory;
                if (pushed) {
                    mockReport.transferHistory = [...(mockReport.transferHistory || []), { ...pushed }];
                }
                if (update?.$set) {
                    Object.assign(mockReport, update.$set);
                }
            }
            return {
                populate: jest.fn().mockResolvedValue(matched ? mockReport : null),
            };
        });

        await transferReport(req, res);

        expect(mockReport.status).toBe('verified');
        expect(mockReport.municipality).toBe('muniCajidiocan');
        expect(mockReport.municipalityName).toBe('Cajidiocan');
        expect(mockReport.originalMunicipality).toBeUndefined();
        expect(mockReport.originalMunicipalityName).toBeUndefined();
        expect(mockReport.transferHistory).toHaveLength(1);
        expect(mockReport.transferHistory[0]).toEqual(
            expect.objectContaining({
                fromMunicipality: 'muniCajidiocan',
                fromMunicipalityName: 'Cajidiocan',
                toMunicipality: 'muniMagdiwang',
                toMunicipalityName: 'Magdiwang',
                reason: 'Geographically closer to Magdiwang station',
                transferredBy: 'adminUser123',
                decision: 'pending',
                decidedBy: null,
                decidedAt: null,
                decisionReason: '',
                acknowledgedBy: null,
                acknowledgedAt: null,
            })
        );
        expect(Report.findOneAndUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                _id: 'report123',
                status: { $in: ['verified', 'transferred'] },
                'transferHistory.decision': { $ne: 'pending' },
            }),
            {
                $push: {
                    transferHistory: expect.objectContaining({
                        decision: 'pending',
                        decidedBy: null,
                        decidedAt: null,
                        decisionReason: '',
                    }),
                },
            },
            { new: true }
        );
        expect(User.find).toHaveBeenCalledTimes(1);
        expect(User.find).toHaveBeenCalledWith({
            role: 'municipal_admin',
            assignedMunicipality: 'Magdiwang',
        });
        expect(Notification.createAndSend).toHaveBeenCalledTimes(1);
        expect(Notification.createAndSend).toHaveBeenCalledWith(
            expect.objectContaining({
                recipient: 'targetAdmin1',
                type: 'report_transfer_requested',
                data: expect.objectContaining({
                    reportId: 'report123',
                    fromMunicipality: 'Cajidiocan',
                    toMunicipality: 'Magdiwang',
                    decision: 'pending',
                }),
            }),
            io
        );
        expect(broadcastTransferRequested).toHaveBeenCalledWith(
            io,
            mockReport,
            mockReport.transferHistory[0]
        );
        expect(broadcastReportTransfer).not.toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalledWith(400);
        expect(res.status).not.toHaveBeenCalledWith(403);
        expect(res.status).not.toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            message: 'Transfer request sent to Magdiwang. Awaiting approval.',
            data: mockReport,
        });
    });

    test('returns 409 when a transfer request is already pending', async () => {
        const mockReport = {
            _id: 'report123',
            status: 'verified',
            municipality: 'muniCajidiocan',
            municipalityName: 'Cajidiocan',
            transferHistory: [{
                _id: 'transfer-1',
                fromMunicipalityName: 'Cajidiocan',
                toMunicipalityName: 'Magdiwang',
                decision: 'pending',
                decidedAt: null,
                acknowledgedAt: null,
            }],
            responders: [],
            respondedBy: null,
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
        });
        Report.findById().populate.mockResolvedValue(mockReport);

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'A transfer request for this incident is already awaiting a decision.',
        });
        expect(Report.findOneAndUpdate).not.toHaveBeenCalled();
        expect(broadcastTransferRequested).not.toHaveBeenCalled();
        expect(broadcastReportTransfer).not.toHaveBeenCalled();
        expect(Notification.createAndSend).not.toHaveBeenCalled();
    });

    test('returns 409 when a concurrent pending transfer request wins the atomic write', async () => {
        const mockReport = {
            _id: 'report123',
            status: 'verified',
            municipality: 'muniCajidiocan',
            municipalityName: 'Cajidiocan',
            transferHistory: [],
            responders: [],
            respondedBy: null,
        };
        Report.findById.mockImplementation(() => ({
            populate: jest.fn().mockResolvedValue(mockReport),
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue({
                status: 'verified',
                transferHistory: [{ decision: 'pending' }],
            }),
        }));
        Municipality.findById.mockResolvedValue({
            _id: 'muniMagdiwang',
            name: 'Magdiwang',
        });
        Report.findOneAndUpdate.mockReturnValue({
            populate: jest.fn().mockResolvedValue(null),
        });

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'A transfer request for this incident is already awaiting a decision.',
        });
        expect(broadcastTransferRequested).not.toHaveBeenCalled();
        expect(broadcastReportTransfer).not.toHaveBeenCalled();
    });

    test('returns 409 when a dispatch lands between the read and the atomic write', async () => {
        const mockReport = {
            _id: 'report123',
            status: 'verified',
            municipality: 'muniCajidiocan',
            municipalityName: 'Cajidiocan',
            transferHistory: [],
            responders: [],
            respondedBy: null,
        };
        // Pre-read sees a transferable report; the re-read in the loser
        // path sees the dispatch that landed in between.
        Report.findById.mockImplementation(() => ({
            populate: jest.fn().mockResolvedValue(mockReport),
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue({ status: 'responding', transferHistory: [] }),
        }));

        const mockTargetMuni = {
            _id: 'muniMagdiwang',
            name: 'Magdiwang',
        };
        Municipality.findById.mockResolvedValue(mockTargetMuni);

        // The atomic write misses: the report is no longer transferable.
        Report.findOneAndUpdate.mockReturnValue({
            populate: jest.fn().mockResolvedValue(null),
        });

        await transferReport(req, res);

        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({
                success: false,
                message: 'Cannot transfer a report with status "responding".',
            })
        );
        expect(broadcastTransferRequested).not.toHaveBeenCalled();
        expect(broadcastReportTransfer).not.toHaveBeenCalled();
    });

    test('allows a destination responder to accept a transferred report', async () => {
        const mockReport = {
            _id: 'report123',
            status: 'transferred',
            municipalityName: 'Magdiwang',
            address: 'Boundary Road',
            responders: [
                { user: 'originalResponder', unitName: 'MDRRMO - Cajidiocan', unitType: 'MDRRMO' },
            ],
            reporter: {
                _id: 'reporter1',
                notificationPreferences: { browserPush: false },
            },
            save: jest.fn().mockResolvedValue({}),
            toObject: jest.fn().mockReturnValue({ _id: 'report123' }),
        };
        Report.findById.mockReturnValue({
            populate: jest.fn().mockReturnThis(),
            select: jest.fn(() => ({ lean: jest.fn().mockResolvedValue({ status: mockReport.status }) })),
        });
        Report.findById().populate.mockResolvedValue(mockReport);
        // Emulates the atomic respond: duplicate-guard filter + $push/$set
        // applied to the in-memory mock report.
        Report.findOneAndUpdate.mockImplementation((filter, update) => {
            const statusOk = Array.isArray(filter?.status?.$in)
                ? filter.status.$in.includes(mockReport.status)
                : true;
            const dupGuard = filter?.responders?.$not?.$elemMatch;
            const isDuplicate = dupGuard
                ? (mockReport.responders || []).some(
                    (r) => String(r?.user) === String(dupGuard.user) && r?.unitName === dupGuard.unitName
                )
                : false;
            const matched = statusOk && !isDuplicate;
            if (matched) {
                const pushed = update?.$push?.responders;
                if (pushed) mockReport.responders = [...(mockReport.responders || []), { ...pushed }];
                Object.assign(mockReport, update?.$set || {});
            }
            return { populate: jest.fn().mockResolvedValue(matched ? mockReport : null) };
        });
        Report.updateOne.mockResolvedValue({ modifiedCount: 1 });
        User.find.mockReturnValue({
            select: jest.fn().mockResolvedValue([]),
        });
        req.user = {
            _id: 'destinationResponder',
            role: 'responder',
            agency: 'BFP',
            assignedMunicipality: 'Magdiwang',
            responderUnit: 'BFP - Magdiwang',
        };
        req.body = {};

        await respondToReport(req, res);

        expect(mockReport.status).toBe('responding');
        expect(mockReport.responders).toHaveLength(2);
        expect(mockReport.responders[1]).toEqual(
            expect.objectContaining({
                user: 'destinationResponder',
                unitName: 'BFP - Magdiwang',
                unitType: 'BFP',
            })
        );
        expect(mockReport.save).not.toHaveBeenCalled();
        expect(Report.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });
});
