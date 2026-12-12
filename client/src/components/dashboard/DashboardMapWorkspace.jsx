import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { formatIncidentTime as formatDate } from '../../utils/dateTimeUtils';
import toast from 'react-hot-toast';
import {
    HiChevronRight,
    HiOutlineBadgeCheck,
    HiOutlineArrowLeft,
    HiOutlineArrowRight,
    HiOutlineCheckCircle,
    HiOutlineClock,
    HiOutlineExclamationCircle,
    HiOutlineFilter,
    HiOutlineLightningBolt,
    HiOutlineRefresh,
    HiOutlineX,
} from 'react-icons/hi';
import MapView from '../map/MapView';
import MapIncidentDetails from '../map/MapIncidentDetails';
import HighRiskZoneDetails from '../map/HighRiskZoneDetails';
import MapOverlayPanel, { PANEL_SHEET_MEDIA_QUERY } from '../map/MapOverlayPanel';
import MapMobileFilterSheet from './MapMobileFilterSheet';
import { SkeletonRow } from '../ui/Skeleton';
import ScrollFadeRow from '../ui/ScrollFadeRow';
import MapFilterRail, { RAIL_TONES, getRailTone, getRailDotClass } from './MapFilterRail';
import {
    getFilteredMapReports,
    getMapCoordinates,
    getVisibleMapReports,
} from '../../utils/mapReports';
import { scheduleElementScroll } from '../../utils/mapNavigation';
import { toSafeArray, safeCount, normalizeMunicipalityKey, getEntityKey } from '../../utils/safeCollection';
import { getPhysicalMunicipality } from '../../utils/incidentDetails';
import {
    getMapRiskTypeConfig,
    getMapSeverityConfig,
    isRiskZoneLayerVisibleForFilter,
    MAP_STATUS_CONFIG,
} from '../../config/mapVisuals';
import { getMapExperience } from '../../config/mapExperience';
import {
    MAP_SCOPE_MUNICIPALITY,
    canUseMapScope,
    getMapScopePhrase,
    isIslandMapScope,
    normalizeMapScope,
} from '../../utils/mapScope';
import { canSelfDispatch, getIncidentCapabilities, isAdminReviewable } from '../adminReports/incidentReportConfig';
import useNow from '../../hooks/useNow';
import { getReportIncidentTypeLabel } from '../../config/incidentTypes';
import { getMunicipalityMapFocus, getIslandMapFocus } from '../../utils/sibuyanLocations';
import { buildActiveIncidentsSummary, buildReporterPendingSummary, countOwnedReports } from '../../utils/dashboardReports';

const STATUS_CONFIG = MAP_STATUS_CONFIG;
const MAP_SUMMARY_PANEL_ID = 'dashboard-map-summary-panel';
const OVERVIEW_PANEL_PREFIX = 'overview:';

/**
 * Whether the summary pane is currently a sheet standing over the map.
 *
 * Read at click time from the panel's own media query, so the two can never
 * disagree about the width where the pane stops sitting beside the canvas. The
 * Locate actions below collapse the pane only where it covers the map they just
 * moved: on a wider screen the records stay exactly as the viewer left them,
 * because hiding the list they clicked from is a view reset the camera move
 * never asked for. Falls back to the width comparison when `matchMedia` is
 * unavailable.
 */
const isSummaryPaneSheetViewport = () => {
    if (typeof window === 'undefined') return false;
    if (typeof window.matchMedia === 'function') return window.matchMedia(PANEL_SHEET_MEDIA_QUERY).matches;
    return window.innerWidth < 640;
};

/**
 * The phone map's frame: a 4:3 canvas whose height comes from its own width.
 *
 * It used to be a fraction of the viewport (52svh held between 320px and 440px),
 * which on a tall phone produced a portrait canvas — ~443px of height over ~325px
 * of width, a map stretched the wrong way round for reading terrain and how an
 * incident set spreads across it. A ratio cannot do that: the map is 4:3 at
 * every phone width, so it stays wide and balanced, and its height follows the
 * layout instead of the viewport's shape. At a 393x852 viewport that is ~259px;
 * at the ~322px content width this was measured against, ~241px.
 *
 * It also decouples the map from the viewport's height on purpose: the map is
 * drawn from its width alone, so the same phone shows the same map whatever
 * chrome the browser adds or removes above it.
 *
 * From sm the frame is the flat 460px it has always been, and at lg it takes the
 * column's remaining height — `aspect-auto` at both, because a ratio cannot
 * coexist with a height the layout sets (see the frame below).
 */
const PHONE_MAP_FRAME_CLASSES = 'aspect-[4/3] w-full';

/**
 * The records pane's box on a phone, while something is open in it.
 *
 * Deliberately no longer the map's frame. The two boxes are one at sm and up,
 * where the pane stands in the column beside the map: there a pane taller than
 * the map would paint past the canvas it describes, which is the whole reason
 * they were tied together. On a phone the box stands BELOW the map (see the
 * mobile order on the row below), so that constraint does not apply — and the
 * pane keeps the height a records list needs instead of inheriting a canvas
 * ratio: 52svh held between 320px and 440px, which is where the list, its queue
 * rail and its header all fit. Unchanged from the frame it used to share, so
 * nothing about opening a card behaves differently than it did.
 */
const PHONE_PANE_BOX_CLASSES = 'h-[52svh] min-h-[320px] max-h-[440px]';

const formatIncidentType = (report) => getReportIncidentTypeLabel(report);

/**
 * Nothing to list.
 *
 * The icon tile is neutral on purpose, even when the set that opened this pane
 * has a tone of its own: "no active incidents" is not a state, it is the
 * absence of one, and painting it amber or red would say something is wrong
 * where nothing is. The copy still names which set is empty.
 */
const EmptyState = ({ title, description, icon: Icon = HiOutlineCheckCircle }) => (
    <div className="px-4 py-10 text-center sm:px-5">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-gray-100 text-gray-400 ring-1 ring-gray-200/70 dark:bg-white/5 dark:text-gray-500 dark:ring-white/10">
            <Icon className="h-5 w-5" aria-hidden="true" />
        </div>
        <h3 className="mt-3 text-[13px] font-semibold text-gray-950 sm:text-sm dark:text-white">{title}</h3>
        <p className="mx-auto mt-1 max-w-[34ch] text-xs leading-relaxed text-gray-600 dark:text-gray-500">{description}</p>
    </div>
);

const IncidentList = ({ reports = [], emptyTitle, emptyDescription, onLocate, canLocate, onInspect, currentUserId = null, showOwnershipBadge = false }) => {
    const safeReports = toSafeArray(reports);
    if (safeReports.length === 0) {
        return <EmptyState title={emptyTitle} description={emptyDescription} />;
    }

    return (
        <div className="divide-y divide-gray-100 dark:divide-white/5">
            {safeReports.map((report, index) => {
                const status = STATUS_CONFIG[report?.status] || STATUS_CONFIG.pending;
                // MVP reporter-friendly: "Transferred" is operational jargon.
                // Reporters see "Coordinated" with the same dot color.
                const isTransferred = report?.status === 'transferred';
                const statusLabel = showOwnershipBadge && isTransferred ? 'Coordinated' : status.label;
                const coordinates = getMapCoordinates(report);
                const locateAvailable = Boolean(coordinates && onLocate && (!canLocate || canLocate(report)));
                const location = report?.address || report?.title || report?.barangay || report?.municipalityName || 'Location unavailable';
                // Only a record that carries a severity gets one printed — see the
                // supporting line below.
                const severity = report?.severity ? getMapSeverityConfig(report.severity) : null;
                const ownerId = report?.reporter && typeof report.reporter === 'object'
                    ? report.reporter._id ?? report.reporter.id
                    : report?.reporter ?? report?.reporterId ?? report?.ownerId ?? null;
                const isOwned = showOwnershipBadge && Boolean(currentUserId && ownerId && String(ownerId) === String(currentUserId))
                    || (showOwnershipBadge && report?.isOwnedByCurrentUser === true);
                return (
                    <article key={getEntityKey(report, `report-${index}`)} className="group px-4 py-3.5 transition-colors hover:bg-gray-50 sm:px-5 dark:hover:bg-white/[0.02]">
                        <div className="min-w-0">
                            {/* The place names the row; everything under it is
                                supporting detail, stepped down by size, weight and
                                colour rather than by a third container. */}
                            <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold leading-snug tracking-tight text-gray-950 break-words sm:text-sm dark:text-white">
                                <span className="min-w-0 break-words">{location}</span>
                                {isOwned && (
                                    <span className="inline-flex shrink-0 items-center rounded-md bg-brand-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-800 dark:bg-brand-500/15 dark:text-sky-300">
                                        Yours
                                    </span>
                                )}
                            </h3>
                            {/* What it is, then what state it is in. The state is a
                                chip rather than the bare dot-and-word it replaced,
                                because it is the one fact a reader triages on and
                                the chip is the same treatment the hazard rows in
                                this pane already give their class. Its dot and
                                colours come from `MAP_STATUS_CONFIG`, the lookup
                                the queue tabs, the legend and the details chips
                                read, so one incident cannot be described in two
                                colours on one screen. */}
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="text-xs font-medium text-gray-600 dark:text-gray-300">{formatIncidentType(report)}</span>
                                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${status.badge}`}>
                                    <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${status.dot}`} />
                                    {statusLabel}
                                </span>
                                {showOwnershipBadge && isTransferred && (
                                    <span className="text-[11px] font-normal text-gray-500 dark:text-gray-400">still being handled</span>
                                )}
                            </div>
                            {/* Where, how bad, when — one line of support, and every
                                part of it atomic: a date broken after "7:15" reads
                                as a missing value rather than as a wrapped one, so
                                the time is `nowrap` and the line wraps between
                                facts instead. Severity prints only when the record
                                carries one; inventing "Moderate" for a report that
                                never recorded a severity would be a fact this row
                                made up. */}
                            <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-normal text-gray-500 dark:text-gray-400">
                                <span className="min-w-0 break-words">{getPhysicalMunicipality(report) || 'Municipality unavailable'}</span>
                                {severity && (
                                    <>
                                        <span aria-hidden="true" className="text-gray-300 dark:text-gray-600">·</span>
                                        <span className="inline-flex shrink-0 items-center gap-1.5">
                                            <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${severity.dot}`} />
                                            <span>{severity.label}</span>
                                        </span>
                                    </>
                                )}
                                <span aria-hidden="true" className="text-gray-300 dark:text-gray-600">·</span>
                                <span className="whitespace-nowrap tabular-nums">{formatDate(report.incidentTime || report.createdAt || report.resolvedAt)}</span>
                            </p>
                        </div>
                        {/* No rule above the actions: the row divider already
                            separates rows, and a second line inside every row made
                            the list read as a stack of boxes. */}
                        <div className="mt-2 flex items-center justify-between gap-3">
                            {onInspect && (
                                <button
                                    type="button"
                                    onClick={() => onInspect(report)}
                                    className="-ml-2 inline-flex min-h-9 cursor-pointer items-center rounded-md px-2 text-xs font-semibold text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 sm:min-h-8 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-white"
                                >
                                    View details
                                </button>
                            )}
                            {locateAvailable && (
                                <button
                                    type="button"
                                    // The camera move is the whole action. The
                                    // handler cancels the click's default so a
                                    // Locate that ever lands inside a link or a
                                    // form ancestor still only flies the map —
                                    // never submits, navigates, or rewrites the
                                    // route — and stops it there rather than
                                    // letting the row act on the same click.
                                    onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onLocate(report);
                                    }}
                                    className="ml-auto inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 sm:min-h-8 dark:text-sky-400 dark:hover:bg-white/5"
                                >
                                    <span>Locate</span>
                                    <HiOutlineArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                            )}
                        </div>
                    </article>
                );
            })}
        </div>
    );
};

const PanelLoadingState = ({ label = 'Loading panel content' }) => (
    <div className="divide-y divide-gray-100 dark:divide-white/5 py-1" role="status" aria-busy="true">
        <span className="sr-only">{label}</span>
        {[0, 1, 2].map((i) => (
            <SkeletonRow key={i} lines={2} trailingAction className="p-3 sm:p-4" role={null} />
        ))}
    </div>
);

/**
 * The pane could not load what it was opened to show. Unlike an empty set, this
 * one IS a state worth a tone: the tile takes the error red, so the pane reads
 * as broken rather than as quiet, and the retry sits beside the explanation it
 * belongs to.
 */
const PanelErrorState = ({ title, description, onRetry }) => (
    <div className="px-4 py-8 text-center sm:px-5" role="alert">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-red-600 ring-1 ring-red-100 dark:bg-red-500/10 dark:text-red-300 dark:ring-red-500/20">
            <HiOutlineExclamationCircle className="h-5 w-5" aria-hidden="true" />
        </div>
        <h3 className="mt-3 text-[13px] font-semibold text-gray-900 sm:text-sm dark:text-white">{title}</h3>
        <p className="mx-auto mt-1 max-w-[34ch] text-xs leading-relaxed text-gray-600 dark:text-gray-500 break-words">{description}</p>
        {onRetry && (
            <button
                type="button"
                onClick={onRetry}
                className="mt-3.5 inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 ring-1 ring-gray-200 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 dark:bg-white/5 dark:text-gray-200 dark:ring-white/10 dark:hover:bg-white/10 cursor-pointer"
            >
                <HiOutlineRefresh className="h-3.5 w-3.5" aria-hidden="true" />
                Retry
            </button>
        )}
    </div>
);

const TrustPointsSummary = ({ value = 0 }) => (
    <div className="p-4 sm:p-5 text-center">
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Current score</p>
        <p className="mt-1 text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">{value}</p>
        <p className="mt-2.5 border-t border-gray-100/80 pt-2.5 text-xs leading-relaxed text-gray-600 dark:border-white/5 dark:text-gray-300">
            Your current reporter standing is calculated from reports that are presently verified or resolved.
        </p>
    </div>
);

const RiskZoneList = ({ zones = [], onInspect, onLocate, loading = false, error = '', onRetry }) => {
    const safeZones = toSafeArray(zones);
    if (loading && safeZones.length === 0) {
        return <PanelLoadingState label="Loading risk zones" />;
    }

    if (error) {
        // The same state the incident lists show, because it is the same
        // situation: the pane cannot list what it was opened for. Two bespoke
        // error blocks is how one pane ends up with two ways of saying it.
        return (
            <PanelErrorState
                title="Risk zones unavailable"
                description={error}
                onRetry={onRetry}
            />
        );
    }

    if (!safeZones.length) {
        return <EmptyState title="No active risk zones" description="No high-risk areas are currently listed." />;
    }

    return (
        <div className="divide-y divide-gray-100 dark:divide-white/5">
            {safeZones.map((zone, index) => {
                const config = getMapRiskTypeConfig(zone?.type);
                const coordinates = getMapCoordinates(zone);
                return (
                    <article key={getEntityKey(zone, `zone-${index}`)} className="group px-4 py-3.5 transition-colors hover:bg-gray-50 sm:px-5 dark:hover:bg-white/[0.02]">
                        <div className="min-w-0">
                            {/* Same row hierarchy as an incident above it: the name
                                leads, the hazard class is a badge rather than a
                                coloured line of text, and the supporting detail sits
                                a step down. One list, one reading order, whether the
                                row is a report or a zone. */}
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <h3 className="text-[13px] sm:text-sm font-semibold tracking-tight text-gray-950 dark:text-white break-words leading-snug">{zone.name || 'Unnamed zone'}</h3>
                                <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${config.badge}`}>
                                    {config.label}
                                </span>
                            </div>
                            <p className="mt-1.5 text-xs leading-relaxed text-gray-600 line-clamp-2 dark:text-gray-300 break-words">{zone.address || zone.description || 'No description provided.'}</p>
                            <p className="mt-1.5 text-[11px] leading-normal text-gray-500 break-words dark:text-gray-400">
                                {zone.municipality || zone.municipalityName || 'Sibuyan Island'}{zone.barangay ? ` · ${zone.barangay}` : ''} <span aria-hidden="true">·</span> {Number.isFinite(Number(zone.radius)) && Number(zone.radius) > 0 ? `${Number(zone.radius)} m radius` : 'Radius unavailable'}
                            </p>
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-3">
                            {onInspect && (
                                <button
                                    type="button"
                                    onClick={() => onInspect(zone)}
                                    className="-ml-2 inline-flex min-h-9 cursor-pointer items-center rounded-md px-2 text-xs font-semibold text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 sm:min-h-8 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-white"
                                >
                                    View details
                                </button>
                            )}
                            {coordinates && (
                                <button
                                    type="button"
                                    // Same contract as the incident row's Locate:
                                    // fly the map, touch nothing else.
                                    onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onLocate(zone);
                                    }}
                                    className="ml-auto inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-brand-700 transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 sm:min-h-8 dark:text-sky-400 dark:hover:bg-white/5"
                                >
                                    <span>Locate</span>
                                    <HiOutlineArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                            )}
                        </div>
                    </article>
                );
            })}
        </div>
    );
};

/**
 * The card's trailing affordance, and the only thing that tells a reader whether
 * tapping will change the map.
 *
 * A chevron means "this opens the matching set and points the map at it", and
 * now every card does that, so the affordance is unconditional. It used to have
 * a list-icon twin for the two cards that opened a list without touching the
 * map; a second icon is only worth its ink while a card exists that needs it,
 * and the moment one card wore the wrong one the pattern stopped being readable.
 */
const MetricStripAffordance = ({ selected = false }) => (
    <HiChevronRight
        className={`h-4 w-4 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5 ${selected
            ? 'text-brand-700 dark:text-sky-300'
            : 'text-gray-400 group-hover:text-brand-700 dark:text-gray-500 dark:group-hover:text-sky-300'
            }`}
        aria-hidden="true"
    />
);

const MetricStripItem = ({
    label, value, helper, onClick, selected, statusDot, loading = false, className = '',
}) => (
    <button
        type="button"
        onClick={onClick}
        aria-pressed={selected}
        aria-expanded={selected}
        aria-controls={MAP_SUMMARY_PANEL_ID}
        aria-busy={loading || undefined}
        aria-label={`View ${value} ${label.toLowerCase()}. ${helper}`}
        title={`${value} ${label} — ${helper}`}
        // No hover translate: at lg these cards stack in a column, where nudging
        // one card up by a pixel reads as the whole column twitching rather than
        // as that card lifting out of a row.
        //
        // One padding per arrangement, and the two ends are the ones that are
        // easy to get wrong. On a phone the card is one of four in a two-by-two
        // band above the map — the whole KPI area, and the map's loss — so
        // `px-2 py-2` is the tightest step that still reads as a card, and the
        // horizontal 8px is a measurement rather than a taste: at 375px a
        // half-width card is 167px wide, so this is the 151px the supporting
        // line has to fit a sentence into. From sm it is a card with room to
        // breathe, which is what the band's flat height can afford.
        //
        // From lg the padding goes back down, because the card has changed
        // sides: it is now one of four standing in the map's own column, and
        // that column is exactly as tall as the map beside it. `lg:py-2` is what
        // lets the stack close inside the 420px floor the row guarantees, and
        // `lg:justify-center` is what makes the tiles read as four equal panels
        // instead of four captions pinned to the top of their boxes — the grid
        // gives each one an equal share of the column (see the cards grid), and
        // the tile centres its own two rows in that share.
        //
        // `className` is the caller's, and it exists for one job: the overview
        // grid hands a card the whole row on a phone when the band has an odd
        // number of them (see the cards grid below), so the grid never ends in a
        // half-width hole.
        // `bg-white`, not the `bg-white/95` this used to carry: the map card
        // beside it is solid, and two halves of one row reading as two slightly
        // different surfaces is exactly the kind of difference a reader notices
        // without being able to name it.
        className={`surface-panel group relative flex min-w-0 cursor-pointer flex-col overflow-hidden px-3 py-3 text-left transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-slate-50/50 dark:hover:bg-white/[0.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 sm:px-4 lg:justify-center ${className} ${selected
            ? 'border-[var(--focus-ring)] ring-1 ring-[var(--focus-ring)]/40 shadow-xs'
            : ''
            }`}
    >
        {/* The selected fill is its own layer instead of a second `bg-*` utility
            on the button. Two reasons: the base stylesheet forces every
            button's border-color transparent, so a border can never carry this
            state, and two competing background utilities on one element resolve
            by stylesheet order rather than by class order. A ring is a
            box-shadow and survives; this tint sits behind the text. */}
        <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 rounded-xl bg-brand-50/80 transition-opacity duration-150 dark:bg-white/[0.06] ${selected ? 'opacity-100' : 'opacity-0'}`}
        />
        {/* Below lg: the dot and label on one line, with the value row under it.
            The band has one shape at every width — label row, then the number
            with its context — and only the value row changes shape with the card
            it is in (stacked on a phone, side by side from sm).

            The label is a step down to 10px here, and it is the width the
            two-up card pays for that: at 11px "Active incidents" ran past a
            half-width card's line and was clipped mid-word, and a KPI that
            names itself wrongly is worse than one set in a smaller label. */}
        <span className="relative flex w-full items-center gap-1.5 lg:hidden">
            {statusDot && <span className={`h-2 w-2 shrink-0 rounded-full ${statusDot}`} aria-hidden="true" />}
            <span className="min-w-0 flex-1 text-left text-xs font-semibold leading-snug text-[var(--text-secondary)]">
                {label}
            </span>
            <MetricStripAffordance selected={selected} />
        </span>
        {/* From lg: the same row, with the name allowed to wrap instead of being
            clipped. The summary column is ~300px wide, and "Active incidents" is
            the longest name in it — a clipped name is worse than a taller card,
            so the desktop label is never truncated. */}
        <span className="relative hidden w-full items-center gap-2 lg:flex">
            {statusDot && <span className={`h-2 w-2 shrink-0 rounded-full ${statusDot}`} aria-hidden="true" />}
            <span className={`min-w-0 flex-1 text-xs font-semibold leading-snug ${selected ? 'text-[var(--accent-text)]' : 'text-[var(--text-secondary)]'}`}>
                {label}
            </span>
            <MetricStripAffordance selected={selected} />
        </span>
        {/* The value row. This is the card's headline, and it is one row on every
            width where the card has room for one: the number leads and its
            supporting line sits beside it, baseline-aligned, instead of the two
            of them stacking into a column of three lines with the right half of
            the card empty. On a phone the same two pieces stack (there is no
            room beside a 20px number in a 167px card), so this is a column below
            sm and a row from sm up.

            Values stay aligned from the top on a phone, even when a helper
            needs a second line. The full tile is centred in its desktop row. */}
        <span className="relative flex w-full min-w-0 flex-col items-start gap-1 pt-2 sm:flex-row sm:items-baseline sm:gap-2.5">
            <span className="relative shrink-0 font-display text-[28px] font-semibold leading-none tracking-tight text-[var(--text-primary)] tabular-nums sm:text-[32px]">
                {value}
            </span>
        {helper && (
            // Operational context remains readable at every width; long summaries wrap.
            <span
                title={helper}
                className="relative min-w-0 whitespace-normal text-[11px] font-normal leading-relaxed text-[var(--text-secondary)] sm:flex-1"
            >
                {helper}
            </span>
        )}
        </span>
    </button>
);

/**
 * The two counts the KPI band exists for: what is waiting to be reviewed and
 * what is currently being worked. They lead the band — the first row when there
 * are four cards to fill two rows — and they are also the card that takes the
 * whole row when a role has an odd number of them (a guest sees three), so the
 * grid never ends in a hole.
 *
 * It is the band's arrangement, not the card's: at sm and wider the grid is a
 * single column again and every card is the same width, which is the shape the
 * workspace's right-hand column needs.
 */
const PRIMARY_METRIC_IDS = new Set(['pending', 'active']);

const DashboardMapWorkspace = ({
    user,
    isAuthenticated = Boolean(user),
    isAdmin,
    isResponder,
    loading,
    error,
    reports = [],
    resolvedTodayReports = [],
    highRiskZones = [],
    highRiskZonesLoading = false,
    highRiskZonesError = '',
    onRetryHighRiskZones,
    reporterOverviewReports = [],
    reporterOverviewReportsLoading = false,
    onLoadReporterOverviewReports,
    focusLocation,
    focusedReport,
    focusedRiskZone,
    focusedReportMissing = false,
    responderMapFilter,
    setResponderMapFilter,
    // Map scope (municipal_admin only): WHERE the map draws. The page owns the
    // data behind both scopes and the scope itself, exactly as it owns the rail
    // tab, so this workspace stays a view over one array.
    mapScope = MAP_SCOPE_MUNICIPALITY,
    onMapScopeChange,
    mapScopeLoading = false,
    mapScopeError = '',
    onRetryMapScope,
    canCurrentResponderResolve,
    handleMapRespond,
    handleMapApproveTransfer,
    handleMapDisapproveTransfer,
    handleMapCancelTransfer,
    handleMapResolve,
    handleMapVerify,
    handleMapReject,
    setSearchParams,
    // Clears the focused record from the page's URL. Owned by the page, because
    // the URL is where a focus lives (`?report=` / `?riskZone=`) — see
    // `clearFocusedEntity` there and `utils/dashboardFocus`.
    onClearFocusedEntity,
    mapSummaryPanel,
    setMapSummaryPanel,
    activePanel,
    pulseReportIds = [],
    viewSwitch = null,
}) => {
    const isGuestLayout = !isAuthenticated;
    const [mapEmptyStateTarget, setMapEmptyStateTarget] = useState(null);
    const focusRequestSequenceRef = useRef(0);
    const mapSectionRef = useRef(null);
    const mapScrollCleanupRef = useRef(null);
    const mobileFilterTriggerRef = useRef(null);
    // The summary box's panel slot, which is where the records a card opens are
    // rendered — at every width, since the pane covers the box the cards keep
    // rather than the map. A layout effect rather than a plain ref read so the
    // node is known in the commit that first paints the box: the panel is
    // portalled into it, and reading it one frame late would show the panel in
    // the map's corner first.
    const summaryDockRef = useRef(null);
    // The box itself, which is what the pane is measured against and which
    // scrolls its cards while nothing is open.
    const summaryBoxRef = useRef(null);
    const [summaryDockNode, setSummaryDockNode] = useState(null);
    useLayoutEffect(() => {
        setSummaryDockNode(summaryDockRef.current);
    }, []);
    const [isMobileFilterOpen, setIsMobileFilterOpen] = useState(false);
    // Whether the MAP's own details pane is open, in the same box this
    // workspace's summary pane uses. Held as a boolean rather than as the selected
    // record because the map is the one that owns that record; all this box needs
    // to know is whose it is.
    const [isMapInspectorOpen, setIsMapInspectorOpen] = useState(false);
    // Which operational queue the Active incidents panel is narrowed to. Only
    // the roles that dispatch read it (see `activeQueueSegments`); for everyone
    // else it stays 'all' and the panel shows the card's whole set.
    const [activeQueueSegment, setActiveQueueSegment] = useState('all');
    const [selectedActiveIncidentId, setSelectedActiveIncidentId] = useState('');
    const [selectedActiveRiskZoneId, setSelectedActiveRiskZoneId] = useState('');
    const [mapLocateRequest, setMapLocateRequest] = useState(null);
    const [panelActionLoading, setPanelActionLoading] = useState(false);
    const [isMapExpanded, setIsMapExpanded] = useState(false);

    // The expand entry is desktop-only on the dashboard map: on phone
    // viewports onToggleExpand is omitted below, so MapView renders no expand
    // button at all — nothing to tab to, nothing exposed to assistive tech.
    // The Risk Zones map passes its own onToggleExpand and is unaffected.
    const [isPhoneViewport, setIsPhoneViewport] = useState(() => isSummaryPaneSheetViewport());

    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const handleViewportChange = () => {
            setIsPhoneViewport(isSummaryPaneSheetViewport());
        };
        handleViewportChange();
        let mediaQueryList = null;
        if (typeof window.matchMedia === 'function') {
            mediaQueryList = window.matchMedia(PANEL_SHEET_MEDIA_QUERY);
            if (typeof mediaQueryList.addEventListener === 'function') {
                mediaQueryList.addEventListener('change', handleViewportChange);
            }
        }
        window.addEventListener('resize', handleViewportChange);
        return () => {
            if (mediaQueryList && typeof mediaQueryList.removeEventListener === 'function') {
                mediaQueryList.removeEventListener('change', handleViewportChange);
            }
            window.removeEventListener('resize', handleViewportChange);
        };
    }, []);
    const enterExpandedMap = useCallback(() => {
        setIsMapExpanded(true);
        const target = mapSectionRef.current;
        if (target && typeof target.requestFullscreen === 'function') {
            target.requestFullscreen().catch(() => {});
        }
    }, []);

    const exitExpandedMap = useCallback(() => {
        setIsMapExpanded(false);
        if (typeof document !== 'undefined' && document.fullscreenElement) {
            if (typeof document.exitFullscreen === 'function') {
                document.exitFullscreen().catch(() => {});
            }
        }
    }, []);

    const toggleExpandedMap = useCallback(() => {
        if (isMapExpanded) {
            exitExpandedMap();
        } else {
            enterExpandedMap();
        }
    }, [isMapExpanded, enterExpandedMap, exitExpandedMap]);

    useEffect(() => {
        if (!isMapExpanded) return undefined;

        const handleKeyDown = (event) => {
            if (event.key === 'Escape') {
                exitExpandedMap();
            }
        };

        const handleFullscreenChange = () => {
            const isCurrentlyFullscreen = Boolean(
                document.fullscreenElement ||
                document.webkitFullscreenElement ||
                document.mozFullScreenElement ||
                document.msFullscreenElement
            );
            if (!isCurrentlyFullscreen && isMapExpanded) {
                setIsMapExpanded(false);
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        document.addEventListener('fullscreenchange', handleFullscreenChange);
        document.addEventListener('webkitfullscreenchange', handleFullscreenChange);

        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            document.removeEventListener('fullscreenchange', handleFullscreenChange);
            document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
        };
    }, [isMapExpanded, exitExpandedMap]);

    // Leaving the expand entry behind when the viewport shrinks to a phone:
    // the entry button is gone there, so an expanded map from a wider
    // viewport exits instead of stranding the shell without its entry point.
    useEffect(() => {
        if (isPhoneViewport && isMapExpanded) {
            exitExpandedMap();
        }
    }, [isPhoneViewport, isMapExpanded, exitExpandedMap]);

    const effectiveDockTarget = isMapExpanded ? null : summaryDockNode;
    const createFocusRequestId = () => {
        focusRequestSequenceRef.current += 1;
        return `${Date.now()}-${focusRequestSequenceRef.current}`;
    };
    const focusedReportId = focusedReport?._id ?? focusedReport?.id;
    const focusedRiskZoneId = focusedRiskZone?._id ?? focusedRiskZone?.id;
    const externalFocusId = focusedReportId
        ? `incident:${focusedReportId}`
        : focusedRiskZoneId
            ? `risk-zone:${focusedRiskZoneId}`
            : focusLocation?.requestId || '';

    const deepLinkedLocateRequest = useMemo(() => {
        if (focusedReportId && focusedReport) {
            return {
                type: 'incident',
                id: String(focusedReportId),
                entity: focusedReport,
                requestId: `incident:${focusedReportId}`,
            };
        }
        if (focusedRiskZoneId && focusedRiskZone) {
            return {
                type: 'risk-zone',
                id: String(focusedRiskZoneId),
                entity: focusedRiskZone,
                requestId: `risk-zone:${focusedRiskZoneId}`,
            };
        }
        return null;
    }, [focusedReport, focusedReportId, focusedRiskZone, focusedRiskZoneId]);

    useEffect(() => {
        if (!externalFocusId) return undefined;
        mapScrollCleanupRef.current?.();
        mapScrollCleanupRef.current = scheduleElementScroll(mapSectionRef.current, { delay: 180 });
        return () => mapScrollCleanupRef.current?.();
    }, [externalFocusId]);

    useEffect(() => {
        if (focusedReportId || focusedRiskZoneId) setMapLocateRequest(null);
    }, [focusedReportId, focusedRiskZoneId]);

    const mapExperience = getMapExperience({
        role: user?.role,
        agency: user?.agency,
        municipality: user?.assignedMunicipality,
    });

    // The scope control is the municipal administrator's, and only theirs: a
    // responder's work is assigned by their municipality and a reporter's by
    // their own reports, so neither has an island-wide view to ask for.
    const canSwitchMapScope = canUseMapScope(user?.role);
    const activeMapScope = canSwitchMapScope ? normalizeMapScope(mapScope) : MAP_SCOPE_MUNICIPALITY;
    const isIslandScope = isIslandMapScope(activeMapScope) && canSwitchMapScope;
    const mapScopePhrase = getMapScopePhrase(activeMapScope, user?.assignedMunicipality);
    // Naming the scope in the message, not just drawing it: "no incidents" on an
    // island-wide map and "no incidents" in one municipality are different
    // answers, and the empty state is the one place a viewer cannot tell which
    // map they are looking at from the markers alone.
    const mapScopeEmptyPhrase = canSwitchMapScope ? mapScopePhrase : '';

    // A visit to the map starts at the map's own default, not at the last
    // visit's leftovers.
    //
    // This component is mounted exactly while the map view is open, so mounting
    // IS arriving — from another page, from the analytics half of this same
    // route, or from a reload — and every arrival should look like the first
    // one. Two pieces of the view live in the page above (the selected rail tab
    // and the summary panel) and they used to survive a return, so a viewer who
    // left the map on "Risk zones" came back to "Risk zones", while a viewer who
    // had just signed in opened on "All open".
    //
    // The default is the role's own home tab (mapExperience.defaultFilter), so
    // this is a reset to what this account opens on rather than a hard-coded
    // tab that could widen or narrow what a role sees.
    //
    // The URL still outranks it: ?panel=zones is a request to arrive on the
    // hazard list, and this is the arrival that honours it. A layout effect
    // because the reset belongs to the same commit as the arrival — as a passive
    // effect it landed after the first paint and showed the previous visit's tab
    // for one frame.
    //
    // Captured once, in this first render, which is why the effect's dependencies
    // are only the two setters: afterwards a tab is the viewer's choice and a
    // ?panel change is read where the URL is (see the page's panel effect), so
    // letting it re-run would fight both.
    const arrivalRef = useRef(null);
    if (arrivalRef.current === null) {
        const requestedPanel = activePanel === 'incidents' || activePanel === 'zones' ? activePanel : '';
        arrivalRef.current = {
            filter: mapExperience.defaultFilter,
            panel: requestedPanel,
            // Only what actually differs is asked for, so an arrival that already
            // opens on the default leaves the page's state untouched.
            resetFilter: responderMapFilter !== mapExperience.defaultFilter,
            resetPanel: mapSummaryPanel !== requestedPanel,
        };
    }
    useLayoutEffect(() => {
        const arrival = arrivalRef.current;
        // Deliberately NOT `selectMapFilter`: an arrival's own reset must keep the
        // focus, because on a deep link the focus IS the arrival — `?riskZone=`
        // is what this reset exists to be able to show. Only a scope change the
        // viewer makes afterwards drops it.
        if (arrival.resetFilter) setResponderMapFilter(arrival.filter);
        if (arrival.resetPanel) setMapSummaryPanel(arrival.panel);
    }, [setMapSummaryPanel, setResponderMapFilter]);

    const activeReports = getVisibleMapReports(reports);
    const displayedMapReports = getFilteredMapReports(reports, {
        includePending: mapExperience.showPendingReports,
        statusFilter: mapExperience.filters.length > 0 ? responderMapFilter : null,
    });
    const allMappedReports = getVisibleMapReports(reports, { includePending: true });
    // One pending set for every role that receives pending rows. The card, the
    // tab and the panel all read this array, so their three numbers cannot
    // drift — and a guest, who is never sent pending rows, gets no card, no tab
    // and no panel entry rather than a zero.
    const isReporter = user?.role === 'reporter';
    // The NOAH hazard reference layers are deliberately NOT loaded here. They are
    // an administrative aid for placing high-risk zones, and they live on the
    // admin Risk Zones workspace alone — so this map neither fetches the ~1.7 MB
    // of polygons nor draws them, whatever the viewer's tab happens to be.
    const pendingMappedReports = allMappedReports.filter((report) => report?.status === 'pending');
    const dispatchableReports = activeReports.filter((report) => ['verified', 'transferred'].includes(report.status));
    const activeResponseReports = activeReports.filter((report) => report.status === 'responding');
    // A transfer is a property of the active set, not a sixth card: the count is
    // read from the same array the Active incidents number is read from, so the
    // supporting line can never quote more transfers than that number holds.
    const transferredActiveReports = dispatchableReports.filter((report) => report.status === 'transferred');
    // Active incidents is the umbrella set. A transferred report is still an
    // open incident — it has simply been handed to another area — so it is
    // counted here rather than surfaced as a category of its own. Verified and
    // responding sit inside this set too; the responder/response cards are
    // deliberately narrower views of the same population.
    const publicActiveReports = activeReports.filter((report) => ['verified', 'transferred', 'responding'].includes(report.status));

    const currentUserId = user?._id ?? user?.id ?? null;

    // Home viewport: where the map rests when the incidents cannot frame it.
    //
    // This applies to EVERY role with an assignment, not just reporters. A
    // municipal admin's page is literally titled "<Municipality> incident map"
    // and promises activity "in <Municipality>", so a map that showed nothing of
    // theirs hid the very incidents they came to triage. Guests have no
    // assignment, so getMunicipalityMapFocus returns null for them and they keep
    // the island-wide view unchanged.
    //
    // Handed to the map separately from `focusLocation`: this one is a resting
    // camera the map decides when to use, while `focusLocation` is a place a link
    // asked the map to fly to. Conflating them is what let the municipality centre
    // outrank the incidents on a warm cache and lose to them on a cold one.
    const municipalityHomeFocus = useMemo(() => {
        if (focusedReport || focusedRiskZone) return null;
        // Island scope is one level up from the assignment, so its home camera is
        // the whole island rather than any one municipal centre. It is only the
        // fallback: report framing still wins when the island has incidents to
        // frame, which is why the scope's own focus is a wide overview and not a
        // hard-coded camera the incidents would have to compete with.
        if (isIslandScope) {
            return { ...getIslandMapFocus(), requestId: `island-home:${user?.assignedMunicipality || 'all'}` };
        }
        const home = getMunicipalityMapFocus(user?.assignedMunicipality);
        if (!home) return null;
        return { ...home, requestId: `municipality-home:${user.assignedMunicipality}` };
    }, [focusedReport, focusedRiskZone, isIslandScope, user?.assignedMunicipality]);

    // A scope change is an explicit request to re-aim the camera, which is
    // otherwise a one-time decision (see MapView's opening framing). The request
    // is the scope itself, so switching back and forth re-aims each way without
    // ever firing on an unrelated re-render.
    const homeFocusRequestId = canSwitchMapScope
        ? `${activeMapScope}:${user?.assignedMunicipality || 'unassigned'}`
        : null;

    // Reporter ownership: prefer the loaded My Reports overview (source of
    // truth for "yours"), fall back to ownership flags on map rows.
    const reporterOwnedPendingCount = useMemo(() => {
        if (!isReporter) return 0;
        const overviewPending = Array.isArray(reporterOverviewReports)
            ? reporterOverviewReports.filter((report) => report?.status === 'pending')
            : [];
        if (overviewPending.length > 0 || reporterOverviewReportsLoading) {
            return countOwnedReports(overviewPending.length > 0 ? overviewPending : pendingMappedReports, currentUserId);
        }
        return countOwnedReports(pendingMappedReports, currentUserId);
    }, [isReporter, reporterOverviewReports, reporterOverviewReportsLoading, pendingMappedReports, currentUserId]);
    const reporterPendingSummary = useMemo(() => buildReporterPendingSummary({
        total: pendingMappedReports.length,
        owned: reporterOwnedPendingCount,
    }), [pendingMappedReports.length, reporterOwnedPendingCount]);
    // The count folds verified + transferred + responding together, so the
    // supporting line is derived from the actual mix. A fixed phrase ("Being
    // handled now") was wrong as soon as one incident still had no responder —
    // which is the normal state early in an incident's life.
    // Shared by the reporter and guest overviews — resolved rows are public.
    // Declared here, above both metric arrays, because a `const` referenced
    // before its declaration throws rather than reading as undefined.
    const resolvedMapReports = allMappedReports.filter((report) => report?.status === 'resolved');
    // The Resolved card and the map's Resolved tab are the same set — every
    // resolved pin this viewer is allowed to see — so the card may point the map
    // at it. Today's closures ride along as supporting text instead of as the
    // card's value: as a value, a time-scoped 0 sat beside a Resolved tab
    // reading 2, two numbers for one word on one screen.
    //
    // The count is clipped to that same array, so if a resolved report has no
    // coordinates (and therefore cannot be a pin) it cannot inflate the
    // supporting line past the number printed next to it either.
    const resolvedTodayMappedIds = new Set(
        toSafeArray(resolvedTodayReports).map((report) => getEntityKey(report)),
    );
    const resolvedTodayMappedCount = resolvedMapReports.filter((report) => {
        const id = getEntityKey(report);
        return Boolean(id) && resolvedTodayMappedIds.has(id);
    }).length;
    const resolvedArchivePanelDescription = `${resolvedMapReports.length} ${resolvedMapReports.length === 1 ? 'incident' : 'incidents'} in the resolved archive`;
    const activeIncidentsSummary = buildActiveIncidentsSummary({
        total: publicActiveReports.length,
        responding: activeResponseReports.length,
        transferred: transferredActiveReports.length,
    });


    const closeMapSummaryPanel = useCallback((options = {}) => {
        setSelectedActiveIncidentId('');
        setSelectedActiveRiskZoneId('');
        setMapSummaryPanel('');
        const isOverviewPanel = mapSummaryPanel.startsWith(OVERVIEW_PANEL_PREFIX);
        if (!options.preserveNavigation && !isOverviewPanel && ['incidents', 'zones'].includes(activePanel)) {
            setSearchParams({ view: 'map' });
        }
    }, [activePanel, mapSummaryPanel, setMapSummaryPanel, setSearchParams]);

    const openMapSummaryPanel = useCallback((panel) => {
        setSelectedActiveIncidentId('');
        setSelectedActiveRiskZoneId('');
        // A queue segment belongs to the visit that chose it: reopening the panel
        // must not silently show a narrowed list under the card's full count.
        setActiveQueueSegment('all');
        setMapSummaryPanel(panel);
    }, [setMapSummaryPanel]);

    /**
     * Forget the record the map was pointed at.
     *
     * Two pieces of state say "look at this one": the page's URL focus
     * (`?riskZone=` / `?report=`, read by the page and handed to the map as
     * `focusedRiskZone` / `focusedReport`) and this workspace's own one-shot
     * locate request (a "Locate" click on a row). Both outlive the click that
     * made them — the URL keeps advertising the record, and the request stays in
     * state after the camera has already arrived.
     *
     * That lingering request is not just bookkeeping. The map draws the hazard
     * layer when its tab asks for it OR when a risk zone is targeted (see
     * `isRiskZoneFilterActive` in MapView), so a target nobody is looking at any
     * more kept every zone on the canvas under a tab that does not draw them.
     * Dropping both here is what makes "render only what the active tab shows"
     * true for a record that arrived from outside the tab's own set.
     */
    const clearFocusedEntity = useCallback(() => {
        setMapLocateRequest(null);
        onClearFocusedEntity?.();
    }, [onClearFocusedEntity]);

    // The summary box has two readers: this workspace's own pane, and the details
    // pane the map opens when a pin is clicked. Whichever opens second takes the
    // box, so opening the map's gives this one up — the two can never be rendered
    // into one box, and a pin's details can never end up over the canvas it was
    // clicked on.
    const handleMapInspectorChange = useCallback((isOpen) => {
        setIsMapInspectorOpen(isOpen);
        if (isOpen) closeMapSummaryPanel();
    }, [closeMapSummaryPanel]);

    const publicMetrics = [
                {
                    id: 'active', label: 'Active incidents', value: publicActiveReports.length,
                    // Derived from the actual verified / transferred /
                    // responding mix, so the supporting line can never
                    // contradict the number above it. The status list that used
                    // to live in the helper moved here: the card line only has
                    // room for one of the two facts, and the mix is the
                    // actionable one.
                    helper: activeIncidentsSummary.helper,
                    icon: HiOutlineCheckCircle, panelType: 'incidents', panelTitle: 'Active incidents',
                    panelDescription: activeIncidentsSummary.description,
                    records: publicActiveReports,
                    // 'all' is the guest's active set — see GUEST_FILTERS. The
                    // hazard layer stays hidden for it, exactly as 'incidents'
                    // did, because only 'risk-zones' reveals the hazard layer.
                    mapFilter: 'all',
                    emptyTitle: 'No active incidents', emptyDescription: 'No verified, transferred, or responding incidents are currently active.',
                    statusDot: 'bg-blue-500',
                },
                {
                    // Same card the signed-in row shows, minus the pending one.
                    // Resolved rows were always public — guests already had a
                    // Resolved filter tab — so this exposes no new data, it only
                    // stops hiding a lifecycle stage from the overview. The
                    // supporting line names today's share of the same archive
                    // the card opens, exactly as the signed-in card does.
                    id: 'resolved', label: 'Resolved', value: resolvedMapReports.length,
                    helper: `Closed incidents · ${resolvedTodayMappedCount} today`, icon: HiOutlineBadgeCheck, panelType: 'incidents',
                    panelTitle: 'Resolved incidents', panelDescription: `${resolvedArchivePanelDescription} · ${resolvedTodayMappedCount} today`,
                    records: resolvedMapReports,
                    mapFilter: 'resolved',
                    emptyTitle: 'No resolved incidents',
                    emptyDescription: 'No resolved incidents yet.',
                    statusDot: 'bg-emerald-500',
                },
                {
                    id: 'risk-zones', label: 'Risk zones', value: highRiskZones.length,
                    helper: 'Mapped hazards — stay cautious', icon: HiOutlineLightningBolt, panelType: 'risk-zones',
                    panelTitle: 'Active risk zones', records: highRiskZones, mapFilter: 'risk-zones',
                    loading: highRiskZonesLoading, error: highRiskZonesError,
                    statusDot: 'bg-red-500',
                },
            ];

    // A supporting line is the one place a role is still allowed to differ. The
    // value slot answers "how big is the set this card opens" and prints the same
    // number a tab prints; the line under it carries the fact that particular
    // role needs, because it is copy about that set rather than a second count of
    // it. Two roles reading different numbers beside the same label is the bug
    // this row was rebuilt to kill.
    const pendingReviewCopy = isReporter
        ? reporterPendingSummary
        : {
            helper: isResponder ? 'Awaiting response' : 'Awaiting review',
            description: isResponder
                ? `${pendingMappedReports.length} unverified ${pendingMappedReports.length === 1 ? 'incident' : 'incidents'} waiting for a responder.`
                : `${pendingMappedReports.length} ${pendingMappedReports.length === 1 ? 'report' : 'reports'} awaiting municipal review.`,
        };

    // Every role reads the same archive line now: the admin's municipality
    // (or island scope), the reporter's and guest's public feed. Only the
    // responder's line stays personal — "by you" — because its count is still
    // clipped to incidents they participated in.
    const resolvedArchiveCopy = isResponder
        ? {
            helper: `Closed incidents · ${resolvedTodayMappedCount} today by you`,
            description: `${resolvedArchivePanelDescription} · ${resolvedTodayMappedCount} resolved by you today`,
        }
        : {
            helper: `Closed incidents · ${resolvedTodayMappedCount} today`,
            description: `${resolvedArchivePanelDescription} · ${resolvedTodayMappedCount} today`,
        };

    // The signed-in row: four cards, one order, one set of names, for reporter,
    // responder and municipal admin alike. The rail is the same for those roles
    // too (see mapExperience), so each card is simply one of the rail's sets in
    // the viewer's own words — and it opens exactly what it counts.
    //
    // What a role can DO with a record is not visible here on purpose: the
    // verbs live on the panel's buttons, driven by `mapExperience.canRespond` /
    // `canResolve` / `canVerify`, which is why a uniform row cannot widen anyone's
    // permissions.
    const signedInMetrics = [
        {
            id: 'pending', label: 'Pending review', value: pendingMappedReports.length,
            helper: pendingReviewCopy.helper, icon: HiOutlineClock, panelType: 'incidents',
            panelTitle: 'Pending review', panelDescription: pendingReviewCopy.description,
            records: pendingMappedReports,
            mapFilter: 'pending',
            emptyTitle: 'No pending reports',
            emptyDescription: 'No community reports are currently awaiting verification.',
            statusDot: 'bg-amber-500',
        },
        {
            id: 'active', label: 'Active incidents', value: publicActiveReports.length,
            helper: activeIncidentsSummary.helper, icon: HiOutlineCheckCircle, panelType: 'incidents',
            panelTitle: 'Active incidents',
            // The same single line as the guest's: the panel header has room for
            // the count and its mix, and the records below it are the detail.
            panelDescription: activeIncidentsSummary.description,
            records: publicActiveReports,
            mapFilter: 'active',
            emptyTitle: 'No active incidents', emptyDescription: 'No verified or handled incidents are currently active.',
            statusDot: 'bg-blue-500',
        },
        {
            id: 'resolved', label: 'Resolved', value: resolvedMapReports.length,
            helper: resolvedArchiveCopy.helper, icon: HiOutlineBadgeCheck, panelType: 'incidents',
            panelTitle: 'Resolved incidents', panelDescription: resolvedArchiveCopy.description,
            records: resolvedMapReports,
            mapFilter: 'resolved',
            emptyTitle: 'No resolved incidents',
            emptyDescription: 'No resolved incidents yet.',
            statusDot: 'bg-emerald-500',
        },
        {
            id: 'risk-zones', label: 'Risk zones', value: highRiskZones.length,
            helper: 'Mapped hazards — stay cautious', icon: HiOutlineLightningBolt, panelType: 'risk-zones',
            panelTitle: 'Active risk zones', records: highRiskZones, mapFilter: 'risk-zones',
            loading: highRiskZonesLoading, error: highRiskZonesError,
            statusDot: 'bg-red-500',
        },
    ];

    // Everyone signed in reads the same row. The only shorter row is a guest's,
    // and it is shorter because the API does not send an anonymous viewer
    // pending rows — not because a guest should be shown less of the same thing.
    const metrics = (isReporter || isResponder || isAdmin) ? signedInMetrics : publicMetrics;

    // One rule decides what a card is: the number, the list it opens, and the
    // pins the map shows all come from one array, so every card can point the
    // map at the tab it counts. The two cards that could not used to explain
    // themselves in their accessible name instead of in their number —
    // "Resolved today" was time-scoped while the Resolved tab is the archive,
    // so the same screen could read 0 resolved beside a Resolved tab reading 2.
    // A time-scoped or otherwise narrower count now belongs in the supporting
    // line and the panel description, never in the value slot: the value slot is
    // read as "the size of the set this card opens".
    const activeOverviewMetric = metrics.find(
        (metric) => `${OVERVIEW_PANEL_PREFIX}${metric.id}` === mapSummaryPanel,
    ) || null;
    const isIncidentSummaryPanel = mapSummaryPanel === 'incidents' || activeOverviewMetric?.panelType === 'incidents';
    const isRiskZoneSummaryPanel = mapSummaryPanel === 'zones' || activeOverviewMetric?.panelType === 'risk-zones';
    const isTrustPointsPanel = activeOverviewMetric?.panelType === 'trust-points';
    const hasSummaryPanel = Boolean(isIncidentSummaryPanel || isRiskZoneSummaryPanel || isTrustPointsPanel);
    // The summary panel's top rule repeats the tone of whatever it is showing:
    // the card that opened it when a card did, otherwise the rail filter that
    // owns it. It is what still states which of the four numbers the reader is
    // looking at once the cards themselves have given the column up.
    // Resolved once, so the rule on the pane's leading edge and the dot beside
    // its title are the same tone by construction and cannot disagree about
    // which set is open.
    const summaryPanelTone = RAIL_TONES[getRailTone(activeOverviewMetric?.id || responderMapFilter)];
    const summaryPanelAccent = summaryPanelTone.bar;
    // The records pane takes the summary box over at every width — whichever
    // reader opened it. The box is the map's own height and stands where the
    // cards do, so the records open in the space they were being read in — below
    // the map on a phone and from sm to lg, beside it from lg — and never in a
    // sheet at the bottom of the screen. A pin's details are one of those
    // readers: clicking a marker opens them here, not over the map, which below
    // sm means the pane stands under the canvas it describes (see the reveal
    // effect below).
    const isSummaryPaneOpen = Boolean(hasSummaryPanel || isMapInspectorOpen);

    // Opening the records returns the box to the top.
    //
    // The box scrolls its own cards, and the pane is positioned against that
    // same box: a leftover scroll offset moves the pane UP with the cards that
    // scrolled, which leaves a strip of the box showing under the pane — the one
    // place the records must not stop short, since the box is exactly as tall as
    // the map. Reset in a layout effect, so it is true again before the commit
    // that shows the pane rather than one frame after it.
    useLayoutEffect(() => {
        if (!isSummaryPaneOpen || !summaryBoxRef.current) return;
        summaryBoxRef.current.scrollTop = 0;
    }, [isSummaryPaneOpen]);

    // Bringing the reader to the pane on a phone.
    //
    // The mobile order puts the box BELOW the map, and the pane renders into the
    // box — so the one reader who opens a pane from the map itself (a tapped pin)
    // would get details painted off-screen, under a canvas they did not scroll
    // past. They are already looking at the box; this is for them. It is a no-op
    // from sm up, where the box is the column beside the map, and a no-op for a
    // pane a card opened, because then the box is already the thing under the
    // reader's finger — the scroll helper skips an element that is already
    // sitting where it should.
    useEffect(() => {
        if (!isSummaryPaneOpen || !isSummaryPaneSheetViewport()) return undefined;
        return scheduleElementScroll(summaryBoxRef.current, { delay: 180, behavior: 'reveal' });
    }, [isSummaryPaneOpen]);

    // The operational queues, as segments of the panel that already holds those
    // records. The rail used to spend two tabs on them (Ready to dispatch, Active
    // response), which is what made the same incident arrive as a different
    // product per account. Each segment is one of the sets above rather than a
    // new derivation, so a segment's number cannot disagree with the card's.
    // `label` is the queue's full name — the accessible name and the tooltip —
    // and `shortLabel` is what the option prints inside the summary column. They
    // are not the same word on purpose: the column is ~290px wide, where "Ready
    // to dispatch" ellipsized to "Ready …" and told the reader nothing about what
    // they were choosing. The short names are the queue names this app already
    // uses elsewhere ("Active response"), so no new vocabulary is introduced.
    const activeQueueSegments = mapExperience.canDispatch
        ? [
            { value: 'all', label: 'All active', shortLabel: 'All', records: publicActiveReports },
            { value: 'dispatch', label: 'Ready to dispatch', shortLabel: 'Dispatch', records: dispatchableReports },
            { value: 'responding', label: 'In response', shortLabel: 'Response', records: activeResponseReports },
        ]
        : [];
    const activeQueuePanelOpen = Boolean(mapExperience.canDispatch)
        && activeOverviewMetric?.id === 'active';
    const activeQueueSegmentRecords = activeQueueSegments
        .find((segment) => segment.value === activeQueueSegment)?.records || publicActiveReports;

    const panelIncidentReports = mapSummaryPanel === 'incidents'
        ? displayedMapReports
        : activeOverviewMetric?.panelType === 'incidents'
            ? (activeQueuePanelOpen ? activeQueueSegmentRecords : activeOverviewMetric.records)
            : [];
    const selectedActiveIncident = panelIncidentReports.find(
        (report) => String(report._id || report.id) === selectedActiveIncidentId,
    ) || null;
    const selectedActiveRiskZone = isRiskZoneSummaryPanel
        ? highRiskZones.find((zone) => String(zone._id || zone.id) === selectedActiveRiskZoneId) || null
        : null;
    const displayedMapReportIds = new Set(
        displayedMapReports.map((report) => String(report._id || report.id)),
    );
    const canLocatePanelReport = () => true;

    const openOverviewMetric = (metric) => {
        // A card click is a scope change like a tab click — it opens its own set
        // and points the map at it — so the record the URL was focused on stops
        // being what this view is showing.
        clearFocusedEntity();
        if (metric.mapFilter && mapExperience.filters.length > 0) {
            setResponderMapFilter(metric.mapFilter);
        }
        openMapSummaryPanel(`${OVERVIEW_PANEL_PREFIX}${metric.id}`);
        if (metric.requiresReporterRecords && !reporterRecordsLoaded && !reporterOverviewReportsLoading) {
            onLoadReporterOverviewReports?.();
        }
    };

    const retryReporterOverviewReports = () => onLoadReporterOverviewReports?.({ force: true });

    const locateReport = (report, closeModal) => {
        const coordinates = getMapCoordinates(report);
        if (!coordinates) return;
        // A top-down camera keeps the incident pin visually aligned with its
        // stored coordinates. The previous pitched, maximum-zoom view made the
        // pin appear offset and removed useful street-level context.
        //
        // The pane yields the map only where it is a sheet over it. Inside that
        // width the sheet would hide the pin the flight is bringing into view;
        // beside the canvas the list is what the viewer clicked from, so it
        // stays and the camera moves alone.
        if (isSummaryPaneSheetViewport()) {
            closeModal?.();
            // Below sm the map is the pane's neighbour ABOVE it, so the flight
            // this starts would otherwise happen off-screen: a reader paging
            // through records would tap Locate and see nothing move. The camera
            // move is still the only thing Locate does — this is the reader being
            // brought to it, not the view being reset.
            scheduleElementScroll(mapSectionRef.current, { delay: 180, behavior: 'reveal' });
        }
        setMapLocateRequest({
            type: 'incident',
            id: String(report._id || report.id),
            entity: report,
            requestId: createFocusRequestId(),
        });
    };

    const locateZone = (zone) => {
        const coordinates = getMapCoordinates(zone);
        if (!coordinates) return;
        // Same rule as an incident Locate: collapse the pane back to the list
        // only where that pane is covering the map. Beside the canvas the list
        // (or the zone's own details) stays as the viewer left it.
        if (isSummaryPaneSheetViewport()) {
            setSelectedActiveRiskZoneId('');
            closeMapSummaryPanel({ preserveNavigation: true });
        }
        // This locate IS the new subject, so whatever the URL was focused on is
        // dropped — and the tab follows the record, because a zone is drawn only
        // on the hazards tab. The request below is set after the clear, so it is
        // the one that survives.
        clearFocusedEntity();
        if (mapExperience.filters.length > 0 && responderMapFilter !== 'risk-zones') {
            setResponderMapFilter('risk-zones');
        }
        setMapLocateRequest({
            type: 'risk-zone',
            id: String(zone._id || zone.id),
            entity: zone,
            requestId: createFocusRequestId(),
        });
    };

    const locateActiveIncident = (report) => {
        setSelectedActiveIncidentId('');
        // Same contract as a located zone: this record is what the camera is now
        // about, so the URL's focus gives way to it (the request below replaces
        // the one `clearFocusedEntity` dropped).
        clearFocusedEntity();
        if (mapExperience.filters.length > 0 && !displayedMapReportIds.has(getEntityKey(report))) {
            setResponderMapFilter('all');
        }
        locateReport(report, () => closeMapSummaryPanel({ preserveNavigation: true }));
    };

    const runPanelIncidentAction = async (action, report, successMessage) => {
        if (!action || panelActionLoading) return;
        setPanelActionLoading(true);
        try {
            const result = await action(report);
            if (result?.ok) toast.success(result.message || successMessage);
            else toast.error(result?.message || 'Unable to complete the incident action.');
        } catch {
            toast.error('Unable to complete the incident action. Please try again.');
        } finally {
            setPanelActionLoading(false);
        }
    };

    const panelTitle = selectedActiveIncident
        ? 'Incident details'
        : selectedActiveRiskZone
            ? 'High-risk zone details'
            : activeOverviewMetric?.panelTitle
            || (mapSummaryPanel === 'incidents' ? 'Active incidents' : 'High-risk zones');
    const panelDescription = (selectedActiveIncident || selectedActiveRiskZone)
        ? undefined
        : activeOverviewMetric
            ? activeOverviewMetric.loading
                ? activeOverviewMetric.panelType === 'risk-zones'
                    ? 'Loading monitored zones'
                    : 'Loading matching records'
                : activeOverviewMetric.error
                    ? 'Metric details unavailable'
                    : activeOverviewMetric.panelDescription
                    || `${safeCount(highRiskZones)} monitored ${safeCount(highRiskZones) === 1 ? 'zone' : 'zones'}`
            : mapSummaryPanel === 'incidents'
                ? `${safeCount(displayedMapReports)} currently visible`
                : highRiskZonesLoading
                    ? 'Loading monitored zones'
                    : highRiskZonesError
                        ? 'Risk zone data unavailable'
                        : `${safeCount(highRiskZones)} monitored ${safeCount(highRiskZones) === 1 ? 'zone' : 'zones'}`;
    const panelCloseLabel = selectedActiveIncident
        ? 'Close incident details'
        : selectedActiveRiskZone
            ? 'Close risk zone details'
            : mapSummaryPanel === 'incidents'
                ? 'Close incidents panel'
                : mapSummaryPanel === 'zones'
                    ? 'Close risk zones panel'
                    : `Close ${activeOverviewMetric?.panelTitle?.toLowerCase() || 'overview'} panel`;
    const isReportInResponderMunicipality = (report) => {
        if (!normalizeMunicipalityKey(user?.assignedMunicipality)) return true;
        if (!normalizeMunicipalityKey(report?.municipalityName)) return true;
        const assigned = normalizeMunicipalityKey(user.assignedMunicipality);
        const incidentMuni = normalizeMunicipalityKey(report.municipalityName);
        return incidentMuni === assigned;
    };
    // Ticks only while the selected incident is an unverified one, so a
    // pending report's Respond action enables in place when its
    // self-dispatch window opens.
    const selfDispatchNow = useNow(selectedActiveIncident?.status === 'pending');
    const selectedIncidentCanRespond = Boolean(
        selectedActiveIncident
        && mapExperience.canRespond
        && isReportInResponderMunicipality(selectedActiveIncident)
        && (['verified', 'transferred'].includes(selectedActiveIncident.status)
            || canSelfDispatch(selectedActiveIncident, selfDispatchNow)),
    );
    const selectedIncidentCanResolve = Boolean(
        selectedActiveIncident
        && mapExperience.canResolve
        && isReportInResponderMunicipality(selectedActiveIncident)
        && selectedActiveIncident.status === 'responding'
        && (!canCurrentResponderResolve || canCurrentResponderResolve(selectedActiveIncident)),
    );
    // Map review shortcuts: municipal_admin only, same-municipality pending
    // reports. The queue inspector + server re-check on confirm.
    const selectedIncidentCanVerify = Boolean(
        selectedActiveIncident
        && mapExperience.canVerify
        && isReportInResponderMunicipality(selectedActiveIncident)
        && isAdminReviewable(selectedActiveIncident),
    );
    const canApproveTransferReport = useCallback(
        (report) => getIncidentCapabilities(user, report).canApproveTransfer,
        [user],
    );
    const canDisapproveTransferReport = useCallback(
        (report) => getIncidentCapabilities(user, report).canDisapproveTransfer,
        [user],
    );
    const canCancelTransferReport = useCallback(
        (report) => getIncidentCapabilities(user, report).canCancelTransfer,
        [user],
    );
    const selectedIncidentCanApproveTransfer = Boolean(
        selectedActiveIncident
        && handleMapApproveTransfer
        && canApproveTransferReport(selectedActiveIncident),
    );
    const selectedIncidentCanDisapproveTransfer = Boolean(
        selectedActiveIncident
        && handleMapDisapproveTransfer
        && canDisapproveTransferReport(selectedActiveIncident),
    );
    const selectedIncidentCanCancelTransfer = Boolean(
        selectedActiveIncident
        && handleMapCancelTransfer
        && canCancelTransferReport(selectedActiveIncident),
    );
    const selectedIncidentCanReject = Boolean(
        selectedActiveIncident
        && mapExperience.canVerify
        && isReportInResponderMunicipality(selectedActiveIncident)
        && isAdminReviewable(selectedActiveIncident),
    );

    const getFilterCount = (filterValue) => {
        if (filterValue === 'risk-zones') {
            return safeCount(highRiskZones);
        }
        // The Resolved tab prints the same array the Resolved cards count and
        // open, instead of a second derivation of "resolved" that happens to
        // agree with the first today. One array, one number, whichever surface
        // is asking.
        if (filterValue === 'resolved') {
            return resolvedMapReports.length;
        }
        try {
            return getFilteredMapReports(toSafeArray(reports), {
                includePending: mapExperience.showPendingReports,
                statusFilter: filterValue,
            }).length;
        } catch {
            return 0;
        }
    };

    /**
     * The one way this workspace changes the map's scope.
     *
     * Every control that says "show me this set instead" goes through here — the
     * rail, its phone sheet, the sheet's clear button and the overview cards —
     * because a tab click is not only a new filter. Three things have to happen
     * with it, and when they lived at the click sites, each site remembered a
     * different subset:
     *
     *  1. The map's own filter, so the canvas draws the tab's set.
     *  2. The previous scope's focus is dropped (see `clearFocusedEntity`): the
     *     record a link or a "Locate" pointed at is not part of the set the
     *     viewer just chose, and while it survived the map kept drawing a hazard
     *     layer the new tab does not own. This is also what makes the URL stop
     *     advertising it, because the focus lives there.
     *  3. The pane's own selection is dropped, exactly as opening a card drops it,
     *     AND a pane about hazard areas is closed: it would otherwise list zones
     *     beside a map that is drawing incidents, with a zone's details inside it
     *     describing a marker that is no longer on the canvas. Any tab that
     *     draws the layer keeps the pane, because then the pane is back on
     *     subject.
     *
     * Closing that pane can rewrite the query itself (it owns the URL reset when
     * it was opened BY the URL — see `closeMapSummaryPanel`), and one click must
     * not push two history entries, so the page's focus cleanup is skipped when
     * the pane close already did it.
     */
    const selectMapFilter = useCallback((nextFilter) => {
        setResponderMapFilter(nextFilter);
        setMapLocateRequest(null);
        setSelectedActiveIncidentId('');
        setSelectedActiveRiskZoneId('');

        const closesPane = isRiskZoneSummaryPanel
            && !isRiskZoneLayerVisibleForFilter(nextFilter);
        if (closesPane) closeMapSummaryPanel();

        const paneOwnsUrl = closesPane
            && !mapSummaryPanel.startsWith(OVERVIEW_PANEL_PREFIX)
            && ['incidents', 'zones'].includes(activePanel);
        if (!paneOwnsUrl) onClearFocusedEntity?.();
    }, [
        activePanel,
        closeMapSummaryPanel,
        isRiskZoneSummaryPanel,
        mapSummaryPanel,
        onClearFocusedEntity,
        setResponderMapFilter,
    ]);

    return (
        <div className="mx-auto flex w-full max-w-none flex-col gap-1 sm:gap-2 lg:h-[calc(100dvh-4.5rem)] lg:min-h-[500px] lg:gap-1.5">
            {/* 4.5rem is the app header (4rem) plus the map workspace's own compact
                top and bottom padding (0rem + 0.5rem, see MainLayout isMapView),
                so the workspace ends where the viewport does and the page has
                nothing left to scroll. The floor is 500px: below that the canvas
                clips terrain, so a short viewport scrolls the page rather than
                crushing the map. */}
            <header className="flex min-w-0 shrink-0 items-center justify-between gap-3 px-1 py-2">
                <h1 className="page-title page-title--compact min-w-0 flex-1">{mapExperience.title}</h1>
                {viewSwitch && <div className="shrink-0">{viewSwitch}</div>}
            </header>

            {/* Status filter toolbar and view switch directly below the top navigation,
                reclaiming vertical space so the operational map dominates the view. */}
            {mapExperience.filters.length > 0 && (
                <div
                    className="hidden w-full min-w-0 items-end justify-between gap-x-3 border-b border-[var(--border)] lg:flex"
                    aria-label="Map status filter"
                    role="group"
                >
                    {mapExperience.filters.length > 0 && (
                        <ScrollFadeRow className="hidden min-w-0 flex-1 items-end gap-x-1 overflow-x-auto no-scrollbar lg:flex" tabIndex={0}>
                            <MapFilterRail
                                filters={mapExperience.filters}
                                showPendingReports={mapExperience.showPendingReports}
                                selectedFilter={responderMapFilter}
                                onSelectFilter={selectMapFilter}
                                getCount={getFilterCount}
                                // The "Current overview" cards own the numbers
                                // at lg+, so the rail's tabs drop their visual
                                // counts there (see MapFilterRail).
                                hideCountsAtDesktop
                            />
                        </ScrollFadeRow>
                    )}
                </div>
            )}

            {error && (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs sm:text-sm font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                    {error}
                </div>
            )}

            {isIslandScope && mapScopeError && (
                <div role="alert" className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    <span>{mapScopeError}</span>
                    {onRetryMapScope && (
                        <button
                            type="button"
                            onClick={onRetryMapScope}
                            className="inline-flex min-h-[44px] sm:min-h-9 shrink-0 items-center justify-center rounded-lg border border-amber-300 bg-white/80 px-3 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100 dark:hover:bg-amber-900/50 cursor-pointer"
                        >
                            Retry island-wide incidents
                        </button>
                    )}
                </div>
            )}

            {highRiskZonesError && !highRiskZonesLoading && (
                <div role="alert" className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    <span>{highRiskZonesError}</span>
                    {onRetryHighRiskZones && (
                        <button
                            type="button"
                            onClick={onRetryHighRiskZones}
                            className="inline-flex min-h-[44px] sm:min-h-9 shrink-0 items-center justify-center rounded-lg border border-amber-300 bg-white/80 px-3 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100 dark:hover:bg-amber-900/50 cursor-pointer"
                        >
                            Retry risk zones
                        </button>
                    )}
                </div>
            )}

            {focusedReportMissing && !focusedReport && (
                <section className="flex flex-col gap-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-900/60 dark:bg-amber-950/30" role="alert" aria-label="Selected incident unavailable">
                    <p className="text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">Selected incident unavailable</p>
                    <p className="text-xs text-amber-700 dark:text-amber-200">It may have been removed or you may not have access. Showing the latest map instead.</p>
                </section>
            )}

            {/* Where the numbers sit, per width.
             *
             * On a laptop the cards come first and that order is the point: they
             * used to sit BELOW a 500px canvas, so the first thing below the fold
             * was the count that starts the whole triage — "Pending 3" — while
             * the operator saw only terrain. The reporter role never felt that
             * way because they have a separate summary page; the admin and
             * responder only have this screen.
             *
             * On a phone it is the opposite, and deliberately so. The page is an
             * incident map: the map leads it, filters and all, and the four
             * counts follow as the summary of what is on it. A 375x667 screen
             * cannot show a band of KPIs and a usable canvas at once, and the
             * canvas is the one an operator works from — so the map takes the
             * first screenful and the numbers sit directly under it, one short
             * scroll away and still on the same page.
             *
             * The cards are a summary OF the map at every width (tapping one
             * opens its records and, when the sets agree, points the map at
             * them), so the section keeps its "Map summary" label and the heading
             * below is unchanged. From sm to lg they are above the map, as they
             * have been; from lg the two stop sharing the page vertically and
             * share it horizontally instead — the workspace becomes the app
             * sidebar, the map, and this summary, the map takes the viewport's
             * remaining height, and the page has nothing left to scroll.
             *
             * The summary stays FIRST in the source at every width, including
             * the phone's, so the reading order for a screen reader (and the box
             * a pane opens into, and the tests that read the cards before the
             * map) is unchanged — only the phone's drawing order moves. */}
            {/* The row's own floor is the map's floor: the map never renders
                shorter than the canvas it replaces, and a viewport too short to
                honour that scrolls the page rather than clipping the terrain.
                Without it the canvas would simply be cut off, because the
                section that holds it is `overflow-hidden` at a height the row
                is allowed to shrink. */}

            {/* The summary column is `clamp`ed, not fixed. A hard 340px column
                left the map ~360px at a 1024px viewport — a phone-sized canvas
                beside a full-size column — while a hard 280px left the section's
                own heading and hint too little room to sit on one line. Between
                288px and 332px it tracks the viewport instead: the map keeps the
                width it needs at the small end, and at 1280px the column lands
                at ~307px, which is still 637px of rail for the filter row that
                has to fit in one line there. */}
            {/* One row, three arrangements — and the phone's is the map first.

                A column flex rather than the `space-y` stack it used to be, for
                one reason: `order`. On a phone this page IS the map, so the map
                leads it and the KPI band follows as the summary it is; from sm
                the two are ordered as they always were (the numbers, then the
                canvas), and from lg the grid places them explicitly and order
                stops mattering. Only the drawing order changes — the summary
                stays FIRST in the DOM, so the tab order, the pane's box and the
                tests that read the cards before the map are untouched. */}
            <div className="flex flex-col gap-2 sm:gap-2 lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_clamp(288px,24vw,332px)] lg:items-stretch lg:gap-2">
            {/* The summary box is the box a card's records open into. On a phone
                it hugs the two-by-two band instead of reserving a height: two
                rows of cards are the honest height, and the page is ~110px
                shorter for it — which, with the map at the top, is the
                difference between reaching the KPIs and scrolling past an empty
                box to do it.

                It still carries the map frame's own height from sm: a flat
                460px, and the column's share of the viewport from lg. While a
                card is open it takes the records pane's own phone height back
                (PHONE_PANE_BOX_CLASSES) — the pane renders into exactly this
                box, and a records list needs the room a KPI band does not, and
                on a phone more than the map's 4:3 frame now gives. The pane was
                always laid over this box; what changed is that the box no
                longer reserves any height while nothing is open. */}
            {/* The summary column, which is also where a card's records open.
                The pane takes the cards' own box — same column, same height,
                laid over the space they keep — so it neither overshoots the box
                the overview was standing in nor shrinks inside it, and the map
                never has to give up a pixel for it. The cards stay mounted while
                the pane is open so their counts keep their place in the DOM (and
                in the tests); the pane is simply what covers them, at every
                width. */}
            <div className="order-2 sm:order-1 lg:col-start-2 lg:row-start-1 lg:flex lg:min-h-0 lg:flex-col" data-testid="map-summary-column">
            <section ref={summaryBoxRef} className={`custom-scrollbar relative w-full sm:h-[460px] sm:max-h-none lg:h-auto lg:min-h-0 lg:flex-1 ${isSummaryPaneOpen
                ? `${PHONE_PANE_BOX_CLASSES} overflow-hidden`
                : 'h-auto overflow-y-auto'}`} aria-label="Map summary">
                {/* The cards keep their box while the pane is open: `invisible`
                    holds the space without painting it, which is what lets the
                    pane cover exactly the box the cards were standing in — the
                    same height to the pixel, whether the box carries three cards
                    or four. Unmounting them instead would let the box collapse
                    and the pane shrink to its own content, which is the one
                    thing this pane must not do. */}
                <div className={`lg:flex lg:h-full lg:min-h-0 lg:flex-col ${isSummaryPaneOpen ? 'invisible' : ''}`}>
                {/* One row, and a hint short enough to stay on it: the old line
                    was longer than the heading beside it, so at 340px it wrapped
                    and the section opened with two lines of 11px grey above the
                    numbers. The mobile wording is unchanged.

                    From lg it is a fixed first row of the column: the cards grid
                    below takes the rest and divides it between the tiles, so the
                    heading must not be the thing that stretches. */}
                <div className="flex items-baseline justify-between gap-3 px-1 lg:shrink-0">
                    <h2 className="text-xs font-semibold text-[var(--text-primary)]">Current overview</h2>
                    {/* gray-500, not gray-400: the hint is instructional text at
                        11px, and gray-400 on this background sits near 2.6:1 —
                        below the 4.5:1 a reader with low vision needs. gray-500
                        passes, and the heading stays a step above it in weight
                        and tracking rather than in a lighter grey. */}
                    <p className="min-w-0 truncate text-[11px] font-medium text-gray-500 dark:text-gray-400">
                        <span className="hidden sm:inline">Select to see records</span>
                        <span className="sm:hidden">Tap to view records</span>
                    </p>
                </div>
                {/* The KPI band: a two-by-two grid on a phone — pending review and
                    active incidents on the first row, resolved and risk zones on
                    the second — where the four cards used to take four rows and
                    ~110px more of the page than the map could spare.

                    Row order is the priority. The two counts an operator acts on
                    lead, and the two that report on the record behind them follow.
                    The cards themselves stay equal — one width, one padding, one
                    number size — because a band read at a glance cannot afford a
                    tile that looks more urgent than its neighbour: what tells the
                    reader which KPI matters is where it sits.

                    Guests use three equal full-width rows on phones. Signed-in
                    users retain this existing two-column arrangement. */}
                {/* `auto-rows-fr` from lg: however many tiles there are (four for
                    a signed-in role, three for a guest), the column's remaining
                    height is divided equally between them, which is what keeps
                    the band's rhythm even rather than leaving the last of them a
                    different size. */}
                <div className={`mt-1.5 grid ${isGuestLayout ? 'grid-cols-1 max-sm:auto-rows-fr' : 'grid-cols-2'} gap-2 sm:mt-2 sm:grid-cols-1 sm:gap-3 lg:min-h-0 lg:flex-1 lg:auto-rows-fr lg:gap-2`} data-testid="map-summary-cards">
                    {metrics.map((metric, index) => (
                        <MetricStripItem
                            key={metric.id}
                            index={index}
                            className={isGuestLayout
                                ? 'max-sm:min-h-[104px]'
                                : metrics.length % 2 === 1 && PRIMARY_METRIC_IDS.has(metric.id) ? 'col-span-2 sm:col-span-1' : ''}
                            label={metric.label}
                            value={metric.value}
                            helper={metric.helper}
                            icon={metric.icon}
                            statusDot={metric.statusDot}
                            onClick={() => openOverviewMetric(metric)}
                            selected={mapSummaryPanel === `${OVERVIEW_PANEL_PREFIX}${metric.id}`}
                            loading={metric.loading}
                        />
                    ))}
                </div>
                </div>

                {/* The pane's slot: exactly the box the cards were occupying —
                    `inset-0` inside their own relative box — and the only part
                    of it a panel is ever given, at every width. Out of the way
                    while nothing is open.

                    The slot is a direct inset with no margin and no stack of
                    siblings above it: `space-y` on the box would have given it a
                    margin, and a margin on an `inset-0` element both shifts it
                    down and shortens it — 8px of the box's own surface left
                    showing above the pane, which is exactly the strip this pane
                    exists not to leave. */}
                <div
                    ref={summaryDockRef}
                    data-testid="map-summary-dock"
                    className={isSummaryPaneOpen
                        ? 'absolute inset-0 flex min-h-0 flex-col'
                        : 'hidden'}
                />
            </section>
            </div>

            {/* Same surface language as the summary cards beside it: one ring,
                one radius, one shadow. A border here and a ring there read as
                two different component families on a screen where they are two
                halves of the same row. */}
            <section
                ref={mapSectionRef}
                className={isMapExpanded
                    ? 'fixed inset-0 z-[60] flex flex-col bg-[var(--surface)] p-2 sm:p-3 overflow-hidden overscroll-contain pb-[max(0.75rem,env(safe-area-inset-bottom))]'
                    : 'surface-panel order-1 scroll-mt-20 overflow-hidden sm:order-2 lg:col-start-1 lg:row-start-1 lg:flex lg:min-h-0 lg:flex-col lg:p-1'}
                aria-label="Live incident map"
            >
                {/* Expanded mode toolbar: Filter rail + mobile trigger + Exit expanded map button */}
                {isMapExpanded && (
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-1 pb-2 pt-0.5 sm:px-2">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                            {mapExperience.filters.length > 0 && (
                                <ScrollFadeRow className="hidden min-w-0 flex-1 items-center gap-x-1 overflow-x-auto no-scrollbar lg:flex" role="group" aria-label="Expanded map status filter" tabIndex={0}>
                                    <MapFilterRail
                                        filters={mapExperience.filters}
                                        showPendingReports={mapExperience.showPendingReports}
                                        selectedFilter={responderMapFilter}
                                        onSelectFilter={selectMapFilter}
                                        getCount={getFilterCount}
                                        hideCountsAtDesktop
                                    />
                                </ScrollFadeRow>
                            )}

                            {mapExperience.filters.length > 0 && (() => {
                                const isFiltered = responderMapFilter && responderMapFilter !== 'all';
                                const currentFilterObj = mapExperience.filters.find((f) => f.value === responderMapFilter);
                                const activeFilterLabel = currentFilterObj ? currentFilterObj.label : (responderMapFilter === 'risk-zones' ? 'Risk Zones' : 'Active Incidents');
                                const activeFilterCount = getFilterCount(responderMapFilter);
                                const activeFilterSummary = `${activeFilterLabel} · ${activeFilterCount}`;
                                const activeStatusDotClass = getRailDotClass(responderMapFilter);

                                return (
                                    <div className="flex min-w-0 flex-1 items-center gap-2 lg:hidden">
                                        <button
                                            type="button"
                                            onClick={() => setIsMobileFilterOpen(true)}
                                            aria-expanded={isMobileFilterOpen}
                                            aria-haspopup="dialog"
                                            aria-label={`Filters${isFiltered ? ', 1 filter applied' : ''}`}
                                            className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold shadow-sm ring-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 ${isFiltered
                                                ? 'bg-brand-700 text-white ring-brand-700 dark:bg-brand-600 dark:ring-brand-500'
                                                : 'bg-white/95 text-gray-800 ring-gray-200/80 hover:bg-white hover:ring-gray-300 dark:bg-white/5 dark:text-gray-200 dark:ring-white/10 dark:hover:bg-white/10'
                                                }`}
                                        >
                                            <HiOutlineFilter className={`h-3.5 w-3.5 ${isFiltered ? 'text-brand-100 dark:text-white' : 'text-brand-700 dark:text-sky-400'}`} aria-hidden="true" />
                                            <span>Filters</span>
                                            {isFiltered && (
                                                <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-bold tabular-nums text-brand-800">
                                                    1
                                                </span>
                                            )}
                                        </button>

                                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                            <p className="flex min-w-0 flex-1 items-center gap-2 truncate text-[11px] font-medium text-gray-600 sm:text-xs dark:text-gray-400">
                                                <span className={`h-2 w-2 shrink-0 rounded-full ${activeStatusDotClass}`} aria-hidden="true" />
                                                <span className="truncate">{activeFilterSummary}</span>
                                            </p>

                                            {isFiltered && (
                                                <button
                                                    type="button"
                                                    onClick={() => selectMapFilter('all')}
                                                    aria-label="Clear active filter and show all"
                                                    className="flex min-h-9 min-w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 dark:text-gray-500 dark:hover:bg-white/5 dark:hover:text-gray-200"
                                                    title="Clear filter"
                                                >
                                                    <HiOutlineX className="h-4 w-4" aria-hidden="true" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                            <button
                                type="button"
                                onClick={exitExpandedMap}
                                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] shadow-sm hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                                aria-label="Exit expanded map"
                                title="Exit expanded map (Esc)"
                            >
                                <HiOutlineX className="h-4 w-4" aria-hidden="true" />
                                <span className="hidden sm:inline">Exit expanded map</span>
                            </button>
                        </div>
                    </div>
                )}

                {/* Mobile and tablet controls only (when not in expanded mode) */}
                {!isMapExpanded && (
                    <div className="flex flex-col gap-1.5 px-1.5 pb-1.5 pt-1 sm:gap-2 sm:p-2 lg:hidden">
                        {mapExperience.filters.length > 0 && (() => {
                            const isFiltered = responderMapFilter && responderMapFilter !== 'all';
                            const currentFilterObj = mapExperience.filters.find((f) => f.value === responderMapFilter);
                            const activeFilterLabel = currentFilterObj ? currentFilterObj.label : (responderMapFilter === 'risk-zones' ? 'Risk Zones' : 'Active Incidents');
                            const activeFilterCount = getFilterCount(responderMapFilter);
                            const activeFilterSummary = `${activeFilterLabel} · ${activeFilterCount}`;
                            const activeStatusDotClass = getRailDotClass(responderMapFilter);

                            return (
                                <div className="flex w-full items-center gap-2 lg:hidden">
                                    {/* Filters Trigger Button */}
                                    <button
                                        ref={mobileFilterTriggerRef}
                                        type="button"
                                        onClick={() => setIsMobileFilterOpen(true)}
                                        aria-expanded={isMobileFilterOpen}
                                        aria-haspopup="dialog"
                                        aria-label={`Filters${isFiltered ? ', 1 filter applied' : ''}`}
                                        className={`inline-flex min-h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold shadow-sm ring-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 ${isFiltered
                                            ? 'bg-brand-700 text-white ring-brand-700 dark:bg-brand-600 dark:ring-brand-500'
                                            : 'bg-white/95 text-gray-800 ring-gray-200/80 hover:bg-white hover:ring-gray-300 dark:bg-white/5 dark:text-gray-200 dark:ring-white/10 dark:hover:bg-white/10'
                                            }`}
                                    >
                                        <HiOutlineFilter className={`h-3.5 w-3.5 ${isFiltered ? 'text-brand-100 dark:text-white' : 'text-brand-700 dark:text-sky-400'}`} aria-hidden="true" />
                                        <span>Filters</span>
                                        {isFiltered && (
                                            <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-bold tabular-nums text-brand-800">
                                                1
                                            </span>
                                        )}
                                    </button>

                                    {/* Active Filter Summary (plain text) and Clear Action */}
                                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                        <p className="flex min-w-0 flex-1 items-center gap-2 truncate text-[11px] font-medium text-gray-600 sm:text-xs dark:text-gray-400">
                                            <span className={`h-2 w-2 shrink-0 rounded-full ${activeStatusDotClass}`} aria-hidden="true" />
                                            <span className="truncate">{activeFilterSummary}</span>
                                        </p>

                                        {isFiltered && (
                                            <button
                                                type="button"
                                                onClick={() => selectMapFilter('all')}
                                                aria-label="Clear active filter and show all"
                                                className="flex min-h-9 min-w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 dark:text-gray-500 dark:hover:bg-white/5 dark:hover:text-gray-200"
                                                title="Clear filter"
                                            >
                                                <HiOutlineX className="h-4 w-4" aria-hidden="true" />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                )}

                {/* Mobile & Tablet Filter Bottom Sheet */}
                <MapMobileFilterSheet
                    isOpen={isMobileFilterOpen}
                    onClose={() => setIsMobileFilterOpen(false)}
                    filters={mapExperience.filters}
                    selectedFilter={responderMapFilter}
                    onSelectFilter={selectMapFilter}
                    getFilterCount={getFilterCount}
                    triggerRef={mobileFilterTriggerRef}
                />

                <div className={isMapExpanded
                    ? 'relative flex-1 min-h-0 w-full overflow-hidden rounded-lg'
                    : `relative ${PHONE_MAP_FRAME_CLASSES} overflow-hidden rounded-lg sm:aspect-auto sm:h-[460px] lg:h-auto lg:min-h-0 lg:flex-1`
                }>
                    {loading && safeCount(reports) === 0 && (
                        <div className="absolute inset-0 z-20 flex items-center justify-center bg-white/80 dark:bg-[#0c1813]/80 backdrop-blur-xs" aria-live="polite">
                            <div className="flex items-center gap-2 text-xs font-semibold text-gray-600 dark:text-gray-300">
                                <span className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-brand-600 dark:border-gray-700 dark:border-t-brand-400" />
                                Loading map data…
                            </div>
                        </div>
                    )}
                    <MapView
                        reports={reports}
                        highRiskZones={highRiskZones}
                        // No hazardLayers prop: the NOAH reference layers are
                        // admin-only and render on the Risk Zones workspace, not
                        // on this incident map. Omitted deliberately.
                        locateRequest={mapLocateRequest || deepLinkedLocateRequest}
                        externalContextPanelOpen={Boolean(mapSummaryPanel)}
                        onEntityInspectorChange={handleMapInspectorChange}
                        // The summary box, so a pin's details stand in the column
                        // beside the map instead of covering it. When expanded,
                        // details float contextually over the map canvas.
                        dockTarget={effectiveDockTarget}
                        isExpanded={isMapExpanded}
                        // Desktop-only entry: on phone viewports MapView gets
                        // no onToggleExpand and renders no expand button.
                        onToggleExpand={isPhoneViewport ? undefined : toggleExpandedMap}
                        className="h-full w-full"
                        focusLocation={focusLocation}
                        homeFocus={municipalityHomeFocus}
                        showPending={mapExperience.showPendingReports}
                        // Scope loading is data loading: the map's empty state must
                        // not call an island-wide set "empty" while it is still on
                        // its way, which is exactly the frame a scope switch paints.
                        dataLoading={loading || mapScopeLoading}
                        filterStatus={mapExperience.filters.length > 0 ? responderMapFilter : null}
                        // Scopes the map's own empty state to the area on screen.
                        emptyScopePhrase={mapScopeEmptyPhrase}
                        canRespond={mapExperience.canRespond}
                        onRespondToReport={mapExperience.canRespond ? handleMapRespond : null}
                        canResolve={mapExperience.canResolve}
                        canResolveReport={mapExperience.canResolve ? canCurrentResponderResolve : null}
                        onResolveReport={mapExperience.canResolve ? handleMapResolve : null}
                        canVerify={mapExperience.canVerify}
                        canVerifyReport={isReportInResponderMunicipality}
                        onVerifyToReport={mapExperience.canVerify ? handleMapVerify : null}
                        onRejectToReport={mapExperience.canVerify ? handleMapReject : null}
                        // A pin's own panel offers the same verb, because which
                        // surface opened an incident must not decide what its
                        // reader is allowed to do about it.
                        canDecideTransfer={isAdmin}
                        canApproveTransferReport={canApproveTransferReport}
                        canDisapproveTransferReport={canDisapproveTransferReport}
                        canCancelTransferReport={canCancelTransferReport}
                        onApproveTransferToReport={isAdmin ? handleMapApproveTransfer : null}
                        onDisapproveTransferToReport={isAdmin ? handleMapDisapproveTransfer : null}
                        onCancelTransferToReport={isAdmin ? handleMapCancelTransfer : null}
                        viewerRole={user?.role || 'guest'}
                        viewer={user}
                        showDataState
                        emptyStatePlacement={(isGuestLayout || isPhoneViewport) ? 'external' : undefined}
                        emptyStateTarget={(isGuestLayout || isPhoneViewport) ? mapEmptyStateTarget : null}
                        enable3D
                        // Per role: operators open on the incidents in front of
                        // them, guests open on the whole island. The report set
                        // is already role-scoped by the API, so the camera
                        // inherits that boundary rather than needing one of its
                        // own, and the island view is the fallback whenever
                        // there is nothing to frame.
                        //
                        // Island scope is the exception, and this is where it is
                        // decided: that scope is the one that answers "where is
                        // everything?", so its camera is the island overview its
                        // home focus names. Framing the island's reports instead
                        // zooms straight past the island whenever they sit in one
                        // municipality — a single incident resolves to its own
                        // surroundings — which lands the switch on the very view
                        // it just left. Municipality scope keeps framing the
                        // incidents the administrator is there to triage.
                        frameReportsOnOpen={mapExperience.framesReportsOnOpen && !isIslandScope}
                        homeFocusRequestId={homeFocusRequestId}
                        // Map scope as one control in the map's own tool rail, beside
                        // the layer and location tools rather than over the canvas.
                        // The handler's presence is what asks for the control, so a
                        // role with a single scope to draw passes none and gets none.
                        mapScope={activeMapScope}
                        onMapScopeChange={canSwitchMapScope ? onMapScopeChange : null}
                        mapScopeMunicipality={user?.assignedMunicipality}
                        pulseReportIds={pulseReportIds}
                    />
                    {/* One panel, one host at every width: portalled into the
                        slot in the summary box the cards just gave up, which is
                        the map's own height — so the records are never a sheet
                        at the bottom of the screen, below a map they describe,
                        nor a card laid across the map itself. Held back for the
                        one frame before the slot exists, which keeps an overlay
                        from flashing in the map's corner on the way in. */}
                    {hasSummaryPanel && (summaryDockNode || isMapExpanded) && (
                        <MapOverlayPanel
                            id={MAP_SUMMARY_PANEL_ID}
                            title={panelTitle}
                            description={panelDescription}
                            onClose={closeMapSummaryPanel}
                            closeLabel={panelCloseLabel}
                            presentation="contextual"
                            dockTarget={effectiveDockTarget}
                            accentClassName={summaryPanelAccent}
                            accentDotClassName={summaryPanelTone.dot}
                            contentKey={`${mapSummaryPanel}:${selectedActiveIncidentId || selectedActiveRiskZoneId || 'list'}`}
                        >
                            {isIncidentSummaryPanel && selectedActiveIncident && (
                                <>
                                    {/* A back control, not a back band: the pane's
                                        own header already separates itself from
                                        the body, so a second full-width ruled bar
                                        here only cut the pane into strips. */}
                                    <div className="px-4 pt-3 sm:px-5">
                                        <button
                                            type="button"
                                            onClick={() => setSelectedActiveIncidentId('')}
                                            className="-ml-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 dark:text-gray-300 dark:hover:bg-white/5 dark:hover:text-white cursor-pointer"
                                        >
                                            <HiOutlineArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                                            Back to {activeOverviewMetric?.label || 'active incidents'}
                                        </button>
                                    </div>
                                    <MapIncidentDetails
                                        report={selectedActiveIncident}
                                        viewerRole={user?.role || 'guest'}
                                        viewer={user}
                                        canRespond={selectedIncidentCanRespond}
                                        canResolve={selectedIncidentCanResolve}
                                        canVerify={selectedIncidentCanVerify}
                                        canReject={selectedIncidentCanReject}
                                        canApproveTransfer={selectedIncidentCanApproveTransfer}
                                        canDisapproveTransfer={selectedIncidentCanDisapproveTransfer}
                                        canCancelTransfer={selectedIncidentCanCancelTransfer}
                                        actionLoading={panelActionLoading}
                                        onRespond={selectedIncidentCanRespond
                                            ? (report) => runPanelIncidentAction(handleMapRespond, report, 'Now responding to incident')
                                            : undefined}
                                        onResolve={selectedIncidentCanResolve
                                            ? (report) => runPanelIncidentAction(handleMapResolve, report, 'Opening resolution review')
                                            : undefined}
                                        onVerify={selectedIncidentCanVerify
                                            ? (report) => runPanelIncidentAction(handleMapVerify, report, 'Opening verification review')
                                            : undefined}
                                        onReject={selectedIncidentCanReject
                                            ? (report) => runPanelIncidentAction(handleMapReject, report, 'Opening rejection review')
                                            : undefined}
                                        onApproveTransfer={selectedIncidentCanApproveTransfer
                                            ? (report) => runPanelIncidentAction(handleMapApproveTransfer, report, 'Transfer request approved')
                                            : undefined}
                                        onDisapproveTransfer={selectedIncidentCanDisapproveTransfer
                                            ? (report, reason) => runPanelIncidentAction(
                                                (target) => handleMapDisapproveTransfer(target, reason),
                                                report,
                                                'Transfer request disapproved',
                                            )
                                            : undefined}
                                        onCancelTransfer={selectedIncidentCanCancelTransfer
                                            ? (report) => runPanelIncidentAction(handleMapCancelTransfer, report, 'Transfer request cancelled')
                                            : undefined}
                                    />
                                </>
                            )}
                            {isIncidentSummaryPanel && !selectedActiveIncident && activeOverviewMetric?.loading && panelIncidentReports.length === 0 && (
                                <PanelLoadingState label="Loading matching reports…" />
                            )}
                            {isIncidentSummaryPanel && !selectedActiveIncident && activeOverviewMetric?.error && !activeOverviewMetric.loading && (
                                <PanelErrorState
                                    title={`Unable to load ${activeOverviewMetric.label.toLowerCase()}`}
                                    description={activeOverviewMetric.error}
                                    onRetry={activeOverviewMetric.requiresReporterRecords ? retryReporterOverviewReports : undefined}
                                />
                            )}
                            {/* The two operational queues, one click deep instead of
                                one tab wide: the panel narrows to a segment of the
                                set the card counts, and the map keeps showing the
                                tab's full set so the two numbers stay honest. */}
                            {/* Only while the list is what the pane is showing. A
                                single incident's details are not a queue, and
                                leaving this rail mounted under them put a control
                                for choosing a set at the very bottom of the page a
                                reader had just narrowed to one record. */}
                            {activeQueuePanelOpen && !selectedActiveIncident && activeQueueSegments.length > 0 && (
                                // Pinned to the top of the pane's own scroll region:
                                // the queue is a lens on the list below it, so
                                // switching lenses must not mean scrolling back up
                                // through the rows already being read.
                                <div className="sticky top-0 z-20 border-b border-gray-200 bg-white/95 px-4 pb-2 pt-2.5 backdrop-blur-sm dark:border-white/10 dark:bg-[#0c1813]/95 sm:px-5">
                                    <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-gray-500 dark:text-gray-400">
                                        Queue
                                    </p>
                                    {/* One recessed track with three options instead
                                        of three separate bordered pills: they are a
                                        single choice, and the pills made the strip
                                        read as three unrelated actions. The recessed
                                        track and the brand fill are the ones the Map
                                        | Analytics switch uses
                                        (DashboardViewSwitch), so the page still has
                                        one segmented-control language rather than two
                                        that happen to look similar.

                                        The options themselves are the compact size,
                                        not the header switch's: this rail is a lens
                                        over a dense list inside a pane, where every
                                        pixel of chrome pushes a record out of view.
                                        `py-1` on `text-xs` is a 24px row — the
                                        smallest target WCAG 2.2 (2.5.8) accepts —
                                        with `flex-1` making up the width, so the
                                        strip is shorter without becoming unclickable. */}
                                    <div
                                        role="group"
                                        aria-label="Active incident queue"
                                        className="flex w-full flex-wrap items-center gap-0.5 rounded-lg bg-gray-100/80 p-0.5 ring-1 ring-gray-200/80 dark:bg-white/5 dark:ring-white/10"
                                    >
                                        {activeQueueSegments.map((segment) => {
                                            const isSelected = activeQueueSegment === segment.value;
                                            return (
                                                <button
                                                    key={segment.value}
                                                    type="button"
                                                    onClick={() => setActiveQueueSegment(segment.value)}
                                                    aria-pressed={isSelected}
                                                    // The full queue name is the
                                                    // accessible name and the tooltip;
                                                    // the printed word is the short one,
                                                    // and neither is ellipsized — see
                                                    // `activeQueueSegments`.
                                                    aria-label={`${segment.label} (${segment.records.length})`}
                                                    title={segment.label}
                                                    // ring-offset so the focus ring stays visible on the
                                                    // brand-filled option, where a brand ring on a brand
                                                    // fill would vanish.
                                                    className={`inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-1 ${isSelected
                                                        ? 'bg-brand-700 text-white shadow-sm dark:bg-brand-600'
                                                        : 'text-gray-600 hover:bg-white/70 hover:text-gray-950 dark:text-gray-300 dark:hover:bg-white/10 dark:hover:text-white'
                                                        }`}
                                                >
                                                    <span>{segment.shortLabel || segment.label}</span>
                                                    <span className={`shrink-0 tabular-nums ${isSelected ? 'text-white/80' : 'text-gray-400 dark:text-gray-500'}`}>
                                                        {segment.records.length}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                            {isIncidentSummaryPanel && !selectedActiveIncident && !activeOverviewMetric?.loading && !activeOverviewMetric?.error && (
                                <IncidentList
                                    reports={panelIncidentReports}
                                    emptyTitle={activeOverviewMetric?.emptyTitle || 'No active incidents'}
                                    emptyDescription={activeOverviewMetric?.emptyDescription
                                        || (mapExperience.filters.length > 0 && responderMapFilter !== 'all'
                                            ? `No incidents match the selected filters ${mapScopePhrase}.`
                                            : `There are no verified or handled incidents ${mapScopePhrase}.`)}
                                    onInspect={(report) => setSelectedActiveIncidentId(String(report._id || report.id))}
                                    onLocate={locateActiveIncident}
                                    canLocate={canLocatePanelReport}
                                    currentUserId={currentUserId}
                                    showOwnershipBadge={isReporter}
                                />
                            )}
                            {isRiskZoneSummaryPanel && selectedActiveRiskZone && (
                                <>
                                    <div className="border-b border-gray-200 px-4 py-2 dark:border-gray-800 sm:px-5">
                                        <button
                                            type="button"
                                            onClick={() => setSelectedActiveRiskZoneId('')}
                                            className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-1 text-xs font-semibold text-gray-700 hover:text-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 dark:text-gray-200 dark:hover:text-sky-400 cursor-pointer"
                                        >
                                            <HiOutlineArrowLeft className="h-4 w-4" aria-hidden="true" />
                                            Back to {activeOverviewMetric?.label || 'active risk zones'}
                                        </button>
                                    </div>
                                    <HighRiskZoneDetails zone={selectedActiveRiskZone} />
                                </>
                            )}
                            {isRiskZoneSummaryPanel && !selectedActiveRiskZone && (
                                <RiskZoneList
                                    zones={highRiskZones}
                                    onInspect={(zone) => setSelectedActiveRiskZoneId(String(zone._id || zone.id))}
                                    onLocate={locateZone}
                                    loading={highRiskZonesLoading}
                                    error={highRiskZonesError}
                                    onRetry={onRetryHighRiskZones}
                                />
                            )}
                            {isTrustPointsPanel && <TrustPointsSummary value={reporterTrustPoints} />}
                        </MapOverlayPanel>
                    )}
                </div>
                {(isGuestLayout || isPhoneViewport) && (
                    <div
                        ref={setMapEmptyStateTarget}
                        data-testid="map-empty-state-outlet"
                        className="empty:hidden lg:shrink-0"
                    />
                )}
            </section>
            </div>

        </div>
    );
};

export default DashboardMapWorkspace;
