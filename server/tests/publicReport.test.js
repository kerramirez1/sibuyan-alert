import { describe, expect, test } from 'vitest';
import { toPublicReport, buildReportEvidenceObject } from '../utils/publicReport.js';
import { toOperationalReport, toOperationalReportSummary } from '../utils/operationalReport.js';

describe('public report representation', () => {
    const report = {
        _id: 'report-1',
        reporter: { _id: 'reporter-1', name: 'Private Reporter', email: 'private@example.com' },
        incidentCategory: 'accident',
        incidentType: 'motorcycle',
        title: 'Road incident',
        description: 'A verified public description',
        address: 'J. Rizal Street',
        barangay: 'Poblacion',
        municipality: { _id: 'municipality-1', name: 'Cajidiocan', code: 'CAJ', emergencyContacts: ['private'] },
        municipalityName: 'Cajidiocan',
        coordinates: { lat: 12.4, lng: 122.6 },
        incidentTime: new Date('2026-08-01T02:00:00Z'),
        status: 'responding',
        severity: 'moderate',
        casualties: { injured: 2, fatalities: 0, missing: 0 },
        images: ['/api/files/private-image'],
        resolutionImages: ['/api/files/private-resolution-image'],
        reportUpdates: [{ message: 'Private situation update' }],
        transferHistory: [{ reason: 'Private transfer reason' }],
        rejectionReason: 'Private rejection reason',
        resolutionNotes: 'Private resolution notes',
        responders: [{ user: { _id: 'responder-1', name: 'Private Responder' }, unitName: 'MDRRMO Alpha', unitType: 'MDRRMO' }],
        responderAgency: 'MDRRMO',
    };

    test('keeps video and even its existence out of public report and socket evidence payloads', () => {
        const privateReport = { ...report, videoExpected: true, evidenceVideo: { url: '/api/files/private-video' } };
        expect(toPublicReport(privateReport)).toEqual(toPublicReport(report));
        expect(buildReportEvidenceObject(privateReport)).toEqual(buildReportEvidenceObject(report));
        for (const serialize of [toOperationalReport, toOperationalReportSummary]) {
            expect(serialize(privateReport)).toMatchObject({ evidenceVideo: privateReport.evidenceVideo, videoPending: false });
            expect(serialize(privateReport, { includeVideo: false })).not.toHaveProperty('evidenceVideo');
            expect(serialize({ ...privateReport, evidenceVideo: null }).videoPending).toBe(true);
        }
    });

    test('exposes only approved public fields and agency-level response data', () => {
        const result = toPublicReport(report);

        expect(result).toEqual(expect.objectContaining({
            _id: 'report-1',
            status: 'responding',
            respondingAgencies: ['MDRRMO'],
            casualties: { injured: 2, fatalities: null, missing: null, recordedAt: null },
            isOwnedByCurrentUser: false,
        }));
        expect(result).not.toHaveProperty('possibleFatalitiesObserved');
        expect(result.municipality).toEqual({ name: 'Cajidiocan', code: 'CAJ' });
        expect(result.physicalMunicipalityName).toBe('Cajidiocan');
        expect(result).not.toHaveProperty('reporter');
        expect(result).not.toHaveProperty('images');
        // Resolution photos are public proof of resolution: every viewer,
        // including guests, sees them unblurred.
        expect(result.resolutionImages).toEqual(['/api/files/private-resolution-image']);
        expect(result).not.toHaveProperty('reportUpdates');
        expect(result).not.toHaveProperty('transferHistory');
        expect(result).not.toHaveProperty('rejectionReason');
        expect(result).not.toHaveProperty('resolutionNotes');
        expect(result).not.toHaveProperty('responders');

        // Evidence descriptor isolation: guest receives ONLY redactedPreviewUrl and never originalUrl or GridFS IDs
        expect(result.evidence).toBeDefined();
        expect(result.evidence.viewerAccess).toBe('redacted');
        expect(result.evidence.items).toHaveLength(1);
        expect(result.evidence.items[0].redactedPreviewUrl).toBe('/api/reports/report-1/evidence/0/preview?rv=3.4');
        expect(result.evidence.items[0]).not.toHaveProperty('originalUrl');
        expect(JSON.stringify(result.evidence)).not.toContain('private-image');
    });

    test('adds an ownership capability flag without exposing the reporter identifier', () => {
        const result = toPublicReport(report, { viewerId: 'reporter-1' });

        expect(result.isOwnedByCurrentUser).toBe(true);
        expect(JSON.stringify(result)).not.toContain('reporter-1');
        expect(JSON.stringify(result)).not.toContain('private@example.com');
        expect(result.evidence.viewerAccess).toBe('original');
        expect(result.evidence.items[0].originalUrl).toBe('/api/files/private-image');
    });

    test('always points public evidence at the current redaction contract when stored metadata is stale', () => {
        const result = toPublicReport({
            ...report,
            evidenceMetadata: [{
                index: 0,
                detectionStatus: 'faces_detected',
                redactionType: 'face_blur',
                redactionVersion: '2.0',
                detectorVersion: 'picojs-facefinder-2.0',
            }],
        });

        expect(result.evidence.items[0].redactedPreviewUrl).toBe('/api/reports/report-1/evidence/0/preview?rv=3.4');
    });

    test('exposes resolutionImages to the owner alongside evidence', () => {
        const result = toPublicReport(report, { viewerId: 'reporter-1' });

        expect(result.resolutionImages).toEqual(['/api/files/private-resolution-image']);
        expect(result.images).toEqual(['/api/files/private-image']);
    });

    test('exposes resolutionImages to operational viewers alongside evidence', () => {
        const result = toPublicReport(report, { isOperational: true });

        expect(result.resolutionImages).toEqual(['/api/files/private-resolution-image']);
        expect(result.images).toEqual(['/api/files/private-image']);
    });

    test('exposes resolutionImages to guests as public proof of resolution', () => {
        const result = toPublicReport(report);

        expect(result.resolutionImages).toEqual(['/api/files/private-resolution-image']);
        expect(result).not.toHaveProperty('images');
    });
});

describe('pending evidence classification', () => {
    const base = {
        _id: 'report-1',
        status: 'verified',
        images: ['/api/files/a.jpg'],
        evidenceMetadata: [],
    };

    test('counts the photos still to arrive while activity is recent', () => {
        const result = toPublicReport({
            ...base,
            evidenceExpected: 3,
            evidenceLastActivityAt: new Date(),
        });

        expect(result.evidence.expected).toBe(3);
        expect(result.evidence.pending).toBe(2);
        expect(result.evidence.uploadStatus).toBe('uploading');
    });

    test('reports incomplete instead of uploading once the window passes', () => {
        const result = toPublicReport({
            ...base,
            evidenceExpected: 3,
            evidenceLastActivityAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        });

        expect(result.evidence.pending).toBe(2);
        expect(result.evidence.uploadStatus).toBe('incomplete');
    });

    test('legacy reports with no expectation are complete', () => {
        const result = toPublicReport(base);

        expect(result.evidence.pending).toBe(0);
        expect(result.evidence.uploadStatus).toBe('complete');
    });

    test('reports the pending count when no photo has arrived yet', () => {
        const result = toPublicReport({
            ...base,
            images: [],
            evidenceExpected: 2,
            evidenceLastActivityAt: new Date(),
        });

        // Exercises the count === 0 early return.
        expect(result.evidence.count).toBe(0);
        expect(result.evidence.pending).toBe(2);
        expect(result.evidence.uploadStatus).toBe('uploading');
    });
});
