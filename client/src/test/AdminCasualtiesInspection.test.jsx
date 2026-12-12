import { render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import IncidentDetailsContent from '../components/incidentDetails/IncidentDetailsContent';
import IncidentDetailsCoreSection from '../components/incidentDetails/IncidentDetailsCoreSection';
import ResponderIncidentInspector from '../components/adminReports/ResponderIncidentInspector';

vi.mock('../components/map/MapView', () => ({
    default: () => <div data-testid="mock-map-view" />,
}));

vi.mock('../components/report/ProtectedEvidenceGallery', () => ({
    default: ({ images }) => <div data-testid="mock-evidence-gallery">{images?.length || 0} photos</div>,
}));

// Same fix as AdminEvidenceInspection.test.jsx: ResponderIncidentInspector
// calls useSocket() but this suite renders it without a provider.
vi.mock('../context/SocketContext', () => ({
    useSocket: () => ({
        unreadCount: 0,
        notifications: [],
        connected: true,
        isConnected: true,
        subscribe: vi.fn(() => () => {}),
        emit: vi.fn(),
        markAsRead: vi.fn(),
        markAllAsRead: vi.fn(),
        subscribeToIncident: vi.fn(),
        unsubscribeFromIncident: vi.fn(),
    }),
    SocketProvider: ({ children }) => <>{children}</>,
}));

describe('Admin and Responder Casualty and Non-Duplicated Overview Inspection Flow', () => {
    const baseReport = {
        _id: 'report-c-101',
        address: 'Barangay Poblacion, San Fernando',
        barangay: 'Poblacion',
        municipalityName: 'San Fernando',
        incidentType: 'vehicular',
        severity: 'severe',
        status: 'verified',
        incidentTime: '2026-08-20T08:00:00.000Z',
        createdAt: '2026-08-20T08:15:00.000Z',
        description: 'Multi-vehicle collision on national road.',
        coordinates: { lat: 12.3812, lng: 122.5614 },
        casualties: {
            injured: 4,
            fatalities: 1,
            missing: 2,
        },
        reporter: { name: 'Maria Santos', email: 'maria@example.com', isVerified: true },
        images: ['/blob-1.jpg'],
        evidenceCount: 1,
    };

    test('1. Renders all three official casualty metrics (Injured, Fatalities, Missing) inside Overview for resolved reports', () => {
        const officialReport = {
            ...baseReport,
            status: 'resolved',
            casualties: {
                injured: 4,
                fatalities: 1,
                missing: 2,
                recordedBy: { id: 'resp-1', name: 'Ramon' },
                recordedAt: '2026-08-20T09:00:00.000Z',
            },
        };
        render(
            <IncidentDetailsCoreSection
                report={officialReport}
                showCasualties
            />
        );

        // Section heading
        expect(screen.getByRole('heading', { level: 3, name: /Overview/i })).toBeInTheDocument();
        expect(screen.getByText(/Casualty summary/i)).toBeInTheDocument();

        // Official total
        expect(screen.getByText(/Official people affected:/i)).toBeInTheDocument();
        expect(screen.getByText('7')).toBeInTheDocument(); // 4 + 1 + 2

        // Metric breakdown
        expect(screen.getByText('Injured')).toBeInTheDocument();
        expect(screen.getByText('4')).toBeInTheDocument();

        expect(screen.getByText('Fatalities')).toBeInTheDocument();
        expect(screen.getByText('1')).toBeInTheDocument();

        expect(screen.getByText('Missing')).toBeInTheDocument();
        expect(screen.getByText('2')).toBeInTheDocument();
    });

    test('2. Preserves and renders explicit zero official casualty values clearly at resolution', () => {
        const zeroCasualtyReport = {
            ...baseReport,
            status: 'resolved',
            possibleFatalitiesObserved: true,
            casualties: {
                injured: 0,
                fatalities: 0,
                missing: 0,
                recordedBy: { id: 'resp-1', name: 'Ramon' },
                recordedAt: '2026-08-20T09:00:00.000Z',
            },
        };

        render(
            <IncidentDetailsCoreSection
                report={zeroCasualtyReport}
                showOperationalFields
                showCasualties
            />
        );

        const zeros = screen.getAllByText('0');
        expect(zeros.length).toBe(3); // Injured, Fatalities, Missing all display explicit 0
        expect(screen.queryByText(/Official people affected:/i)).not.toBeInTheDocument();
        // Once officially resolved with 0 fatalities, pre-resolution warning disappears
        expect(screen.queryByText(/Possible fatalities reported/i)).not.toBeInTheDocument();
    });

    test('3. Municipal Admin Overview contains Casualty summary, possible-fatalities warning pre-resolution, and unified Reporter info without duplicate sections', () => {
        render(
            <IncidentDetailsContent
                report={{ ...baseReport, possibleFatalitiesObserved: true }}
                viewerRole="municipal_admin"
                user={{ role: 'municipal_admin' }}
            />
        );

        // Overview region contains Casualty Summary with reporter-entered Injured + staff warning (no fatality/missing numbers pre-resolution)
        const overviewSection = screen.getByRole('region', { name: /Overview/i });
        expect(overviewSection).toHaveTextContent('Casualty summary');
        expect(overviewSection).toHaveTextContent('Injured (reported)');
        expect(overviewSection).toHaveTextContent('4');
        expect(overviewSection).toHaveTextContent(/Possible fatalities reported — confirm on scene/i);
        expect(screen.queryByText(/^Fatalities$/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/^Missing$/i)).not.toBeInTheDocument();

        // Reporter name and email are rendered inside Overview only ONCE
        expect(overviewSection).toHaveTextContent('Maria Santos');
        expect(overviewSection).toHaveTextContent('maria@example.com');
        expect(overviewSection).toHaveTextContent('Reporter account status');
        expect(overviewSection).toHaveTextContent('Verified');
        expect(screen.getAllByText('Maria Santos').length).toBe(1);

        // No separate "Affected area" section is rendered
        expect(screen.queryByRole('heading', { level: 3, name: /Affected area/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('region', { name: /Affected area/i })).not.toBeInTheDocument();

        // No separate "Reporter information" section is rendered
        expect(screen.queryByRole('heading', { level: 3, name: /Reporter information/i })).not.toBeInTheDocument();
    });

    test('4. Responder Overview contains Casualty summary and hides reporter email by default with NO duplicate sections', () => {
        render(
            <IncidentDetailsContent
                report={baseReport}
                viewerRole="responder"
                user={{ role: 'responder' }}
            />
        );

        const overviewSection = screen.getByRole('region', { name: /Overview/i });
        expect(overviewSection).toHaveTextContent('Casualty summary');
        expect(overviewSection).toHaveTextContent('Injured');
        expect(overviewSection).toHaveTextContent('4');

        // Responder sees reporter name only once and does NOT see email
        expect(overviewSection).toHaveTextContent('Maria Santos');
        expect(overviewSection).not.toHaveTextContent('maria@example.com');
        expect(screen.getAllByText('Maria Santos').length).toBe(1);

        // No duplicate sections
        expect(screen.queryByRole('heading', { level: 3, name: /Affected area/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('heading', { level: 3, name: /Reporter information/i })).not.toBeInTheDocument();
    });

    test('5. No empty affected-area placeholder text is rendered in the UI', () => {
        render(
            <IncidentDetailsContent
                report={baseReport}
                viewerRole="responder"
                user={{ role: 'responder' }}
            />
        );

        expect(screen.queryByText(/No casualties or affected-area impacts recorded/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/No affected-area impacts recorded/i)).not.toBeInTheDocument();
    });

    test('6. Overview casualty summary shows reported injured only pre-resolution and full 3-part format after official resolution for guest/public viewers', () => {
        const { unmount } = render(
            <IncidentDetailsContent
                report={{ ...baseReport, possibleFatalitiesObserved: true }}
                viewerRole="guest"
            />
        );

        const preOverview = screen.getByRole('region', { name: /Overview/i });
        expect(preOverview).toHaveTextContent(/4 injured/i);
        expect(preOverview).not.toHaveTextContent(/fatalities/i);
        expect(preOverview).not.toHaveTextContent(/missing/i);
        expect(preOverview).not.toHaveTextContent(/Possible fatalities reported/i);
        unmount();

        render(
            <IncidentDetailsContent
                report={{
                    ...baseReport,
                    status: 'resolved',
                    casualties: {
                        injured: 4,
                        fatalities: 1,
                        missing: 2,
                        recordedAt: '2026-08-20T09:00:00.000Z',
                    },
                }}
                viewerRole="guest"
            />
        );

        const postOverview = screen.getByRole('region', { name: /Overview/i });
        expect(postOverview).toHaveTextContent(/4 injured · 1 fatalities · 2 missing/i);
    });

    test('7. Renders road-blocked safety indicator without repeating casualty counts', () => {
        const blockedRoadReport = {
            ...baseReport,
            roadBlocked: true,
        };

        render(
            <IncidentDetailsContent
                report={blockedRoadReport}
                viewerRole="municipal_admin"
                user={{ role: 'municipal_admin' }}
            />
        );

        // Road-blocked is listed in safety indicators without repeating casualty counts
        expect(screen.getByLabelText(/Critical safety indicators/i)).toBeInTheDocument();
        expect(screen.getByText('Road blocked')).toBeInTheDocument();
    });

    test('8. Pending report shows reporter injured and staff possible-fatalities warning without fatality or missing numbers', () => {
        const pendingReport = {
            ...baseReport,
            status: 'pending',
            possibleFatalitiesObserved: true,
            casualties: {
                injured: 0,
                fatalities: null,
                missing: null,
            },
        };

        render(
            <IncidentDetailsCoreSection
                report={pendingReport}
                showOperationalFields
                showCasualties
            />
        );

        // Heading is clean without duplicate pending verification note
        expect(screen.getByText('Casualty summary')).toBeInTheDocument();
        expect(screen.queryByText('Report pending verification')).not.toBeInTheDocument();

        // Explicit 0 injured is preserved as 0; possible fatalities shown as warning, never as a number
        expect(screen.getByText('Injured (reported)')).toBeInTheDocument();
        expect(screen.getByText('0')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent(/Possible fatalities reported — confirm on scene/i);
        expect(screen.queryByText(/^Fatalities$/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/^Missing$/i)).not.toBeInTheDocument();
    });

    test('9. Missing or null casualty fields display unknown dash instead of collapsing to 0', () => {
        const emptyCasualtiesReport = {
            ...baseReport,
            status: 'pending',
            casualties: {
                injured: null,
                fatalities: undefined,
                missing: '',
            },
        };

        render(
            <IncidentDetailsCoreSection
                report={emptyCasualtiesReport}
                showCasualties
            />
        );

        const unknownCard = screen.getByText('—');
        expect(unknownCard.className).toContain('text-xl');
        expect(unknownCard.className).toContain('tabular-nums');
        expect(unknownCard.className).toContain('text-slate-500');
        expect(screen.queryByText('0')).not.toBeInTheDocument();
    });

    test('10. Invalid non-numeric strings or negative numbers also display unknown dash', () => {
        const invalidCasualtiesReport = {
            ...baseReport,
            casualties: {
                injured: 'Pending verification',
                fatalities: -2,
                missing: 'N/A',
            },
        };

        render(
            <IncidentDetailsCoreSection
                report={invalidCasualtiesReport}
                showCasualties
            />
        );

        expect(screen.getByText('—')).toBeInTheDocument();
        expect(screen.queryByText('0')).not.toBeInTheDocument();
    });

    test('11. Resolved report with official casualties renders normalized numbers cleanly', () => {
        const resolvedReport = {
            ...baseReport,
            status: 'resolved',
            casualties: {
                injured: 1,
                fatalities: 0,
                missing: 0,
                recordedBy: { id: 'resp-1', name: 'Ramon' },
                recordedAt: '2026-08-20T09:00:00.000Z',
            },
        };

        render(
            <IncidentDetailsCoreSection
                report={resolvedReport}
                showCasualties
            />
        );

        expect(screen.queryByText('Report pending verification')).not.toBeInTheDocument();
        // Injured is 1 (card and header total)
        expect(screen.getAllByText('1').length).toBe(2);
        // Fatalities and missing are explicit 0
        expect(screen.getAllByText('0').length).toBe(2);

        const valueCellOf = (label) => screen.getByText(label).nextElementSibling;
        expect(valueCellOf('Injured')).toHaveTextContent('1');
        expect(valueCellOf('Injured').className).toContain('text-gray-900');
        expect(valueCellOf('Fatalities').className).toContain('text-slate-500');
        expect(valueCellOf('Missing').className).toContain('text-slate-500');
    });

    test('12. Responder cannot see admin-only Verify/Reject actions in inspector drawer, while Municipal Admin retains them', () => {
        const pendingReport = {
            ...baseReport,
            status: 'pending',
            municipality: { _id: 'muni-1', name: 'San Fernando' },
            municipalityName: 'San Fernando',
        };

        // Responder view: no verify or reject buttons
        const { unmount } = render(
            <ResponderIncidentInspector
                open
                report={pendingReport}
                user={{ _id: 'user-resp', role: 'responder', assignedMunicipality: 'San Fernando' }}
                onClose={vi.fn()}
            />
        );

        expect(screen.queryByRole('button', { name: /Verify report/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Reject report/i })).not.toBeInTheDocument();
        unmount();

        // Municipal Admin view: verify and reject buttons are available for pending report
        render(
            <ResponderIncidentInspector
                open
                report={pendingReport}
                user={{ _id: 'user-admin', role: 'municipal_admin', assignedMunicipality: 'San Fernando' }}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByRole('button', { name: /Verify report/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Reject report/i })).toBeInTheDocument();
    });
});

