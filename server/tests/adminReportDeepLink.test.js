import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('../models/User.js', () => ({ default: {} }));
vi.mock('../models/Report.js', () => ({
    default: {
        find: vi.fn(),
        countDocuments: vi.fn(),
        // The queue derives its per-status counters from one $group instead of
        // six separate countDocuments calls.
        aggregate: vi.fn(),
    },
}));
vi.mock('../models/Municipality.js', () => ({ default: {} }));
vi.mock('../models/Notification.js', () => ({ default: {} }));
vi.mock('../models/AuthSession.js', () => ({ default: {} }));
vi.mock('../services/emailService.js', () => ({
    sendVerificationEmail: vi.fn(),
    sendReportStatusEmail: vi.fn(),
}));
vi.mock('../services/pushService.js', () => ({
    sendPushToUser: vi.fn(),
    pushTemplates: {},
}));
vi.mock('../services/socketService.js', () => ({
    broadcastReportRejected: vi.fn(),
    broadcastReportResolved: vi.fn(),
    broadcastReportVerified: vi.fn(),
    broadcastVerifiedReportToResponders: vi.fn(),
}));
vi.mock('../services/gridFsService.js', () => ({ deleteGridFsFilesByUrls: vi.fn() }));

const { getAllReports } = await import('../controllers/adminController.js');
const { default: Report } = await import('../models/Report.js');

const createResponse = () => {
    const response = {};
    response.status = vi.fn(() => response);
    response.json = vi.fn(() => response);
    return response;
};

describe('municipality-scoped incident notification deep links', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    test('rejects malformed report identifiers before querying MongoDB', async () => {
        const request = {
            query: { reportId: '../admin/users' },
            user: { role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' },
        };
        const response = createResponse();

        await getAllReports(request, response);

        expect(response.status).toHaveBeenCalledWith(400);
        expect(Report.find).not.toHaveBeenCalled();
    });

    test('combines a valid report ID with the authenticated municipality scope', async () => {
        const reportId = '64b100000000000000000001';
        const queryChain = {
            populate: vi.fn(),
            sort: vi.fn(),
            limit: vi.fn(),
            skip: vi.fn(),
            maxTimeMS: vi.fn(),
            lean: vi.fn().mockResolvedValue([]),
        };
        queryChain.populate.mockReturnValue(queryChain);
        queryChain.sort.mockReturnValue(queryChain);
        queryChain.limit.mockReturnValue(queryChain);
        queryChain.skip.mockReturnValue(queryChain);
        queryChain.maxTimeMS.mockReturnValue(queryChain);
        Report.find.mockReturnValue(queryChain);
        Report.countDocuments.mockReturnValue({ maxTimeMS: vi.fn().mockResolvedValue(0) });
        Report.aggregate.mockReturnValue({ option: vi.fn().mockResolvedValue([]) });
        const request = {
            query: { reportId },
            user: { role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' },
        };
        const response = createResponse();

        await getAllReports(request, response);

        expect(Report.find).toHaveBeenCalledWith(expect.objectContaining({
            _id: reportId,
            $and: [{
                $or: [
                    {
                        $and: [
                            {
                                $or: [
                                    { municipalityName: 'Cajidiocan' },
                                    { originalMunicipalityName: 'Cajidiocan' },
                                    { 'transferHistory.fromMunicipalityName': 'Cajidiocan' },
                                ],
                            },
                            { hiddenFromMunicipalities: { $ne: 'Cajidiocan' } },
                        ],
                    },
                    {
                        transferHistory: {
                            $elemMatch: {
                                toMunicipalityName: 'Cajidiocan',
                                decision: 'pending',
                            },
                        },
                    },
                ],
            }],
        }));
        expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    });

    test('filters the available responder queue before pagination and excludes reporter contact data', async () => {
        const queryChain = {
            populate: vi.fn(),
            sort: vi.fn(),
            limit: vi.fn(),
            skip: vi.fn(),
            maxTimeMS: vi.fn(),
            lean: vi.fn().mockResolvedValue([]),
        };
        queryChain.populate.mockReturnValue(queryChain);
        queryChain.sort.mockReturnValue(queryChain);
        queryChain.limit.mockReturnValue(queryChain);
        queryChain.skip.mockReturnValue(queryChain);
        queryChain.maxTimeMS.mockReturnValue(queryChain);
        Report.find.mockReturnValue(queryChain);
        Report.countDocuments.mockReturnValue({ maxTimeMS: vi.fn().mockResolvedValue(0) });
        Report.aggregate.mockReturnValue({ option: vi.fn().mockResolvedValue([]) });
        const request = {
            query: { responderView: 'available', page: '2', limit: '500' },
            user: {
                _id: '64b100000000000000000099',
                role: 'responder',
                assignedMunicipality: 'Magdiwang',
            },
        };
        const response = createResponse();

        await getAllReports(request, response);

        expect(Report.find).toHaveBeenCalledWith(expect.objectContaining({
            municipalityName: 'Magdiwang',
            $and: expect.arrayContaining([
                {
                    $and: [
                        {
                            $or: [
                                { municipalityName: 'Magdiwang' },
                                { originalMunicipalityName: 'Magdiwang' },
                                { 'transferHistory.fromMunicipalityName': 'Magdiwang' },
                            ],
                        },
                        { hiddenFromMunicipalities: { $ne: 'Magdiwang' } },
                    ],
                },
                {
                    $or: [
                        { status: 'transferred' },
                        {
                            status: 'verified',
                            respondedBy: null,
                            'responders.0': { $exists: false },
                        },
                        // The dispatch queue is the monitoring surface:
                        // every pending report is listed here.
                        { status: 'pending' },
                    ],
                },
            ]),
        }));
        expect(queryChain.populate).toHaveBeenCalledWith('reporter', 'name isVerified');
        expect(queryChain.limit).toHaveBeenCalledWith(100);
        expect(queryChain.skip).toHaveBeenCalledWith(100);
    });

    test('filters the municipal active responder view to active statuses plus respondable pending reports', async () => {
        const queryChain = {
            populate: vi.fn(),
            sort: vi.fn(),
            limit: vi.fn(),
            skip: vi.fn(),
            maxTimeMS: vi.fn(),
            lean: vi.fn().mockResolvedValue([]),
        };
        queryChain.populate.mockReturnValue(queryChain);
        queryChain.sort.mockReturnValue(queryChain);
        queryChain.limit.mockReturnValue(queryChain);
        queryChain.skip.mockReturnValue(queryChain);
        queryChain.maxTimeMS.mockReturnValue(queryChain);
        Report.find.mockReturnValue(queryChain);
        Report.countDocuments.mockReturnValue({ maxTimeMS: vi.fn().mockResolvedValue(0) });
        Report.aggregate.mockReturnValue({ option: vi.fn().mockResolvedValue([]) });
        const request = {
            query: { responderView: 'municipalActive' },
            user: {
                _id: '64b100000000000000000099',
                role: 'responder',
                assignedMunicipality: 'Magdiwang',
            },
        };
        const response = createResponse();

        await getAllReports(request, response);

        expect(Report.find).toHaveBeenCalledWith(expect.objectContaining({
            municipalityName: 'Magdiwang',
            $and: [
                {
                    $and: [
                        {
                            $or: [
                                { municipalityName: 'Magdiwang' },
                                { originalMunicipalityName: 'Magdiwang' },
                                { 'transferHistory.fromMunicipalityName': 'Magdiwang' },
                            ],
                        },
                        { hiddenFromMunicipalities: { $ne: 'Magdiwang' } },
                    ],
                },
                {
                    $or: [
                        { status: { $in: ['verified', 'transferred', 'responding'] } },
                        {
                            // Respondable pending: the same casualty-or-
                            // window condition respondToReport enforces.
                            // The cutoff is computed from the dispatch
                            // policy at request time, so only its shape is
                            // pinned here; behavior is fixture-tested in
                            // responderWaitingWork.test.js.
                            status: 'pending',
                            $or: [
                                { 'casualties.injured': { $gt: 0 } },
                                { 'casualties.fatalities': { $gt: 0 } },
                                { 'casualties.missing': { $gt: 0 } },
                                { createdAt: { $lte: expect.any(Date) } },
                            ],
                        },
                    ],
                },
            ],
        }));
    });
});
