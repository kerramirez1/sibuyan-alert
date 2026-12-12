import { describe, expect, test, vi as jest } from 'vitest';
import {
    broadcastMultiUnitResponse,
    broadcastReportResolved,
    broadcastReportVerified,
    broadcastReportTransfer,
    broadcastTransferRequested,
    broadcastTransferDecided,
} from '../services/socketService.js';

const createIo = () => {
    const roomEmit = jest.fn();
    const roomOperator = {
        emit: roomEmit,
        to: jest.fn(() => roomOperator),
    };

    return {
        emit: jest.fn(),
        to: jest.fn(() => roomOperator),
        roomEmit,
        roomTo: roomOperator.to,
    };
};

describe('socket report lifecycle events', () => {
    test('emits the canonical reportResponded event used by marker clients', () => {
        const io = createIo();
        const report = {
            _id: 'report1',
            municipalityName: 'Magdiwang',
            responders: [{ user: 'responder1' }],
        };
        const responder = {
            _id: 'responder1',
            name: 'BFP Responder',
            agency: 'BFP',
        };

        broadcastMultiUnitResponse(io, report, responder, 'BFP - Magdiwang', 'BFP');

        const publicPayload = io.emit.mock.calls.find(([event]) => event === 'reportResponded')[1];
        expect(publicPayload).toEqual(expect.objectContaining({
            id: 'report1',
            status: 'responding',
            municipalityName: 'Magdiwang',
            respondedBy: { agency: 'BFP' },
            respondingAgencies: ['BFP'],
        }));
        expect(JSON.stringify(publicPayload)).not.toContain('responder1');
        expect(JSON.stringify(publicPayload)).not.toContain('BFP Responder');
    });

    test('keeps the first response timestamp and responder when another unit joins', () => {
        const io = createIo();
        const firstRespondedAt = new Date('2026-07-17T10:05:00Z');
        const report = {
            _id: 'report1',
            municipalityName: 'Magdiwang',
            respondedBy: 'responder1',
            respondedAt: firstRespondedAt,
            responders: [
                { user: 'responder1', respondedAt: firstRespondedAt },
                { user: 'responder2', respondedAt: new Date('2026-07-17T10:20:00Z') },
            ],
        };

        broadcastMultiUnitResponse(
            io,
            report,
            { _id: 'responder2', name: 'Joining Unit', agency: 'PNP' },
            'PNP - Magdiwang',
            'PNP'
        );

        const payload = io.emit.mock.calls.find(([event]) => event === 'reportResponded')[1];
        expect(payload.respondedAt).toBe(firstRespondedAt);
        expect(payload.respondedBy).toEqual({ agency: 'PNP' });
        expect(JSON.stringify(payload)).not.toContain('responder1');
        expect(JSON.stringify(payload)).not.toContain('responder2');
    });

    test('includes canonical analytics fields in verified report events', () => {
        const io = createIo();
        const createdAt = new Date('2026-07-17T09:00:00Z');
        const report = {
            _id: 'report1',
            createdAt,
            updatedAt: new Date('2026-07-17T09:10:00Z'),
            incidentTime: new Date('2026-07-16T22:00:00Z'),
            municipalityName: 'Cajidiocan',
            barangay: 'Poblacion',
        };

        broadcastReportVerified(io, report);

        expect(io.emit).toHaveBeenCalledWith('reportVerified', expect.objectContaining({
            id: 'report1',
            createdAt,
            barangay: 'Poblacion',
        }));
    });

    test('keeps resolution notes and responder identity out of public events', () => {
        const io = createIo();
        const resolvedAt = new Date('2026-07-17T10:30:00Z');
        const report = {
            _id: 'report1',
            municipalityName: 'Cajidiocan',
            reporter: { _id: 'reporter1' },
            resolvedAt,
            resolutionNotes: 'Private operational notes',
        };
        const responder = {
            _id: 'responder1',
            name: 'Cajidiocan Responder',
            agency: 'MDRRMO',
        };

        broadcastReportResolved(io, report, responder, 'MDRRMO');

        const publicPayload = io.emit.mock.calls.find(([event]) => event === 'reportResolved')[1];
        expect(publicPayload).toEqual(expect.objectContaining({
            id: 'report1',
            status: 'resolved',
            municipalityName: 'Cajidiocan',
            resolvedAt,
            resolvedBy: { agency: 'MDRRMO', agencyLabel: 'MDRRMO' },
        }));
        expect(publicPayload).not.toHaveProperty('resolutionNotes');
        expect(publicPayload.resolvedBy).not.toHaveProperty('_id');
        expect(publicPayload.resolvedBy).not.toHaveProperty('name');

        expect(io.to).toHaveBeenCalledWith('user_reporter1');
        expect(io.to).toHaveBeenCalledWith('municipality_Cajidiocan');
        expect(io.roomEmit).toHaveBeenCalledWith(
            'reportResolutionDetails',
            expect.objectContaining({
                id: 'report1',
                resolutionNotes: 'Private operational notes',
                resolvedBy: expect.objectContaining({ _id: 'responder1' }),
            })
        );
    });

    test('broadcasts a public-safe transferred marker payload', () => {
        const io = createIo();
        const report = {
            _id: 'report1',
            title: 'Road incident',
            address: 'Boundary Road',
            description: 'Vehicle collision',
            incidentCategory: 'accident',
            incidentType: 'vehicular',
            incidentTime: new Date('2026-07-17T10:00:00Z'),
            createdAt: new Date('2026-07-17T10:05:00Z'),
            barangay: 'Boundary',
            coordinates: { lat: 12.4, lng: 122.5 },
            severity: 'moderate',
            status: 'transferred',
            toObject: jest.fn(() => ({ _id: 'report1', status: 'transferred' })),
        };

        broadcastReportTransfer(io, report, 'Cajidiocan', 'Magdiwang', 'Internal transfer reason');

        expect(io.emit).toHaveBeenCalledWith(
            'reportTransferred',
            expect.objectContaining({
                id: 'report1',
                municipalityName: 'Magdiwang',
                originalMunicipalityName: 'Cajidiocan',
                physicalMunicipalityName: 'Cajidiocan',
                transferTrail: expect.arrayContaining([
                    expect.objectContaining({ fromMunicipalityName: 'Cajidiocan', toMunicipalityName: 'Magdiwang' }),
                ]),
                status: 'transferred',
                coordinates: { lat: 12.4, lng: 122.5 },
                createdAt: report.createdAt,
                barangay: 'Boundary',
            })
        );
        expect(io.to).toHaveBeenCalledWith('municipality_Magdiwang_responders');
        expect(io.to).toHaveBeenCalledWith('municipality_Cajidiocan_responders');
        expect(io.roomEmit).toHaveBeenCalledWith('reportTransferredAlert', expect.objectContaining({
            id: 'report1',
            status: 'transferred',
        }));
        const publicPayload = io.emit.mock.calls.find(([event]) => event === 'reportTransferred')[1];
        expect(publicPayload).not.toHaveProperty('reason');
        expect(publicPayload).not.toHaveProperty('transferReason');
    });

    test('broadcasts transferRequested only to origin and target municipality rooms with exact payload', () => {
        const io = createIo();
        const report = {
            _id: 'report1',
            status: 'verified',
            municipalityName: 'Cajidiocan',
        };
        const entry = {
            _id: 'transfer1',
            fromMunicipalityName: 'Cajidiocan',
            toMunicipalityName: 'Magdiwang',
            decision: 'pending',
        };

        broadcastTransferRequested(io, report, entry);

        expect(io.emit).not.toHaveBeenCalled();
        const targetedRooms = [
            ...io.to.mock.calls.map(([room]) => room),
            ...io.roomTo.mock.calls.map(([room]) => room),
        ];
        expect(targetedRooms).toEqual(['municipality_Cajidiocan', 'municipality_Magdiwang']);
        expect(targetedRooms.some((room) => room.endsWith('_responders'))).toBe(false);
        expect(io.roomEmit).toHaveBeenCalledTimes(1);
        expect(io.roomEmit).toHaveBeenCalledWith('transferRequested', {
            id: 'report1',
            status: 'verified',
            municipalityName: 'Cajidiocan',
            fromMunicipalityName: 'Cajidiocan',
            toMunicipalityName: 'Magdiwang',
            decision: 'pending',
        });
    });

    test.each([
        ['approved', 'transferred', 'Magdiwang'],
        ['disapproved', 'verified', 'Cajidiocan'],
        ['cancelled', 'verified', 'Cajidiocan'],
    ])('broadcasts transferDecided (%s) only to origin and target municipality rooms with exact payload', (decision, status, municipalityName) => {
        const io = createIo();
        const report = {
            _id: 'report1',
            status,
            municipalityName,
        };
        const entry = {
            _id: 'transfer1',
            fromMunicipalityName: 'Cajidiocan',
            toMunicipalityName: 'Magdiwang',
            decision,
        };

        broadcastTransferDecided(io, report, entry);

        expect(io.emit).not.toHaveBeenCalled();
        const targetedRooms = [
            ...io.to.mock.calls.map(([room]) => room),
            ...io.roomTo.mock.calls.map(([room]) => room),
        ];
        expect(targetedRooms).toEqual(['municipality_Cajidiocan', 'municipality_Magdiwang']);
        expect(targetedRooms.some((room) => room.endsWith('_responders'))).toBe(false);
        expect(io.roomEmit).toHaveBeenCalledTimes(1);
        expect(io.roomEmit).toHaveBeenCalledWith('transferDecided', {
            id: 'report1',
            status,
            municipalityName,
            fromMunicipalityName: 'Cajidiocan',
            toMunicipalityName: 'Magdiwang',
            decision,
        });
    });
});
