import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from '../router';
import PageHeader from '../components/ui/PageHeader';
import { format, formatDistanceToNow } from 'date-fns';
import toast from '../utils/appToast';
import {
    HiOutlineChevronDown,
    HiOutlineDocumentAdd,
    HiOutlineExclamationCircle,
    HiOutlineX,
} from 'react-icons/hi';
import { reportsAPI } from '../services/api';
import {
    dedupedFetch,
    getStaleData,
    isRecentlyRevalidated,
    setCachedData,
} from '../utils/queryCache';
import { getPhysicalMunicipality } from '../utils/incidentDetails';
import { INCIDENT_CATEGORIES } from '../components/report/reportConfig';

// Category options for the reporter's client-side filter (short badge-style
// labels; canonical labels stay in reportConfig).
const CATEGORY_FILTER_OPTIONS = [
    { value: 'all', label: 'All categories' },
    ...Object.entries(INCIDENT_CATEGORIES).map(([value, config]) => ({
        value,
        label: value === 'accident' ? 'Accident' : config.label,
    })),
];
import { normalizeEvidenceDescriptor } from '../utils/evidenceModel';
import { useSocket } from '../context/SocketContext';
import { useConnectivity } from '../hooks/useConnectivity';
import { useOfflineReportSync } from '../hooks/useOfflineReportSync';
import Button from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import ImageViewer from '../components/ui/ImageViewer';
import ProtectedEvidenceGallery from '../components/report/ProtectedEvidenceGallery';
import OfflineQueueBanner from '../components/reporterReports/OfflineQueueBanner';
import QueuedReportLocationFix from '../components/reporterReports/QueuedReportLocationFix';
import ReportActivityTimeline from '../components/reporterReports/ReportActivityTimeline';
import SituationUpdateDialog from '../components/reporterReports/SituationUpdateDialog';
import { getReportIncidentTypeLabel } from '../config/incidentTypes';
import { MAP_STATUS_CONFIG } from '../config/mapVisuals';

// Canonical lifecycle vocabulary shared with the dashboard, so one
// state is never named two different ways across pages.
const STATUS_CONFIG = {
    // Status stays achromatic on this page: hue is reserved for the severity
    // scale only (see ReporterDashboardPage.jsx), so every status shares one
    // slate dot instead of reusing the map-pin's colored lookup. The shared
    // getMapStatusDot() is intentionally NOT used here — pending pins must
    // stay amber on the map and the admin dashboard, but on this reporter
    // list the same amber would collide with SEVERITY_CONFIG.moderate.
    pending: { label: 'Pending review', dot: 'bg-slate-400' },
    verified: { label: 'Verified', dot: 'bg-slate-400' },
    transferred: { label: 'Transferred', dot: 'bg-slate-400' },
    // One lifecycle state, one name: the display name is still owned by
    // MAP_STATUS_CONFIG, the same source the map legend and the badges read.
    responding: { label: MAP_STATUS_CONFIG.responding.label, dot: 'bg-slate-400' },
    resolved: { label: 'Resolved', dot: 'bg-slate-400' },
    rejected: { label: 'Rejected', dot: 'bg-slate-400' },
};

const SEVERITY_CONFIG = {
    minor: { label: 'Minor', dot: 'bg-emerald-500' },
    moderate: { label: 'Moderate', dot: 'bg-amber-500' },
    severe: { label: 'Severe', dot: 'bg-orange-500' },
    critical: { label: 'Critical', dot: 'bg-red-500' },
};

const FILTERS = ['all', 'pending', 'verified', 'transferred', 'responding', 'resolved', 'rejected'];

const formatDate = (value, pattern = 'MMM d, yyyy, h:mm a') => {
    if (!value) return 'Not available';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Not available' : format(date, pattern);
};

// Incident date as two deliberate lines (date, then time) so the value never
// wraps mid-string and orphans "PM" in narrow grid cells.
const formatIncidentDateTime = (value) => {
    const datePart = formatDate(value, 'MMM d, yyyy');
    if (datePart === 'Not available') return datePart;
    const timePart = formatDate(value, 'h:mm a');
    return (
        <>
            <span className="block">{datePart}</span>
            <span className="block">{timePart}</span>
        </>
    );
};

const formatRelativeDate = (value) => {
    if (!value) return 'Unknown date';
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? 'Unknown date'
        : formatDistanceToNow(date, { addSuffix: true });
};

const formatCoordinates = (report) => {
    const lat = Number(report?.coordinates?.lat);
    const lng = Number(report?.coordinates?.lng);
    return Number.isFinite(lat) && Number.isFinite(lng)
        ? `${lat.toFixed(4)}, ${lng.toFixed(4)}`
        : 'Not available';
};

const formatIncidentType = (report) => getReportIncidentTypeLabel(report);

const getLocation = (report) => {
    const address = typeof report?.address === 'string' ? report.address.trim() : '';
    if (address) return address;
    const parts = [report?.barangay, getPhysicalMunicipality(report)]
        .filter((v) => typeof v === 'string' && v.trim())
        .map((v) => v.trim());
    if (parts.length) return parts.join(', ');
    return 'Location unavailable';
};

const getEvidenceFallback = (report) => {
    const images = Array.isArray(report?.images) ? report.images.filter(Boolean) : [];
    if (report?.evidence) return report.evidence;
    if (!images.length) return null;
    return {
        count: images.length,
        viewerAccess: 'original',
        items: images.map((img, i) => ({
            id: String(i),
            index: i,
            originalUrl: typeof img === 'string' ? img : (img?.originalUrl ?? img?.previewUrl ?? ''),
            previewUrl: typeof img === 'string' ? img : (img?.previewUrl ?? img?.originalUrl ?? ''),
            isOwner: true,
        })),
    };
};

const getEvidenceCount = (report) => {
    try {
        const fallback = getEvidenceFallback(report);
        const rawImages = Array.isArray(report?.images) ? report.images.filter(Boolean) : [];
        const normalized = normalizeEvidenceDescriptor(fallback, {
            isOwner: true,
            isOperational: false,
            rawImages,
        });
        return normalized?.evidenceCount ?? 0;
    } catch {
        return 0;
    }
};

// Mobile filter bottom sheet / modal
function MyReportsFilterModal({ isOpen, onClose, filterStatus, onApplyFilter, counts, totalReports, hiddenCount = 0, filterCategory = 'all' }) {
    const [draftStatus, setDraftStatus] = useState(filterStatus);
    const [draftCategory, setDraftCategory] = useState(filterCategory);
    const modalId = useId();

    useEffect(() => {
        if (isOpen) {
            setDraftStatus(filterStatus);
            setDraftCategory(filterCategory);
        }
    }, [isOpen, filterStatus, filterCategory]);

    useEffect(() => {
        if (!isOpen) return undefined;
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen || typeof document === 'undefined') return null;

    const handleApply = () => {
        onApplyFilter(draftStatus, draftCategory);
        onClose();
    };

    const handleClear = () => {
        setDraftStatus('all');
        setDraftCategory('all');
    };

    const categoryButtonClass = (isSelected) => `flex w-full items-center justify-between rounded px-3 py-2.5 text-sm cursor-pointer ${
        isSelected
            ? 'font-semibold text-gray-900 dark:text-white'
            : 'font-normal text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
    }`;

    return createPortal(
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
            <div
                className="fixed inset-0 bg-black/40"
                onClick={onClose}
                aria-hidden="true"
            />
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${modalId}-title`}
                className="relative z-10 flex max-h-[85vh] w-full max-w-md flex-col rounded-md border border-gray-200 bg-white dark:border-white/10 dark:bg-[#0c1813]"
            >
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4">
                    <h3 id={`${modalId}-title`} className="text-sm font-semibold text-gray-900 dark:text-white">
                        Filter reports by status
                    </h3>
                    <button
                        type="button"
                        onClick={onClose}
                        className="min-h-[44px] px-2 text-sm font-medium text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white cursor-pointer"
                    >
                        Close
                    </button>
                </div>

                {/* Options List */}
                <div className="flex-1 overflow-y-auto px-2 pb-2">
                    <p className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                        Status
                    </p>
                    {FILTERS.map((filterKey) => {
                        const count = filterKey === 'all' ? totalReports : (counts[filterKey] || 0);
                        if (filterKey !== 'all' && count === 0) return null;
                        const isSelected = draftStatus === filterKey;
                        const label = filterKey === 'all' ? 'All records' : STATUS_CONFIG[filterKey]?.label;

                        return (
                            <button
                                key={filterKey}
                                type="button"
                                onClick={() => setDraftStatus(filterKey)}
                                aria-pressed={isSelected}
                                className={`flex w-full items-center justify-between rounded px-3 py-2.5 text-sm cursor-pointer ${
                                    isSelected
                                        ? 'font-semibold text-gray-900 dark:text-white'
                                        : 'font-normal text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
                                }`}
                            >
                                <span>{label}</span>
                                <span className="text-xs tabular-nums text-gray-400">{count}</span>
                            </button>
                        );
                    })}
                    {/* Visibility grouping (not a report status): shown only
                        when the reporter actually has hidden reports. */}
                    {hiddenCount > 0 && (
                        <button
                            key="hidden"
                            type="button"
                            onClick={() => setDraftStatus('hidden')}
                            aria-pressed={draftStatus === 'hidden'}
                            className={`flex w-full items-center justify-between rounded px-3 py-2.5 text-sm cursor-pointer ${
                                draftStatus === 'hidden'
                                    ? 'font-semibold text-gray-900 dark:text-white'
                                    : 'font-normal text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white'
                            }`}
                        >
                            <span>Hidden from my list</span>
                            <span className="text-xs tabular-nums text-gray-400">{hiddenCount}</span>
                        </button>
                    )}

                    {/* Category filter (client-side, like status) */}
                    <p className="px-3 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                        Category
                    </p>
                    {CATEGORY_FILTER_OPTIONS.map((option) => {
                        const isSelected = draftCategory === option.value;
                        return (
                            <button
                                key={option.value}
                                type="button"
                                onClick={() => setDraftCategory(option.value)}
                                aria-pressed={isSelected}
                                className={categoryButtonClass(isSelected)}
                            >
                                <span>{option.label}</span>
                            </button>
                        );
                    })}
                </div>

                {/* Footer Actions */}
                <div className="flex items-center justify-between px-5 py-4">
                    <button
                        type="button"
                        onClick={handleClear}
                        className="min-h-[44px] text-sm font-medium text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white cursor-pointer"
                    >
                        Clear all
                    </button>
                    <div className="flex items-center gap-2">
                        <Button variant="ghost" size="sm" onClick={onClose}>
                            Cancel
                        </Button>
                        <Button variant="primary" size="sm" className="rounded-md" onClick={handleApply}>
                            Apply filters
                        </Button>
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    );
}

// Confirm modal for per-reporter hiding (NOT a delete). Mirrors the
// MyReportsFilterModal portal pattern: bottom sheet on mobile, centered
// dialog on sm+, Escape-to-close, dark-mode aware.
function MyReportsHideConfirmModal({ isOpen, onClose, onConfirm, confirming }) {
    const modalId = useId();

    useEffect(() => {
        if (!isOpen) return undefined;
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen || typeof document === 'undefined') return null;

    return createPortal(
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
            <div
                className="fixed inset-0 bg-black/40"
                onClick={onClose}
                aria-hidden="true"
            />
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${modalId}-title`}
                aria-describedby={`${modalId}-description`}
                className="relative z-10 w-full max-w-md rounded-md border border-gray-200 bg-white p-5 dark:border-white/10 dark:bg-[#0c1813]"
            >
                <h3 id={`${modalId}-title`} className="text-sm font-semibold text-gray-900 dark:text-white">
                    Remove from my list?
                </h3>
                <p id={`${modalId}-description`} className="mt-2 text-sm leading-relaxed text-gray-600 dark:text-gray-400">
                    This removes the report from your list only. It stays in the official accident history and remains visible to emergency responders and admins.
                </p>
                <div className="mt-5 flex items-center justify-end gap-2">
                    <Button variant="ghost" size="md" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button
                        variant="secondary"
                        size="md"
                        className="rounded-md"
                        onClick={onConfirm}
                        disabled={confirming}
                    >
                        {confirming ? 'Removing…' : 'Remove from list'}
                    </Button>
                </div>
            </div>
        </div>,
        document.body,
    );
}

const MyReportsSkeleton = () => (
    <div role="status" aria-busy="true" aria-label="Loading submitted reports">
        <span className="sr-only">Loading submitted reports</span>
        <div className="border-t border-gray-200 py-6 dark:border-white/10">
            <Skeleton variant="text" role={null} className="h-3 w-40" />
            <div className="mt-4 grid grid-cols-2 gap-6 sm:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                    <div key={i}>
                        <Skeleton variant="text" role={null} className="h-3 w-20" />
                        <Skeleton variant="text" role={null} className="mt-2 h-7 w-12" />
                    </div>
                ))}
            </div>
        </div>
        <div className="border-t border-gray-200 py-6 dark:border-white/10">
            <Skeleton variant="text" role={null} className="h-3 w-32" />
            <div className="mt-4 space-y-4">
                {[0, 1, 2].map((i) => (
                    <div key={i}>
                        <Skeleton variant="text" role={null} className="h-4 w-3/4" />
                        <Skeleton variant="text" role={null} className="mt-1.5 h-3 w-1/2 opacity-70" />
                    </div>
                ))}
            </div>
        </div>
    </div>
);

function MyReportsPage() {
    // Session-scoped key (no user id needed): the whole cache is wiped on
    // logout/session-expiry, so entries can never leak across accounts.
    const cacheKey = 'my-reports:list';
    const [reports, setReports] = useState(() => {
        const stale = getStaleData(cacheKey);
        return Array.isArray(stale) ? stale : [];
    });
    const [loading, setLoading] = useState(() => {
        const stale = getStaleData(cacheKey);
        return Array.isArray(stale) ? false : true;
    });
    const [error, setError] = useState('');
    const [selectedReportId, setSelectedReportId] = useState(null);
    const [filterStatus, setFilterStatus] = useState('all');
    const [filterCategory, setFilterCategory] = useState('all');
    const [filterModalOpen, setFilterModalOpen] = useState(false);
    const [viewerItem, setViewerItem] = useState(null);
    const [updateDialogReportId, setUpdateDialogReportId] = useState(null);
    const [fixingClientReportId, setFixingClientReportId] = useState(null);
    const [highlightedUpdates, setHighlightedUpdates] = useState({});
    const [submittingUpdateId, setSubmittingUpdateId] = useState(null);
    // Per-reporter visibility (NOT a delete): reports the reporter removed
    // from their own views. Fetched separately; the main list never includes
    // them (the server excludes them from the default my-reports query).
    const [hiddenReports, setHiddenReports] = useState([]);
    const [hideConfirmReportId, setHideConfirmReportId] = useState(null);
    const [hidingReportId, setHidingReportId] = useState(null);
    const [searchParams] = useSearchParams();
    const { subscribe } = useSocket();
    const { isOnline } = useConnectivity();
    const {
        pendingCount,
        deliverableCount,
        blockedReports,
        isSyncing,
        sync: syncOfflineReports,
        resolveBlockedReport,
        discardReport,
        // Defaulted so a consumer (or a test double) that predates the field
        // renders the list instead of crashing on Object.values(undefined).
        pendingPhotosByReport = {},
        pendingVideos = 0,
    } = useOfflineReportSync();
    const requestedReportId = searchParams.get('report');
    const requestedStatus = searchParams.get('status');
    const itemRefs = useRef({});

    const fetchReports = useCallback(async (silent = false, { force = false } = {}) => {
        const stale = getStaleData(cacheKey);
        if (Array.isArray(stale) && stale.length > 0) {
            setReports(stale.filter(Boolean));
            setLoading(false);
        } else if (!silent) {
            setLoading(true);
        }

        // Avoid micro-burst revalidation within 4 seconds unless forced or cold
        if (!force && stale && isRecentlyRevalidated(cacheKey, 4000)) {
            return;
        }

        try {
            const response = await dedupedFetch(`fetch:${cacheKey}`, () => reportsAPI.getMyReports());
            const raw = response?.data?.data;
            const nextReports = Array.isArray(raw)
                ? raw
                : (Array.isArray(raw?.reports) ? raw.reports : []);
            setReports(nextReports.filter(Boolean));
            setCachedData(cacheKey, nextReports);
            setError('');
        } catch (err) {
            console.error('Failed to fetch reports:', err);
            if (!Array.isArray(getStaleData(cacheKey))) {
                setError('Unable to load your submitted reports.');
            }
            if (!silent && !Array.isArray(getStaleData(cacheKey))) {
                toast.error('Failed to load your reports');
            }
        } finally {
            setLoading(false);
        }
    }, [cacheKey]);

    const totalPendingPhotos = useMemo(
        () => Object.values(pendingPhotosByReport).reduce((sum, count) => sum + count, 0),
        [pendingPhotosByReport],
    );
    const lastPendingVideos = useRef(pendingVideos);
    useEffect(() => {
        if (pendingVideos < lastPendingVideos.current) void fetchReports(true, { force: true });
        lastPendingVideos.current = pendingVideos;
    }, [pendingVideos, fetchReports]);

    const lastPendingPhotosRef = useRef(totalPendingPhotos);
    useEffect(() => {
        const previous = lastPendingPhotosRef.current;
        lastPendingPhotosRef.current = totalPendingPhotos;
        // A photo leaving the queue means one reached the server. Refetch so the
        // server-derived pending count catches up and the badge can clear
        // instead of flipping to "not uploaded".
        //
        // Forced: without it the 4s micro-burst guard can swallow the refetch
        // when the last photos drain back-to-back, leaving the badge stuck
        // until a manual reload.
        if (totalPendingPhotos < previous) void fetchReports(true, { force: true });
    }, [totalPendingPhotos, fetchReports]);

    // Best-effort fetch of the reporter's hidden reports (powers the 'Hidden'
    // filter entry and its count). A failure here never blocks the main list.
    const fetchHiddenReports = useCallback(async () => {
        try {
            const response = await reportsAPI.getMyReports({ hidden: 'only' });
            const raw = response?.data?.data;
            setHiddenReports(Array.isArray(raw) ? raw.filter(Boolean) : []);
        } catch {
            // Keep whatever was there; hiding/unhiding still works.
        }
    }, []);

    useEffect(() => {
        fetchReports();
        fetchHiddenReports();
    }, [fetchReports, fetchHiddenReports]);

    useEffect(() => {
        if (!requestedReportId) return;
        const safeReports = Array.isArray(reports) ? reports : [];
        if (!safeReports.filter(Boolean).some((report) => String(report?._id) === requestedReportId)) return;
        setFilterStatus('all');
        setSelectedReportId(String(requestedReportId));
    }, [reports, requestedReportId]);

    // Deep links from dashboard KPI cards (e.g. /my-reports?status=resolved).
    // Skipped when a specific report is requested — the report takes over the view.
    useEffect(() => {
        if (requestedReportId || !requestedStatus) return;
        if (requestedStatus === 'active' || FILTERS.includes(requestedStatus)) {
            setFilterStatus(requestedStatus);
        }
    }, [requestedReportId, requestedStatus]);

    const toggleReportSelected = useCallback((id) => {
        if (!id) return;
        const strId = String(id);
        setSelectedReportId((current) => (current && String(current) === strId ? null : strId));
    }, []);

    useEffect(() => {
        if (!selectedReportId) return undefined;

        const el = itemRefs.current[selectedReportId];
        if (!el) return undefined;

        const frameId = window.requestAnimationFrame(() => {
            const prefersReducedMotion = typeof window !== 'undefined'
                && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

            try {
                el.scrollIntoView({
                    behavior: prefersReducedMotion ? 'auto' : 'smooth',
                    block: 'nearest',
                });
            } catch {
                el.scrollIntoView?.();
            }
        });

        return () => window.cancelAnimationFrame(frameId);
    }, [selectedReportId]);

    useEffect(() => {
        const updateReport = (id, changes) => {
            if (id === null || id === undefined || id === '') return;
            const targetId = String(id);
            setReports((current) => (Array.isArray(current) ? current : []).filter(Boolean).map((report) => (
                String(report?._id) === targetId
                    ? (typeof changes === 'function' ? changes(report) : { ...report, ...changes })
                    : report
            )));
        };

        const unsubRespond = subscribe('reportResponded', (data) => {
            updateReport(data?.id ?? data?._id, (report) => ({
                ...report,
                status: 'responding',
                respondedBy: report.respondedBy || data?.respondedBy,
                respondedAt: report.respondedAt || data?.respondedAt,
            }));
        });
        const unsubResolve = subscribe('reportResolved', (data) => {
            updateReport(data?.id ?? data?._id, {
                status: 'resolved',
                resolvedBy: data?.resolvedBy,
                resolvedAt: data?.resolvedAt,
            });
        });
        const unsubResolutionDetails = subscribe('reportResolutionDetails', (data) => {
            updateReport(data?.id ?? data?._id, {
                status: 'resolved',
                resolvedBy: data?.resolvedBy,
                resolvedAt: data?.resolvedAt,
                resolutionNotes: data?.resolutionNotes,
                isFalseInformation: data?.isFalseInformation === true,
            });
        });
        const unsubVerify = subscribe('reportVerified', (data) => {
            updateReport(data?.id ?? data?._id, { status: 'verified' });
        });
        const unsubReject = subscribe('reportRejected', (data) => {
            updateReport(data?.id ?? data?._id, { status: 'rejected', rejectionReason: data?.reason });
        });
        const unsubTransfer = subscribe('reportTransferred', (data) => {
            updateReport(data?.id ?? data?._id, {
                status: data?.status || 'transferred',
                municipalityName: data?.toMunicipality || data?.municipalityName,
            });
        });
        const unsubDelete = subscribe('reportDeleted', (data) => {
            const deleteId = data?.id ?? data?._id;
            if (deleteId === null || deleteId === undefined || deleteId === '') return;
            const targetId = String(deleteId);
            setReports((current) => (Array.isArray(current) ? current : []).filter(Boolean).filter((report) => String(report?._id) !== targetId));
        });
        // Per-reporter visibility (scoped to this user's room server-side):
        // 'reportHidden' drops the row from the personal list, 'reportUnhidden'
        // silently refetches so a restored report reappears. Never touches the
        // admin 'reportDeleted' flow above.
        const unsubHidden = subscribe('reportHidden', (data) => {
            const hiddenId = data?.id ?? data?._id;
            if (hiddenId === null || hiddenId === undefined || hiddenId === '') return;
            const targetId = String(hiddenId);
            setReports((current) => (Array.isArray(current) ? current : []).filter(Boolean).filter((report) => String(report?._id ?? report?.id) !== targetId));
            fetchHiddenReports();
        });
        const unsubUnhidden = subscribe('reportUnhidden', () => {
            fetchReports(true);
            fetchHiddenReports();
        });
        const unsubReporterUpdate = subscribe('reportUpdatedByReporter', (data) => {
            const updateId = data?.id ?? data?._id;
            if (updateId === null || updateId === undefined || updateId === '' || !Array.isArray(data?.report?.reportUpdates)) return;
            updateReport(updateId, {
                reportUpdates: data.report.reportUpdates,
                status: data.report.status || data.status,
            });
        });
        // Evidence attached server-side (reportController emits 'reportEvidenceUpdated'
        // to the municipality and 'reporters' rooms): silently refetch through the
        // existing list flow when it targets the open report, so the gallery —
        // and its canonical preview-URL validation — picks up the new evidence.
        const unsubEvidenceUpdated = subscribe('reportEvidenceUpdated', (data) => {
            const evidenceReportId = data?.reportId ?? data?.id ?? data?._id;
            if (evidenceReportId === null || evidenceReportId === undefined || evidenceReportId === '') return;
            if (selectedReportId && String(evidenceReportId) === String(selectedReportId)) {
                fetchReports(true, { force: Boolean(data?.hasVideo) });
            }
        });

        return () => {
            unsubRespond();
            unsubResolve();
            unsubResolutionDetails();
            unsubVerify();
            unsubReject();
            unsubTransfer();
            unsubDelete();
            unsubHidden();
            unsubUnhidden();
            unsubReporterUpdate();
            unsubEvidenceUpdated();
        };
    }, [subscribe, fetchReports, fetchHiddenReports, selectedReportId]);

    // Per-reporter visibility (NOT a delete): removes the report from the
    // reporter's own views only. The record stays in accident history,
    // admin queues, and public feeds.
    const handleHideReport = async (reportId) => {
        if (!reportId || hidingReportId) return;
        const targetId = String(reportId);
        setHidingReportId(targetId);
        try {
            await reportsAPI.hideMyReport(targetId);
            toast.success('Removed from your list');
            setHideConfirmReportId(null);
            if (String(selectedReportId) === targetId) setSelectedReportId(null);
            setReports((current) => (Array.isArray(current) ? current : []).filter(Boolean)
                .filter((report) => String(report?._id ?? report?.id) !== targetId));
            fetchHiddenReports();
        } catch {
            toast.error('Could not remove the report. Check your connection and try again.');
        } finally {
            setHidingReportId(null);
        }
    };

    const handleUnhideReport = async (reportId) => {
        if (!reportId || hidingReportId) return;
        const targetId = String(reportId);
        setHidingReportId(targetId);
        try {
            await reportsAPI.unhideMyReport(targetId);
            toast.success('Restored to your list');
            setHiddenReports((current) => (Array.isArray(current) ? current : []).filter(Boolean)
                .filter((report) => String(report?._id ?? report?.id) !== targetId));
            if (String(selectedReportId) === targetId) setSelectedReportId(null);
            fetchReports(true);
        } catch {
            toast.error('Could not restore the report. Check your connection and try again.');
        } finally {
            setHidingReportId(null);
        }
    };

    const handleSubmitUpdate = async (reportId, update) => {        setSubmittingUpdateId(reportId);
        try {
            const response = await reportsAPI.addUpdate(reportId, update);
            const responseData = response.data?.data || {};
            const serverReport = responseData.report;
            const latestUpdate = responseData.latestUpdate;

            setReports((current) => (Array.isArray(current) ? current : []).filter(Boolean).map((report) => (
                String(report?._id) === String(reportId)
                    ? {
                        ...report,
                        ...serverReport,
                        reportUpdates: Array.isArray(serverReport?.reportUpdates)
                            ? serverReport.reportUpdates
                            : (latestUpdate ? [...(Array.isArray(report?.reportUpdates) ? report.reportUpdates : []), latestUpdate] : report?.reportUpdates),
                    }
                    : report
            )));
            if (latestUpdate?._id) {
                setHighlightedUpdates((current) => ({ ...current, [reportId]: latestUpdate._id }));
            }
            setSelectedReportId(reportId);
            toast.success('Situation update sent');
            return { success: true, latestUpdate };
        } catch (err) {
            return {
                success: false,
                message: err.response?.data?.message || 'The update could not be sent. Check your connection and try again.',
            };
        } finally {
            setSubmittingUpdateId(null);
        }
    };

    const getAgencyLabel = (agency) => {
        const labels = { MDRRMO: 'MDRRMO', PNP: 'PNP', 'Medical Team': 'Medical Team', BFP: 'BFP', LGU: 'MDRRMO' };
        return agency ? (labels[agency] || agency) : 'Assigned response team';
    };

    const counts = useMemo(() => (Array.isArray(reports) ? reports : []).filter(Boolean).reduce((result, report) => {
        const status = report?.status;
        if (!status) return result;
        result[status] = (result[status] || 0) + 1;
        return result;
    }, {}), [reports]);

    const stats = useMemo(() => {
        const safeReports = Array.isArray(reports) ? reports : [];
        return {
            total: safeReports.length,
            pending: counts.pending || 0,
            active: (counts.verified || 0) + (counts.transferred || 0) + (counts.responding || 0),
            resolved: counts.resolved || 0,
        };
    }, [counts, reports]);

    // 'hidden' is a visibility grouping, not a report status: the server
    // already returns only hidden reports for it, so it passes through.
    const filteredReports = useMemo(() => {
        const listSource = filterStatus === 'hidden' ? hiddenReports : reports;
        return (Array.isArray(listSource) ? listSource : [])
            .filter(Boolean)
            .filter((report) => {
                if (filterCategory !== 'all' && report?.incidentCategory !== filterCategory) return false;
                if (filterStatus === 'all' || filterStatus === 'hidden') return true;
                // 'active' is a dashboard-level grouping (verified + transferred + responding),
                // not a report status — it only arrives via ?status= deep links.
                if (filterStatus === 'active') return ['verified', 'transferred', 'responding'].includes(report?.status);
                return report?.status === filterStatus;
            })
            .sort((a, b) => new Date(b?.createdAt) - new Date(a?.createdAt));
    }, [filterStatus, filterCategory, reports, hiddenReports]);

    // Each card drives the ?status= deep-link filter via filterStatus. 'active'
    // is the dashboard-level grouping (verified + transferred + responding);
    // it is named by the existing "Filter: Active" chip, which also clears it.
    const metricCards = [
        { label: 'Total reports', value: stats.total, helper: 'All submissions', filter: 'all' },
        { label: 'Pending review', value: stats.pending, helper: 'Waiting for verification', filter: 'pending' },
        { label: 'Active', value: stats.active, helper: 'Verified or in response', filter: 'active' },
        { label: 'Resolved', value: stats.resolved, helper: 'Closed incidents', filter: 'resolved' },
    ];

    // Human label for the active filter chip (covers the 'active' dashboard
    // grouping, which has no desktop tab of its own).
    const activeFilterLabel = filterStatus === 'all'
        ? null
        : filterStatus === 'active'
            ? 'Active'
            : filterStatus === 'hidden'
                ? 'Hidden'
                : STATUS_CONFIG[filterStatus]?.label || filterStatus;

    return (
        <div className="page-shell max-w-5xl space-y-6">
            <PageHeader eyebrow="Your incident records" title="My reports" description="Track the review and response status of your incident submissions." />

            <OfflineQueueBanner
                pendingCount={pendingCount}
                deliverableCount={deliverableCount}
                blockedReports={blockedReports}
                isOnline={isOnline}
                isSyncing={isSyncing}
                onSync={async () => {
                    const res = await syncOfflineReports();
                    if (res?.sent > 0) {
                        fetchReports(true);
                    }
                }}
                onResolveBlocked={async (clientReportId, options) => {
                    const resolved = await resolveBlockedReport(clientReportId, options);
                    if (!resolved) {
                        // Nothing to retry: the entry left the queue between the
                        // render and the click (another tab delivered it).
                        toast.error('That queued report is no longer on this device.');
                    }
                }}
                onDiscard={async (clientReportId) => {
                    if (await discardReport(clientReportId)) {
                        toast.success('Queued report discarded.');
                    }
                }}
                onFixLocation={(clientReportId) => setFixingClientReportId(clientReportId)}
            />

            {loading ? (
                <MyReportsSkeleton />
            ) : error ? (
                <div className="flex flex-col gap-3 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 sm:flex-row sm:items-center sm:justify-between dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                    <div className="flex items-center gap-2">
                        <HiOutlineExclamationCircle className="h-5 w-5 shrink-0" />
                        <span>{error}</span>
                    </div>
                    <Button variant="dangerOutline" size="sm" className="rounded-md" onClick={() => fetchReports(false)}>
                        Retry
                    </Button>
                </div>
            ) : (
                <div>
                    {/* Summary KPI cards */}
                    <section aria-label="Report summary" className="metric-strip">
                        {metricCards.map(({ label, value, helper, filter }) => {
                            const isActive = filterStatus === filter;
                            return (
                                <button
                                    key={label}
                                    type="button"
                                    onClick={() => setFilterStatus(filter)}
                                    aria-pressed={isActive}
                                    aria-label={`${label}: ${value}, ${helper}`}
                                    className="metric-tile min-w-0 cursor-pointer p-3 text-left min-[360px]:p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 sm:p-[18px] md:p-5"
                                >
                                    <p className="metric-value">
                                        {value}
                                    </p>
                                    <p
                                        className="metric-label truncate"
                                        title={label}
                                    >
                                        {label}
                                    </p>
                                    <p
                                        className="metric-helper truncate"
                                        title={helper}
                                    >
                                        {helper}
                                    </p>
                                </button>
                            );
                        })}
                    </section>

                    {/* Submitted incident records */}
                    <section className="surface-panel mt-6 p-4 min-[400px]:p-5 sm:p-6" aria-label="Submitted reports">
                        <div className="flex min-w-0 items-center justify-between gap-2">
                            <h2
                                className="section-title min-w-0 truncate text-base min-[400px]:text-[17px]"
                                title={
                                    filterStatus === 'all'
                                        ? 'Submitted reports'
                                        : filterStatus === 'hidden'
                                            ? `Hidden reports · ${filteredReports.length}`
                                            : `Submitted reports · ${filteredReports.length} of ${Array.isArray(reports) ? reports.length : 0}`
                                }
                            >
                                {filterStatus === 'all'
                                    ? 'Submitted reports'
                                    : filterStatus === 'hidden'
                                        ? `Hidden reports · ${filteredReports.length}`
                                        : `Submitted reports · ${filteredReports.length} of ${Array.isArray(reports) ? reports.length : 0}`}
                            </h2>

                            {(Array.isArray(reports) ? reports.length : 0) > 0 && (
                                <button
                                    type="button"
                                    onClick={() => setFilterModalOpen(true)}
                                    className="inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap px-1 text-xs font-semibold text-brand-700 underline-offset-4 hover:text-brand-800 hover:underline min-[360px]:text-sm sm:hidden dark:text-sky-400 dark:hover:text-sky-300"
                                >
                                    <span>Filter reports{filterStatus !== 'all' || filterCategory !== 'all' ? ' · 1' : ''}</span>
                                </button>
                            )}
                        </div>

                        {/* Active filter chip — the only place the current filter
                            is named on mobile (desktop tabs are sm+ only). */}
                        {activeFilterLabel && (
                            <div className="mt-3 min-w-0">
                                <button
                                    type="button"
                                    onClick={() => setFilterStatus('all')}
                                    aria-label={`Clear ${activeFilterLabel} filter and show all reports`}
                                    className="inline-flex max-w-full min-h-10 items-center gap-1.5 rounded-md bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--surface-hover)]"
                                >
                                    <span className="truncate">Filter: {activeFilterLabel}</span>
                                    <HiOutlineX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                </button>
                            </div>
                        )}

                        {(Array.isArray(reports) ? reports.length : 0) > 0 && (
                            <div className="filter-tabs mt-4 hidden sm:flex" aria-label="Filter reports by status">
                                {FILTERS.map((filter) => {
                                    const safeLength = Array.isArray(reports) ? reports.length : 0;
                                    const count = filter === 'all' ? safeLength : (counts[filter] || 0);
                                    if (filter !== 'all' && count === 0) return null;
                                    const isActive = filterStatus === filter;
                                    const label = filter === 'all' ? 'All records' : STATUS_CONFIG[filter]?.label;

                                    return (
                                        <button
                                            key={filter}
                                            type="button"
                                            aria-pressed={isActive}
                                            onClick={() => setFilterStatus(filter)}
                                            className="filter-tab"
                                        >
                                            {label}
                                            <span className="ml-1.5 tabular-nums text-xs text-gray-400 dark:text-gray-500">{count}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {(Array.isArray(reports) ? reports.length : 0) === 0 ? (
                            <div className="py-12">
                                <h3 className="text-sm font-medium text-gray-900 dark:text-white">
                                    You have not submitted an incident report yet.
                                </h3>
                                <p className="mt-1 max-w-sm text-sm text-gray-500 dark:text-gray-400">
                                    Submit a new emergency or incident report to track its verification and response here.
                                </p>
                                <div className="mt-5">
                                    <Link
                                        to="/report"
                                        className="inline-flex h-10 items-center justify-center gap-1 whitespace-nowrap px-1 text-sm font-semibold text-red-600 transition-colors hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 dark:text-red-400 dark:hover:text-red-300"
                                    >
                                        <HiOutlineDocumentAdd className="h-4 w-4 shrink-0" aria-hidden="true" />
                                        Submit incident report
                                    </Link>
                                </div>
                            </div>
                        ) : filteredReports.length === 0 ? (
                            <div className="py-12">
                                <p className="text-sm text-gray-600 dark:text-gray-300">
                                    No reports match this status.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => setFilterStatus('all')}
                                    className="mt-2 min-h-[44px] text-sm font-medium text-brand-700 hover:text-brand-800 dark:text-sky-400 dark:hover:text-sky-300"
                                >
                                    Clear filter
                                </button>
                            </div>
                        ) : (
                            <ul className="divide-y divide-gray-200 dark:divide-white/10">
                                {filteredReports.map((report) => {
                                    if (!report || typeof report !== 'object') return null;
                                    const reportId = report?._id ?? report?.id;
                                    const isExpanded = Boolean(selectedReportId && String(selectedReportId) === String(reportId));
                                    const status = STATUS_CONFIG[report?.status] || STATUS_CONFIG.pending;
                                    const severity = SEVERITY_CONFIG[report?.severity] || SEVERITY_CONFIG.minor;
                                    const severityLabel = report?.severity ? (SEVERITY_CONFIG[report.severity]?.label || 'Minor') : 'Unknown';
                                    const isClosed = ['resolved', 'rejected'].includes(report?.status);
                                    const serverEvidencePending = Math.max(0, Number(report?.evidence?.pending) || 0);
                                    const localEvidencePending = pendingPhotosByReport[String(reportId)] || 0;

                                    // Shopee-style proof-of-resolution: the reporter opens the
                                    // resolution photos from the activity timeline, not from a
                                    // thumbnail grid. The payload is built directly so the
                                    // labels are correct without going through the gallery.
                                    const openResolutionPhotos = () => {
                                        const sources = (report?.resolutionImages || []).filter(Boolean);
                                        if (sources.length === 0) return;
                                        const items = sources.map((src, idx) => ({
                                            id: `resolution-${idx}`,
                                            index: idx,
                                            src,
                                            originalUrl: src,
                                            viewerAccess: 'original',
                                            sourceKind: 'authorized-original',
                                            isOwner: true,
                                            isForbiddenOriginal: false,
                                            isUnavailable: false,
                                            entityLabel: 'Resolution photo',
                                            originalNoun: 'Resolution photo',
                                            alt: `Resolution photo ${idx + 1}`,
                                        }));
                                        setViewerItem({
                                            index: 0,
                                            items,
                                            total: items.length,
                                            entityLabel: 'Resolution photo',
                                            originalNoun: 'Resolution photo',
                                        });
                                    };

                                    return (
                                        <li
                                            key={String(reportId ?? Math.random())}
                                            ref={(node) => {
                                                const refKey = String(reportId);
                                                if (node) {
                                                    itemRefs.current[refKey] = node;
                                                } else {
                                                    delete itemRefs.current[refKey];
                                                }
                                            }}
                                        >
                                        <article className="scroll-mt-20 sm:scroll-mt-24">
                                            {/* Row: single hairline accent marks expanded state */}
                                            <button
                                                type="button"
                                                onClick={() => toggleReportSelected(reportId)}
                                                aria-expanded={isExpanded}
                                                aria-label={`${isExpanded ? 'Collapse' : 'Expand'} details for report at ${getLocation(report)}`}
                                                className={`grid w-full min-h-[44px] grid-cols-[minmax(0,1fr)_24px] items-center gap-x-3 border-l-4 py-3 pl-3 text-left min-[400px]:gap-x-4 min-[400px]:pl-4 sm:grid-cols-[minmax(0,1fr)_120px_110px_24px] sm:py-4 cursor-pointer ${
                                                    isExpanded
                                                        ? 'border-l-brand-600'
                                                        : 'border-l-transparent'
                                                }`}
                                            >
                                                {/* Location & Title */}
                                                <div className="min-w-0">
                                                    <h3
                                                        className="line-clamp-2 text-sm font-medium leading-normal text-[var(--text-primary)] min-[400px]:text-[15px]"
                                                        title={getLocation(report)}
                                                    >
                                                        {getLocation(report)}
                                                    </h3>
                                                    <p
                                                        className="mt-0.5 truncate text-xs leading-snug text-gray-500 min-[400px]:text-[13px] dark:text-gray-400"
                                                        title={`${formatIncidentType(report)} · Submitted ${formatRelativeDate(report.createdAt)}`}
                                                    >
                                                        {formatIncidentType(report)} · Submitted {formatRelativeDate(report.createdAt)}
                                                    </p>
                                                    {serverEvidencePending > 0 && (
                                                        <p
                                                            className="mt-1 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400"
                                                            title={localEvidencePending > 0
                                                                ? 'Photos are queued on this device and upload automatically when the connection allows.'
                                                                : 'These photos have not reached the server yet.'}
                                                        >
                                                            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />
                                                            <span className="truncate">
                                                                {localEvidencePending > 0
                                                                    ? `Uploading ${localEvidencePending} photo${localEvidencePending === 1 ? '' : 's'}…`
                                                                    : `${serverEvidencePending} photo${serverEvidencePending === 1 ? '' : 's'} not uploaded`}
                                                            </span>
                                                        </p>
                                                    )}
                                                    <p
                                                        className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-xs leading-snug text-gray-500 sm:hidden dark:text-gray-400"
                                                        title={`Severity: ${severityLabel} · Status: ${status.label}`}
                                                    >
                                                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${severity.dot}`} aria-hidden="true" />
                                                        <span className="shrink-0">{severityLabel}</span>
                                                        <span className="shrink-0 text-gray-400 dark:text-gray-500" aria-hidden="true">·</span>
                                                        <span className="truncate">{status.label}</span>
                                                    </p>
                                                </div>

                                                <span
                                                    className="hidden truncate text-sm text-gray-500 sm:block dark:text-gray-400"
                                                    title={status.label}
                                                >
                                                    {status.label}
                                                </span>

                                                <span
                                                    className="hidden items-center gap-1.5 text-sm text-gray-500 sm:inline-flex dark:text-gray-400"
                                                    title={`Severity: ${severityLabel}`}
                                                >
                                                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${severity.dot}`} aria-hidden="true" />
                                                    <span className="truncate">{severityLabel}</span>
                                                </span>

                                                {/* Chevron Affordance */}
                                                <span className="flex items-center justify-end">
                                                    <HiOutlineChevronDown
                                                        className={`h-4 w-4 text-gray-400 transition-transform duration-150 ${
                                                            isExpanded ? 'rotate-180' : ''
                                                        }`}
                                                        aria-hidden="true"
                                                    />
                                                </span>
                                            </button>

                                            {/* Progressive Disclosure: Expanded Incident Dossier */}
                                            {isExpanded && (
                                                <div className="space-y-6 border-l-4 border-l-brand-600/30 border-t border-gray-100 py-6 pl-4 dark:border-white/5 dark:border-l-brand-500/30">
                                                    {/* 1. Incident Description */}
                                                    <div>
                                                        <h4 className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                                            Incident details
                                                        </h4>
                                                        <p className="mt-1.5 text-sm leading-relaxed text-gray-700 dark:text-gray-200">
                                                            {report?.description || (
                                                                <span className="text-gray-400 dark:text-gray-500">
                                                                    No description was added to this report.
                                                                    {!isClosed && ' You can add details with “Send situation update” below.'}
                                                                </span>
                                                            )}
                                                        </p>
                                                    </div>

                                                    {/* 2. Key Facts Grid */}
                                                    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
                                                        {[
                                                            { label: 'Incident date', value: formatIncidentDateTime(report?.incidentTime || report?.accidentTime || report?.createdAt) },
                                                            { label: 'Incident type', value: formatIncidentType(report) },
                                                            { label: 'Coordinates', value: formatCoordinates(report) },
                                                            // Distinct viewers, not total opens. The server derives this from the
                                                            // deduped ViewEvent rows, so repeat opens and a guest-then-signed-in
                                                            // visit count once.
                                                            { label: 'Report viewers', value: report?.viewerCount ?? 0 },
                                                            {
                                                                label: 'Severity',
                                                                value: (
                                                                    <span className="inline-flex items-center gap-1.5">
                                                                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${severity.dot}`} aria-hidden="true" />
                                                                        {severityLabel}
                                                                    </span>
                                                                ),
                                                            },
                                                            { label: 'Municipality', value: getPhysicalMunicipality(report) || 'Not available' },
                                                        ].map(({ label, value }) => (
                                                            <div key={label} className="min-w-0">
                                                                <dt className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                                                    {label}
                                                                </dt>
                                                                <dd className="mt-1 text-sm text-gray-900 dark:text-white">
                                                                    {value}
                                                                </dd>
                                                            </div>
                                                        ))}
                                                    </dl>

                                                    {/* 3. Operational State Details */}
                                                    <div>
                                                        <h4 className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                                            Status
                                                        </h4>
                                                        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-600 dark:text-gray-400">
                                                            <span className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 px-2.5 py-0.5 text-xs font-semibold text-gray-800 dark:border-white/10 dark:bg-white/5 dark:text-gray-200">
                                                                <span className={`h-1.5 w-1.5 rounded-full ${status.dot} ${['pending', 'responding'].includes(report?.status) ? 'animate-pulse' : ''}`} aria-hidden="true" />
                                                                {status.label}
                                                            </span>
                                                            <span>Updated {formatRelativeDate(report?.updatedAt || report?.createdAt)}</span>
                                                        </p>

                                                        {report?.respondedBy && (
                                                            <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
                                                                Response unit: {getAgencyLabel(report?.respondedBy?.agency || report?.responderAgency)}{' '}
                                                                {report?.respondedBy?.name ? `(${report.respondedBy.name})` : ''}
                                                            </p>
                                                        )}

                                                        {report?.status === 'resolved' && report?.isFalseInformation && (
                                                            <p className="mt-1.5 text-sm font-medium text-gray-700 dark:text-gray-300">
                                                                Closed as false information
                                                            </p>
                                                        )}

                                                        {report?.status === 'resolved' && report?.resolutionNotes && (
                                                            <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
                                                                Resolution notes: {report.resolutionNotes}
                                                            </p>
                                                        )}

                                                        {report?.status === 'rejected' && report?.rejectionReason && (
                                                            <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
                                                                Rejection reason: {report.rejectionReason}
                                                            </p>
                                                        )}
                                                    </div>

                                                    {/* 4. Evidence Gallery */}
                                                    <div>
                                                        <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                                            Evidence photos ({getEvidenceCount(report)})
                                                        </h4>
                                                        <ProtectedEvidenceGallery
                                                            images={Array.isArray(report?.images) ? report.images.filter(Boolean) : []}
                                                            evidence={getEvidenceFallback(report)}
                                                            videoReport={report}
                                                            isOwner={true}
                                                            variant="stacked"
                                                            onViewImage={(item) => setViewerItem(item)}
                                                        />
                                                    </div>

                                                    {/* 5. Incident Activity Log */}
                                                    <div aria-labelledby={`activity-heading-${reportId}`}>
                                                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                                            <h4
                                                                id={`activity-heading-${reportId}`}
                                                                className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400"
                                                            >
                                                                Activity
                                                            </h4>
                                                            {!isClosed ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setUpdateDialogReportId(reportId)}
                                                                    className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-brand-700 px-3 text-sm font-medium text-white hover:bg-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 sm:min-h-0 sm:h-9 dark:bg-brand-600 dark:hover:bg-brand-500"
                                                                >
                                                                    Send situation update
                                                                </button>
                                                            ) : (
                                                                <span className="text-xs text-gray-400 dark:text-gray-500">
                                                                    Updates closed
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div>
                                                            <ReportActivityTimeline
                                                                report={report}
                                                                highlightedUpdateId={highlightedUpdates[reportId]}
                                                                onViewResolutionPhotos={(report?.resolutionImages?.length || 0) > 0 ? openResolutionPhotos : undefined}
                                                            />
                                                        </div>
                                                    </div>

                                                    {/* 6. Personal visibility (NOT a delete): the report stays in
                                                        the official accident history and remains visible to
                                                        emergency responders and admins. */}
                                                    {filterStatus === 'hidden' ? (
                                                        <div>
                                                            <h4 className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                                                Hidden from your list
                                                            </h4>
                                                            <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
                                                                This report is hidden from your personal views only. It remains in the official accident history.
                                                            </p>
                                                            <Button
                                                                variant="outline"
                                                                size="md"
                                                                className="mt-2 rounded-md"
                                                                onClick={() => handleUnhideReport(reportId)}
                                                                disabled={hidingReportId === String(reportId)}
                                                            >
                                                                Restore to my list
                                                            </Button>
                                                        </div>
                                                    ) : (
                                                        <div>
                                                            <h4 className="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                                                Remove from my list
                                                            </h4>
                                                            <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
                                                                Hide this report from your personal views. It stays in the official accident history and remains visible to emergency responders and admins.
                                                            </p>
                                                            <Button
                                                                variant="outline"
                                                                size="md"
                                                                className="mt-2 rounded-md"
                                                                onClick={() => setHideConfirmReportId(reportId)}
                                                            >
                                                                Remove from my list
                                                            </Button>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </article>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>
                </div>
            )}

            <MyReportsFilterModal
                isOpen={filterModalOpen}
                onClose={() => setFilterModalOpen(false)}
                filterStatus={filterStatus}
                filterCategory={filterCategory}
                onApplyFilter={(status, category) => {
                    setFilterStatus(status);
                    setFilterCategory(category || 'all');
                }}
                counts={counts}
                totalReports={Array.isArray(reports) ? reports.length : 0}
                hiddenCount={hiddenReports.length}
            />

            <MyReportsHideConfirmModal
                isOpen={Boolean(hideConfirmReportId)}
                onClose={() => setHideConfirmReportId(null)}
                onConfirm={() => handleHideReport(hideConfirmReportId)}
                confirming={Boolean(hidingReportId)}
            />
            <SituationUpdateDialog
                isOpen={Boolean(updateDialogReportId)}
                report={(Array.isArray(reports) ? reports : []).filter(Boolean).find((report) => String(report?._id ?? report?.id) === String(updateDialogReportId)) || null}
                submitting={submittingUpdateId === updateDialogReportId}
                onClose={() => setUpdateDialogReportId(null)}
                onSubmit={(update) => handleSubmitUpdate(updateDialogReportId, update)}
            />
            <QueuedReportLocationFix
                isOpen={Boolean(fixingClientReportId && (Array.isArray(blockedReports) ? blockedReports : [])
                    .some((report) => report?.clientReportId === fixingClientReportId))}
                blockedReport={(Array.isArray(blockedReports) ? blockedReports : [])
                    .find((report) => report?.clientReportId === fixingClientReportId) || null}
                isOnline={isOnline}
                onClose={() => setFixingClientReportId(null)}
            />
            <ImageViewer
                isOpen={Boolean(viewerItem)}
                item={viewerItem}
                items={viewerItem?.items}
                initialIndex={viewerItem?.index ?? 0}
                onClose={() => setViewerItem(null)}
            />
        </div>
    );
}

export default MyReportsPage;
