import { describe, expect, test } from 'vitest';
import {
    canSelfDispatch,
    formatSelfDispatchCountdown,
    getIncidentCapabilities,
    getSelfDispatchWaitMs,
    hasReportedCasualties,
    isAdminReviewable,
    isResolvedFromTransfer,
    isUnverifiedReport,
    isWithinMunicipalAdminScope,
    isWithinResponderScope,
} from '../components/adminReports/incidentReportConfig';

describe('isResolvedFromTransfer', () => {
    const incoming = { fromMunicipalityName: 'Cajidiocan', toMunicipalityName: 'Magdiwang' };
    const approved = { ...incoming, decision: 'approved' };
    const onward = { fromMunicipalityName: 'Magdiwang', toMunicipalityName: 'San Fernando', decision: 'approved' };
    const resolved = { status: 'resolved', municipalityName: 'Magdiwang', transferTrail: [approved] };

    test('accepts normalized summary and detail names, including legacy transfers', () => {
        expect(isResolvedFromTransfer(resolved, ' MAGDIWANG ')).toBe(true);
        expect(isResolvedFromTransfer({ ...resolved, transferHistory: [], transferTrail: [incoming] }, 'Magdiwang')).toBe(true);
        expect(isResolvedFromTransfer({
            status: 'resolved', municipalityName: ' magdiwang ', transferHistory: [incoming],
        }, 'Magdiwang')).toBe(true);
    });

    test.each(['pending', 'disapproved', 'cancelled'])('excludes a %s entry even when the destination matches', (decision) => {
        expect(isResolvedFromTransfer({
            ...resolved, transferTrail: [{ ...incoming, decision }],
        }, 'Magdiwang')).toBe(false);
    });

    test('honors an acknowledged pending entry and checks earlier approvals too', () => {
        const pending = { ...incoming, decision: 'pending' };
        const acknowledged = { ...pending, acknowledgedAt: '2026-01-01T12:00:00Z' };
        expect(isResolvedFromTransfer({ ...resolved, transferTrail: [acknowledged] }, 'Magdiwang')).toBe(true);
        expect(isResolvedFromTransfer({ ...resolved, transferTrail: [approved, pending] }, 'Magdiwang')).toBe(true);
    });

    test('counts only the final municipality, including a transfer out and back', () => {
        const chain = { ...resolved, municipalityName: 'San Fernando', transferTrail: [approved, onward] };
        expect(isResolvedFromTransfer(chain, 'Cajidiocan')).toBe(false);
        expect(isResolvedFromTransfer(chain, 'Magdiwang')).toBe(false);
        expect(isResolvedFromTransfer(chain, 'San Fernando')).toBe(true);
        const back = { fromMunicipalityName: 'San Fernando', toMunicipalityName: 'Magdiwang' };
        expect(isResolvedFromTransfer({ ...resolved, transferTrail: [onward, back] }, 'Magdiwang')).toBe(true);
    });

    test('requires a real incoming transfer, a closing municipality and a valid resolution', () => {
        expect(isResolvedFromTransfer(null, 'Magdiwang')).toBe(false);
        expect(isResolvedFromTransfer(resolved, '')).toBe(false);
        expect(isResolvedFromTransfer({ ...resolved, isFalseInformation: true }, 'Magdiwang')).toBe(false);
        expect(isResolvedFromTransfer({ ...resolved, status: 'transferred' }, 'Magdiwang')).toBe(false);
        for (const transferTrail of [null, [], [null], [onward], [{ ...approved, fromMunicipalityName: ' MAGDIWANG ' }]]) {
            expect(isResolvedFromTransfer({ ...resolved, transferTrail }, 'Magdiwang')).toBe(false);
        }
    });
});

describe('incidentReportConfig capabilities and jurisdiction', () => {
    const transferredReport = {
        _id: 'report-1',
        status: 'transferred',
        municipalityName: 'Magdiwang',
        originalMunicipalityName: 'Cajidiocan',
        transferHistory: [
            {
                fromMunicipalityName: 'Cajidiocan',
                toMunicipalityName: 'Magdiwang',
                reason: 'Mutual aid',
                transferredAt: '2026-08-16T12:00:00.000Z',
            },
        ],
    };

    const pendingReport = {
        _id: 'report-2',
        status: 'pending',
        municipalityName: 'Cajidiocan',
    };

    // The shape the reports list actually sends (see `toOperationalReportSummary`):
    // a names-only trail, and no `transferHistory` at all. Every surface fed by a
    // list — the queue rows and the map's incident pane — holds this one, so the
    // capabilities have to work from it, not only from the full detail shape.
    const pendingSummary = {
        _id: 'report-3',
        status: 'verified',
        municipalityName: 'Cajidiocan',
        physicalMunicipalityName: 'Cajidiocan',
        transferTrail: [
            {
                fromMunicipalityName: 'Cajidiocan',
                toMunicipalityName: 'Magdiwang',
                decision: 'pending',
                acknowledgedAt: null,
            },
        ],
    };

    test('grants Approve/Disapprove to target admin and Cancel to origin admin from pending summary', () => {
        const magdiwangAdmin = { role: 'municipal_admin', assignedMunicipality: 'Magdiwang' };
        const magdiwangCaps = getIncidentCapabilities(magdiwangAdmin, pendingSummary);
        expect(magdiwangCaps.canApproveTransfer).toBe(true);
        expect(magdiwangCaps.canDisapproveTransfer).toBe(true);
        expect(magdiwangCaps.canCancelTransfer).toBe(false);
        expect(magdiwangCaps.canTransfer).toBe(false);

        const cajidiocanAdmin = { role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' };
        const originCaps = getIncidentCapabilities(cajidiocanAdmin, pendingSummary);
        expect(originCaps.canApproveTransfer).toBe(false);
        expect(originCaps.canDisapproveTransfer).toBe(false);
        expect(originCaps.canCancelTransfer).toBe(true);
        expect(originCaps.canTransfer).toBe(false);
        expect(originCaps.canDismiss).toBe(false);

        const decided = {
            ...pendingSummary,
            status: 'transferred',
            municipalityName: 'Magdiwang',
            transferTrail: [{
                ...pendingSummary.transferTrail[0],
                decision: 'approved',
                acknowledgedAt: '2026-08-16T13:00:00.000Z',
            }],
        };
        const afterApproveTarget = getIncidentCapabilities(magdiwangAdmin, decided);
        expect(afterApproveTarget.canApproveTransfer).toBe(false);
        expect(afterApproveTarget.canDisapproveTransfer).toBe(false);
        expect(afterApproveTarget.canCancelTransfer).toBe(false);
        expect(afterApproveTarget.canTransfer).toBe(true);
        expect(getIncidentCapabilities(cajidiocanAdmin, decided).canDismiss).toBe(true);
    });

    test('restricts municipal admin actions to reports in their assigned municipality', () => {
        const cajidiocanAdmin = { role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' };
        const magdiwangAdmin = { role: 'municipal_admin', assignedMunicipality: 'Magdiwang' };

        // Pending report in Cajidiocan: Cajidiocan admin can verify/reject, Magdiwang cannot
        expect(isWithinMunicipalAdminScope(cajidiocanAdmin, pendingReport)).toBe(true);
        expect(isWithinMunicipalAdminScope(magdiwangAdmin, pendingReport)).toBe(false);

        const cajidiocanPendingCaps = getIncidentCapabilities(cajidiocanAdmin, pendingReport);
        expect(cajidiocanPendingCaps.canVerify).toBe(true);
        expect(cajidiocanPendingCaps.canReject).toBe(true);
        expect(cajidiocanPendingCaps.canDelete).toBe(true);

        const magdiwangPendingCaps = getIncidentCapabilities(magdiwangAdmin, pendingReport);
        expect(magdiwangPendingCaps.canVerify).toBe(false);
        expect(magdiwangPendingCaps.canReject).toBe(false);
        expect(magdiwangPendingCaps.canDelete).toBe(false);
    });

    test('treats legacy transferred entry without decision as approved and grants dismiss to origin', () => {
        const cajidiocanAdmin = { role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' };
        const magdiwangAdmin = { role: 'municipal_admin', assignedMunicipality: 'Magdiwang' };

        // Transferred report (now in Magdiwang): Cajidiocan admin has read-only access
        expect(isWithinMunicipalAdminScope(cajidiocanAdmin, transferredReport)).toBe(false);
        expect(isWithinMunicipalAdminScope(magdiwangAdmin, transferredReport)).toBe(true);

        const cajidiocanCaps = getIncidentCapabilities(cajidiocanAdmin, transferredReport);
        expect(cajidiocanCaps.canInspect).toBe(true);
        expect(cajidiocanCaps.canVerify).toBe(false);
        expect(cajidiocanCaps.canTransfer).toBe(false);
        expect(cajidiocanCaps.canDelete).toBe(false);
        expect(cajidiocanCaps.canApproveTransfer).toBe(false);
        expect(cajidiocanCaps.canDisapproveTransfer).toBe(false);
        expect(cajidiocanCaps.canCancelTransfer).toBe(false);
        // Origin admin may dismiss the read-only copy from their own queue
        expect(cajidiocanCaps.canDismiss).toBe(true);

        // Magdiwang admin has operational authority and no pending decision buttons for legacy entries
        const magdiwangCaps = getIncidentCapabilities(magdiwangAdmin, transferredReport);
        expect(magdiwangCaps.canInspect).toBe(true);
        expect(magdiwangCaps.canTransfer).toBe(true);
        expect(magdiwangCaps.canApproveTransfer).toBe(false);
        expect(magdiwangCaps.canDisapproveTransfer).toBe(false);
        expect(magdiwangCaps.canCancelTransfer).toBe(false);
        expect(magdiwangCaps.canDelete).toBe(true);
        expect(magdiwangCaps.canDismiss).toBe(false);
    });

    test('grants dismiss from the names-only summary trail (no full history needed)', () => {
        const cajidiocanAdmin = { role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' };
        const summaryShaped = {
            _id: 'report-9',
            status: 'responding',
            municipalityName: 'San Fernando',
            originalMunicipalityName: 'Cajidiocan',
            transferTrail: [{ fromMunicipalityName: 'Cajidiocan', toMunicipalityName: 'San Fernando' }],
        };
        const caps = getIncidentCapabilities(cajidiocanAdmin, summaryShaped);
        expect(caps.canDelete).toBe(false);
        expect(caps.canDismiss).toBe(true);
    });

    test('disables respond action for originating responders on transferred reports', () => {
        const cajidiocanResponder = { _id: 'resp-1', role: 'responder', assignedMunicipality: 'Cajidiocan' };
        const magdiwangResponder = { _id: 'resp-2', role: 'responder', assignedMunicipality: 'Magdiwang' };

        expect(isWithinResponderScope(cajidiocanResponder, transferredReport)).toBe(false);
        expect(isWithinResponderScope(magdiwangResponder, transferredReport)).toBe(true);

        const cajidiocanCaps = getIncidentCapabilities(cajidiocanResponder, transferredReport);
        expect(cajidiocanCaps.canRespond).toBe(false);

        const magdiwangCaps = getIncidentCapabilities(magdiwangResponder, transferredReport);
        expect(magdiwangCaps.canRespond).toBe(true);
    });

    test('allows responders to inspect pending reports in their municipality without admin verification powers', () => {
        const localResponder = { _id: 'resp-1', role: 'responder', assignedMunicipality: 'Cajidiocan' };
        const otherResponder = { _id: 'resp-2', role: 'responder', assignedMunicipality: 'Magdiwang' };

        const localCaps = getIncidentCapabilities(localResponder, pendingReport);
        expect(localCaps.canInspect).toBe(true);
        expect(localCaps.canVerify).toBe(false);
        expect(localCaps.canReject).toBe(false);
        expect(localCaps.canTransfer).toBe(false);
        expect(localCaps.canDelete).toBe(false);

        const otherCaps = getIncidentCapabilities(otherResponder, pendingReport);
        expect(otherCaps.canInspect).toBe(true);
        expect(otherCaps.canRespond).toBe(false);
        expect(otherCaps.canVerify).toBe(false);
        expect(otherCaps.canReject).toBe(false);
        expect(otherCaps.canTransfer).toBe(false);
        expect(otherCaps.canDelete).toBe(false);
    });

    test('disallows transferring incidents with an ongoing response', () => {
        const cajidiocanAdmin = { role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' };

        // 1. Responding report
        const respondingReport = {
            _id: 'report-resp-1',
            status: 'responding',
            municipalityName: 'Cajidiocan',
            responders: [{ user: 'resp-user-1', unitName: 'MDRRMO Rescue' }],
        };
        const respondingCaps = getIncidentCapabilities(cajidiocanAdmin, respondingReport);
        expect(respondingCaps.canTransfer).toBe(false);

        // 2. Verified report with active responders (ongoing response guard)
        const verifiedWithResponders = {
            _id: 'report-resp-2',
            status: 'verified',
            municipalityName: 'Cajidiocan',
            responders: [{ user: 'resp-user-1' }],
        };
        const verifiedRespondersCaps = getIncidentCapabilities(cajidiocanAdmin, verifiedWithResponders);
        expect(verifiedRespondersCaps.canTransfer).toBe(false);

        // 3. Clean verified report without responders is transferable
        const verifiedClean = {
            _id: 'report-resp-3',
            status: 'verified',
            municipalityName: 'Cajidiocan',
            responders: [],
        };
        const verifiedCleanCaps = getIncidentCapabilities(cajidiocanAdmin, verifiedClean);
        expect(verifiedCleanCaps.canTransfer).toBe(true);
    });
});

describe('self-dispatch (responding before verification)', () => {
    const responder = { _id: 'responder-1', role: 'responder', assignedMunicipality: 'Cajidiocan' };
    const admin = { _id: 'admin-1', role: 'municipal_admin', assignedMunicipality: 'Cajidiocan' };
    const now = new Date('2026-10-31T10:00:00.000Z');
    const opensIn = (ms) => new Date(now.getTime() + ms).toISOString();

    const pending = (overrides = {}) => ({
        _id: 'report-sd',
        status: 'pending',
        municipalityName: 'Cajidiocan',
        casualties: { injured: 0, fatalities: 0, missing: 0 },
        selfDispatchOpensAt: opensIn(120_000),
        responders: [],
        ...overrides,
    });

    test('any casualty count above zero opens the immediate path', () => {
        expect(hasReportedCasualties(pending({ casualties: { injured: 1, fatalities: 0, missing: 0 } }))).toBe(true);
        expect(canSelfDispatch(pending({ casualties: { injured: 0, fatalities: 0, missing: 2 } }), now)).toBe(true);
        expect(getIncidentCapabilities(responder, pending({ casualties: { injured: 1, fatalities: 0, missing: 0 } }), now).canRespond).toBe(true);
    });

    test('null casualty counts mean unknown: timed path only', () => {
        const report = pending({ casualties: { injured: null, fatalities: null, missing: null } });
        expect(hasReportedCasualties(report)).toBe(false);
        expect(canSelfDispatch(report, now)).toBe(false);
        expect(canSelfDispatch(report, new Date(now.getTime() + 121_000))).toBe(true);
    });

    test('zero casualties wait for the server-stamped open time', () => {
        const report = pending();
        expect(getSelfDispatchWaitMs(report, now)).toBe(120_000);
        expect(getIncidentCapabilities(responder, report, now).canRespond).toBe(false);
        expect(getIncidentCapabilities(responder, report, new Date(now.getTime() + 120_000)).canRespond).toBe(true);
        expect(formatSelfDispatchCountdown(120_000)).toBe('2:00');
        expect(formatSelfDispatchCountdown(65_000)).toBe('1:05');
    });

    test('an unverified responding report stays admin-reviewable until verified', () => {
        const selfDispatched = {
            _id: 'report-sd-2',
            status: 'responding',
            municipalityName: 'Cajidiocan',
            preVerificationResponseAt: '2026-10-31T09:58:00.000Z',
            verifiedAt: null,
            responders: [{ user: 'responder-1', unitName: 'MDRRMO Alpha' }],
        };
        expect(isUnverifiedReport(selfDispatched)).toBe(true);
        expect(isAdminReviewable(selfDispatched)).toBe(true);
        const caps = getIncidentCapabilities(admin, selfDispatched, now);
        expect(caps.canVerify).toBe(true);
        expect(caps.canReject).toBe(true);

        const caughtUp = { ...selfDispatched, verifiedAt: '2026-10-31T10:05:00.000Z' };
        expect(isAdminReviewable(caughtUp)).toBe(false);
        expect(getIncidentCapabilities(admin, caughtUp, now).canVerify).toBe(false);
    });

    test('a pending report is unverified and reviewable; a verified one is neither', () => {
        expect(isUnverifiedReport(pending())).toBe(true);
        expect(isAdminReviewable(pending())).toBe(true);
        const verified = { ...pending(), status: 'verified', verifiedAt: now.toISOString(), selfDispatchOpensAt: null };
        expect(isUnverifiedReport(verified)).toBe(false);
        expect(isAdminReviewable(verified)).toBe(false);
    });
});
