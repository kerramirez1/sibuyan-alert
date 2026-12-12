import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    HiOutlineBadgeCheck,
    HiOutlineCheckCircle,
    HiOutlineClock,
    HiOutlineLightningBolt,
    HiOutlineSwitchHorizontal,
    HiOutlineTrash,
    HiOutlineX,
    HiOutlineXCircle,
} from 'react-icons/hi';
import IncidentDetailsContent from '../incidentDetails/IncidentDetailsContent';
import useRecordView from '../../hooks/useRecordView';
import { useSocket } from '../../context/SocketContext';
import { FalseInformationBadge, IncidentSeverityIndicator, OperationalStatusIndicator, TransferDecisionBadge, VerificationBadges, getSelfDispatchCountdownMs } from './IncidentQueue';
import { formatSelfDispatchCountdown, getIncidentCapabilities, getLatestTransfer } from './incidentReportConfig';
import useNow from '../../hooks/useNow';

const AdminInspectorActions = ({ report, user, actions }) => {
    const capabilities = getIncidentCapabilities(user, report);
    const isReviewActive = Boolean(
        actions?.reviewDialog?.open
        && actions?.reviewDialog?.report?._id === report._id
    );
    const isTransferActive = Boolean(
        actions?.transferDialog?.open
        && actions?.transferDialog?.report?._id === report._id
    );
    const isDisapproveActive = Boolean(
        actions?.disapproveDialog?.open
        && actions?.disapproveDialog?.report?._id === report._id
    );
    const isVerify = actions?.reviewDialog?.status === 'verified';
    const isReject = actions?.reviewDialog?.status === 'rejected';
    const rejectionReason = actions?.reviewDialog?.rejectionReason || '';
    const rejectionInvalid = isReject && !rejectionReason.trim();

    const transferDialog = actions?.transferDialog || {};
    const transferReason = transferDialog?.reason || '';
    const transferReasonLength = transferReason.trim().length;
    const currentMunicipalityId = report?.municipality?._id || report?.municipality;
    const transferInvalid = !transferDialog.targetMunicipalityId || transferReasonLength < 10;

    const disapproveDialog = actions?.disapproveDialog || {};
    const disapproveReason = disapproveDialog?.reason || '';
    const disapproveReasonLength = disapproveReason.trim().length;
    const disapproveInvalid = disapproveReasonLength < 10 || disapproveReasonLength > 1000;
    const latestTransfer = getLatestTransfer(report);

    const hasAnyAction = (
        capabilities.canVerify
        || capabilities.canReject
        || capabilities.canTransfer
        || capabilities.canApproveTransfer
        || capabilities.canDisapproveTransfer
        || capabilities.canCancelTransfer
        || capabilities.canDelete
    );

    if (!hasAnyAction) return null;

    if (isTransferActive) {
        return (
            <footer className="shrink-0 border-t border-gray-200/80 bg-white px-4 py-3 dark:border-white/10 dark:bg-gray-950 sm:px-5">
                <div
                    role="dialog"
                    aria-label="Send transfer request"
                    aria-modal="false"
                    className="rounded-lg border border-violet-200/90 bg-violet-50/80 p-3.5 dark:border-violet-900/50 dark:bg-violet-950/40"
                >
                    <div className="flex items-start gap-2.5">
                        <HiOutlineSwitchHorizontal className="h-5 w-5 text-violet-600 dark:text-violet-400 shrink-0 mt-0.5" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-violet-900 dark:text-violet-200">
                                Send transfer request
                            </h4>
                            <p className="mt-0.5 text-xs text-violet-800 dark:text-violet-300 leading-relaxed">
                                Incident context: <span className="font-semibold text-gray-900 dark:text-white">{report.address || 'Selected incident'}</span>
                            </p>
                        </div>
                    </div>

                    <div className="mt-3 space-y-3">
                        <div>
                            <label htmlFor="inspector-target-municipality" className="block text-[11px] font-bold uppercase tracking-wider text-violet-950 dark:text-violet-200">
                                Target municipality <span className="text-red-500">*</span>
                            </label>
                            <select
                                id="inspector-target-municipality"
                                value={transferDialog.targetMunicipalityId || ''}
                                onChange={(e) => actions.setTransferDialog((prev) => ({ ...prev, targetMunicipalityId: e.target.value }))}
                                className="mt-1 min-h-9 w-full rounded-lg border border-violet-200/90 bg-white px-3 py-1.5 text-xs font-medium text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-500/20 dark:border-violet-900/50 dark:bg-[#07130e] dark:text-white"
                            >
                                <option value="">Select municipality</option>
                                {(actions.municipalities || [])
                                    .filter((item) => item._id?.toString() !== currentMunicipalityId?.toString() && item.name !== report.municipalityName)
                                    .map((item) => (
                                        <option key={item._id} value={item._id}>
                                            {item.name}
                                        </option>
                                    ))}
                            </select>
                        </div>

                        <div>
                            <label htmlFor="inspector-transfer-reason" className="block text-[11px] font-bold uppercase tracking-wider text-violet-950 dark:text-violet-200">
                                Transfer reason <span className="text-red-500">*</span>
                            </label>
                            <textarea
                                id="inspector-transfer-reason"
                                value={transferReason}
                                onChange={(e) => actions.setTransferDialog((prev) => ({ ...prev, reason: e.target.value }))}
                                placeholder="Explain the jurisdiction or mutual-aid reason"
                                required
                                minLength={10}
                                rows={2}
                                className="mt-1 w-full rounded-lg border border-violet-200/90 bg-white p-2 text-xs font-medium text-gray-900 placeholder:text-gray-400 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-500/20 dark:border-violet-900/50 dark:bg-[#07130e] dark:text-white"
                            />
                            <span className={`mt-1 block text-[11px] ${transferReasonLength > 0 && transferReasonLength < 10 ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'}`}>
                                Minimum 10 characters · {transferReasonLength}/10
                            </span>
                        </div>
                    </div>

                    <div className="mt-3 flex items-center justify-end gap-2">
                        <button
                            type="button"
                            onClick={actions.closeTransfer}
                            disabled={actions.transferLoading}
                            className="inline-flex h-11 items-center justify-center sm:h-8 rounded-lg border border-gray-200/90 bg-white px-3 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-gray-200 dark:hover:bg-white/10"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={actions.confirmTransfer}
                            disabled={transferInvalid || actions.transferLoading}
                            className="inline-flex h-11 items-center justify-center sm:h-8 gap-1.5 rounded-lg bg-violet-700 px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-violet-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-violet-600 dark:hover:bg-violet-500"
                        >
                            {actions.transferLoading ? (
                                <>
                                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden="true" />
                                    <span>Sending request...</span>
                                </>
                            ) : (
                                <span>Send transfer request</span>
                            )}
                        </button>
                    </div>
                </div>
            </footer>
        );
    }

    if (isDisapproveActive) {
        return (
            <footer className="shrink-0 border-t border-gray-200/80 bg-white px-4 py-3 dark:border-white/10 dark:bg-gray-950 sm:px-5">
                <div
                    role="dialog"
                    aria-label="Disapprove transfer request"
                    aria-modal="false"
                    className="rounded-lg border border-red-200/90 bg-red-50/80 p-3.5 dark:border-red-900/50 dark:bg-red-950/40"
                >
                    <div className="flex items-start gap-2.5">
                        <HiOutlineXCircle className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-red-900 dark:text-red-200">
                                Disapprove transfer request
                            </h4>
                            <p className="mt-0.5 text-xs text-red-800 dark:text-red-300 leading-relaxed">
                                {latestTransfer?.fromMunicipalityName
                                    ? `Transfer request from ${latestTransfer.fromMunicipalityName}`
                                    : 'Provide a reason for disapproving this transfer request.'}
                            </p>
                        </div>
                    </div>

                    <div className="mt-2.5">
                        <label htmlFor="inspector-disapprove-reason" className="block text-[11px] font-bold uppercase tracking-wider text-red-950 dark:text-red-200">
                            Disapproval reason <span className="text-red-500">*</span>
                        </label>
                        <textarea
                            id="inspector-disapprove-reason"
                            value={disapproveReason}
                            onChange={(e) => actions.setDisapproveDialog((prev) => ({ ...prev, reason: e.target.value }))}
                            placeholder="Explain why this transfer request cannot be accepted (10–1000 characters)"
                            required
                            minLength={10}
                            maxLength={1000}
                            rows={2}
                            className="mt-1 w-full rounded-lg border border-red-200/90 bg-white p-2 text-xs font-medium text-gray-900 placeholder:text-gray-400 focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-500/20 dark:border-red-900/50 dark:bg-[#07130e] dark:text-white"
                        />
                        <span className={`mt-1 block text-[11px] ${disapproveReasonLength > 0 && disapproveInvalid ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'}`}>
                            Minimum 10 characters · {disapproveReasonLength}/1000
                        </span>
                    </div>

                    <div className="mt-3 flex items-stretch gap-2">
                        <button
                            type="button"
                            onClick={actions.closeDisapprove}
                            disabled={actions.disapproveLoading}
                            className="inline-flex h-11 flex-1 items-center justify-center rounded-lg border border-gray-200/90 bg-white px-3 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-gray-200 dark:hover:bg-white/10 sm:h-10"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={actions.confirmDisapproveTransfer}
                            disabled={disapproveInvalid || actions.disapproveLoading}
                            className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-red-700 px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-600 dark:hover:bg-red-500 sm:h-10"
                        >
                            {actions.disapproveLoading ? (
                                <>
                                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden="true" />
                                    <span>Disapproving...</span>
                                </>
                            ) : (
                                <span>Confirm disapproval</span>
                            )}
                        </button>
                    </div>
                </div>
            </footer>
        );
    }

    if (isReviewActive) {
        return (
            <footer className="shrink-0 border-t border-gray-200/80 bg-white px-4 py-3 dark:border-white/10 dark:bg-gray-950 sm:px-5">
                {isVerify && (
                    <div
                        role="dialog"
                        aria-label="Verify incident report"
                        aria-modal="false"
                        className="rounded-lg border border-blue-200/90 bg-blue-50/80 p-3.5 dark:border-blue-900/50 dark:bg-blue-950/40"
                    >
                        <div className="flex items-start gap-2.5">
                            <HiOutlineCheckCircle className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                                <h4 className="text-xs font-bold uppercase tracking-wider text-blue-900 dark:text-blue-200">
                                    Verify incident report?
                                </h4>
                                <p className="mt-1 text-xs text-blue-800 dark:text-blue-300 leading-relaxed">
                                    This will make the incident eligible for responder action and map visibility. The report will be published to the public map with the details as submitted.
                                </p>
                            </div>
                        </div>

                        <div className="mt-3 flex items-stretch gap-2">
                            <button
                                type="button"
                                onClick={actions.closeReview}
                                disabled={actions.reviewLoading}
                                className="inline-flex h-11 flex-1 items-center justify-center rounded-lg border border-gray-200/90 bg-white px-3 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-gray-200 dark:hover:bg-white/10 sm:h-10"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={actions.confirmReview}
                                disabled={actions.reviewLoading}
                                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand-700 px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-wait disabled:opacity-50 dark:bg-brand-600 dark:hover:bg-brand-500 sm:h-10"
                            >
                                {actions.reviewLoading ? (
                                    <>
                                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden="true" />
                                        <span>Verifying...</span>
                                    </>
                                ) : (
                                    <span>Confirm verification</span>
                                )}
                            </button>
                        </div>
                    </div>
                )}

                {isReject && (
                    <div
                        role="dialog"
                        aria-label="Reject incident report"
                        aria-modal="false"
                        className="rounded-lg border border-red-200/90 bg-red-50/80 p-3.5 dark:border-red-900/50 dark:bg-red-950/40"
                    >
                        <div className="flex items-start gap-2.5">
                            <HiOutlineXCircle className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                                <h4 className="text-xs font-bold uppercase tracking-wider text-red-900 dark:text-red-200">
                                    Reject incident report?
                                </h4>
                                <p className="mt-0.5 text-xs text-red-800 dark:text-red-300 leading-relaxed">
                                    Provide a reason for rejecting this report. This will be visible to the reporter.
                                </p>
                            </div>
                        </div>

                        <div className="mt-2.5">
                            <label htmlFor="inspector-rejection-reason" className="sr-only">
                                Rejection reason
                            </label>
                            <textarea
                                id="inspector-rejection-reason"
                                value={rejectionReason}
                                onChange={(e) => actions.setReviewDialog((prev) => ({ ...prev, rejectionReason: e.target.value }))}
                                placeholder="Reason for rejection (required)..."
                                required
                                rows={2}
                                className="w-full rounded-lg border border-red-200/90 bg-white p-2 text-xs font-medium text-gray-900 placeholder:text-gray-400 focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-500/20 dark:border-red-900/50 dark:bg-[#07130e] dark:text-white"
                            />
                        </div>

                        <div className="mt-3 flex items-stretch gap-2">
                            <button
                                type="button"
                                onClick={actions.closeReview}
                                disabled={actions.reviewLoading}
                                className="inline-flex h-11 flex-1 items-center justify-center rounded-lg border border-gray-200/90 bg-white px-3 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-gray-200 dark:hover:bg-white/10 sm:h-10"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={actions.confirmReview}
                                disabled={rejectionInvalid || actions.reviewLoading}
                                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-red-700 px-3.5 text-[13px] font-medium text-white transition-colors hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-600 dark:hover:bg-red-500 sm:h-10"
                            >
                                {actions.reviewLoading ? (
                                    <>
                                        <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" aria-hidden="true" />
                                        <span>Rejecting...</span>
                                    </>
                                ) : (
                                    <span>Confirm rejection</span>
                                )}
                            </button>
                        </div>
                    </div>
                )}
            </footer>
        );
    }

    return (
        <footer className="shrink-0 border-t border-gray-200/80 bg-white px-4 py-3 dark:border-white/10 dark:bg-gray-950 sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-1 flex-wrap items-center gap-2">
                    {capabilities.canVerify && (
                        <button
                            type="button"
                            onClick={() => actions?.openReview?.(report, 'verified')}
                            className="inline-flex min-h-[44px] flex-1 items-center sm:min-h-10 justify-center gap-1.5 rounded-md bg-blue-600 px-4 text-[13px] font-medium text-white transition-colors hover:bg-blue-700 dark:bg-blue-600 dark:hover:bg-blue-500 sm:flex-initial"
                            title="Verify report"
                            aria-label="Verify report"
                        >
                            <HiOutlineCheckCircle className="h-4 w-4" aria-hidden="true" />
                            <span>Verify report</span>
                        </button>
                    )}
                    {capabilities.canReject && (
                        <button
                            type="button"
                            onClick={() => actions?.openReview?.(report, 'rejected')}
                            className="inline-flex min-h-[44px] flex-1 items-center sm:min-h-10 justify-center gap-1.5 rounded-md border border-gray-200 bg-white px-4 text-[13px] font-medium text-red-700 transition-colors hover:bg-gray-50 dark:border-white/10 dark:bg-white/5 dark:text-red-400 dark:hover:bg-white/10 sm:flex-initial"
                            title="Reject report"
                            aria-label="Reject report"
                        >
                            <HiOutlineXCircle className="h-4 w-4" aria-hidden="true" />
                            <span>Reject report</span>
                        </button>
                    )}
                    {capabilities.canApproveTransfer && (
                        <button
                            type="button"
                            onClick={() => actions?.approveTransfer?.(report)}
                            disabled={actions?.transferDecisionLoadingId === report._id}
                            className="inline-flex min-h-[44px] flex-1 items-center sm:min-h-10 justify-center gap-1.5 rounded-lg border border-emerald-200/90 bg-emerald-50/80 px-4 text-[13px] font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:cursor-wait disabled:opacity-50 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300 sm:flex-initial"
                            title="Approve transfer"
                            aria-label="Approve transfer"
                        >
                            <HiOutlineCheckCircle className="h-4 w-4" aria-hidden="true" />
                            <span>Approve</span>
                        </button>
                    )}
                    {capabilities.canDisapproveTransfer && (
                        <button
                            type="button"
                            onClick={() => actions?.disapproveTransfer?.(report)}
                            disabled={actions?.transferDecisionLoadingId === report._id}
                            className="inline-flex min-h-[44px] flex-1 items-center sm:min-h-10 justify-center gap-1.5 rounded-lg border border-red-200/90 bg-white px-4 text-[13px] font-medium text-red-700 transition-colors hover:bg-red-50 disabled:cursor-wait disabled:opacity-50 dark:border-red-900/50 dark:bg-white/5 dark:text-red-400 dark:hover:bg-white/10 sm:flex-initial"
                            title="Disapprove transfer"
                            aria-label="Disapprove transfer"
                        >
                            <HiOutlineXCircle className="h-4 w-4" aria-hidden="true" />
                            <span>Disapprove</span>
                        </button>
                    )}
                    {capabilities.canCancelTransfer && (
                        <button
                            type="button"
                            onClick={() => actions?.cancelTransfer?.(report)}
                            disabled={actions?.transferDecisionLoadingId === report._id}
                            className="inline-flex min-h-[44px] flex-1 items-center sm:min-h-10 justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 text-[13px] font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-wait disabled:opacity-50 dark:border-white/15 dark:bg-white/5 dark:text-gray-200 dark:hover:bg-white/10 sm:flex-initial"
                            title="Cancel transfer request"
                            aria-label="Cancel transfer request"
                        >
                            <HiOutlineXCircle className="h-4 w-4" aria-hidden="true" />
                            <span>Cancel request</span>
                        </button>
                    )}
                    {capabilities.canTransfer && (
                        <button
                            type="button"
                            onClick={() => actions?.openTransfer?.(report)}
                            className="inline-flex min-h-[44px] flex-1 items-center sm:min-h-10 justify-center gap-1.5 rounded-lg border border-violet-200/90 bg-violet-50/80 px-4 text-[13px] font-medium text-violet-700 transition-colors hover:bg-violet-100 dark:border-violet-900/50 dark:bg-violet-950/40 dark:text-violet-400 sm:flex-initial"
                            title="Transfer report"
                            aria-label="Transfer report"
                        >
                            <HiOutlineSwitchHorizontal className="h-4 w-4" aria-hidden="true" />
                            <span>Transfer report</span>
                        </button>
                    )}
                </div>
                {capabilities.canDelete && (
                    <button
                        type="button"
                        onClick={() => actions?.deleteReport?.(report)}
                        disabled={actions?.deleteLoadingId === report._id}
                        className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-red-700 disabled:cursor-wait disabled:opacity-50 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-red-400"
                        title="Delete report"
                        aria-label="Delete report"
                    >
                        <HiOutlineTrash className="h-4 w-4" aria-hidden="true" />
                        <span>Delete</span>
                    </button>
                )}
            </div>
        </footer>
    );
};

const ResponderInspectorActions = ({ report, user, actions }) => {
    // Ticks only for a pending report; when the window opens the capability
    // flips by itself and Respond enables without a reload.
    const now = useNow(report?.status === 'pending');
    const capabilities = getIncidentCapabilities(user, report, now);
    const selfDispatchCountdownMs = capabilities.canRespond ? 0 : getSelfDispatchCountdownMs(report, user, now);
    const isResponding = report.status === 'responding';

    if (!capabilities.canRespond && !capabilities.canResolve && selfDispatchCountdownMs <= 0) return null;

    return (
        <footer className="shrink-0 border-t border-gray-200/80 bg-white px-4 py-3 dark:border-white/10 dark:bg-gray-950 sm:px-5">
            {selfDispatchCountdownMs > 0 && (
                <button
                    type="button"
                    disabled
                    className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-brand-700 px-4 text-[13px] font-medium text-white opacity-50"
                >
                    <HiOutlineClock className="h-4 w-4" aria-hidden="true" />
                    Available in {formatSelfDispatchCountdown(selfDispatchCountdownMs)}
                </button>
            )}
            {capabilities.canRespond && (
                <button
                    type="button"
                    onClick={() => actions?.openRespond?.(report)}
                    disabled={actions?.respondLoadingId === report._id}
                    className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-brand-700 px-4 text-[13px] font-medium text-white hover:bg-brand-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-50"
                >
                    <HiOutlineLightningBolt className="h-4 w-4" aria-hidden="true" />
                    {isResponding ? 'Join response' : 'Respond to incident'}
                </button>
            )}

            {capabilities.canResolve && (
                <button
                    type="button"
                    onClick={() => actions?.openResolve?.(report)}
                    className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-[13px] font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-200 dark:hover:bg-gray-900"
                >
                    <HiOutlineBadgeCheck className="h-4 w-4 text-brand-600 dark:text-sky-400" aria-hidden="true" />
                    Resolve incident
                </button>
            )}
        </footer>
    );
};

const ResponderIncidentInspector = ({
    report,
    user,
    actions,
    onClose,
    onOpenMap,
    onViewImage,
    detailLoading = false,
    detailError = '',
    detailRestricted = false,
    onRetryDetails,
    highlightedUpdateId = '',
    openedFromNotification = false,
}) => {
    const panelRef = useRef(null);
    const panelBodyRef = useRef(null);
    const closeButtonRef = useRef(null);
    const previouslyFocusedRef = useRef(null);
    const actionsRef = useRef(actions);
    const [entered, setEntered] = useState(false);
    const isOpen = Boolean(report);
    const reportId = String(report?._id || report?.id || '');
    const [evidenceProgress, setEvidenceProgress] = useState(null);
    const { subscribe } = useSocket();

    // A different incident must never inherit the previous one's progress.
    useEffect(() => {
        setEvidenceProgress(null);
    }, [reportId]);

    // Evidence attached server-side ('reportEvidenceUpdated' to the
    // municipality room). The payload is painted immediately, and the refetch
    // still runs so the gallery — and its canonical preview-URL validation —
    // picks up anything the event does not carry.
    useEffect(() => {
        if (!isOpen || !reportId) return undefined;
        const unsubscribe = subscribe('reportEvidenceUpdated', (data) => {
            const evidenceReportId = data?.reportId ?? data?.id ?? data?._id;
            if (evidenceReportId === null || evidenceReportId === undefined || evidenceReportId === '') return;
            if (String(evidenceReportId) !== reportId) return;

            // Paint from the payload. Waiting for the refetch is what made the
            // count jump 0 -> 5 only when the last photo landed.
            const received = Number(data?.evidenceCount);
            const expected = Number(data?.evidenceExpected);
            if (Number.isFinite(received) && received >= 0) {
                setEvidenceProgress((previous) => ({
                    // Never move backwards: a refetch may already be ahead.
                    evidenceCount: Math.max(received, previous?.evidenceCount ?? 0),
                    videoPending: data.videoPending ?? previous?.videoPending,
                    evidenceExpected: Number.isFinite(expected) && expected > 0
                        ? expected
                        : (previous?.evidenceExpected ?? 0),
                }));
            }

            // Keep the background correction exactly as it is today.
            if (typeof onRetryDetails === 'function') onRetryDetails();
        });
        return () => unsubscribe();
    }, [subscribe, isOpen, reportId, onRetryDetails]);

    // Reach: this drawer mounts only when an incident is opened, so mounting is
    // the view — the same rule the map sheet follows. Recording here keeps the
    // operational surfaces consistent instead of counting an incident opened on
    // the map and ignoring the same incident opened from the queue. Staff opens
    // are separated from public reach server-side, so an administrator working
    // through their own queue cannot inflate the community figure.
    useRecordView({ targetType: 'report', targetId: reportId });

    const displayedReport = useMemo(() => {
        if (!evidenceProgress) return report;

        const loadedImages = Array.isArray(report?.images) ? report.images.length : 0;
        const received = Math.max(evidenceProgress.evidenceCount, loadedImages);
        const expected = Math.max(
            evidenceProgress.evidenceExpected,
            Number(report?.evidence?.expected) || 0,
        );
        const pending = Math.max(0, expected - received);

        return {
            ...report,
            evidenceCount: received,
            videoPending: evidenceProgress.videoPending ?? report.videoPending,
            evidence: {
                ...(report?.evidence && typeof report.evidence === 'object' ? report.evidence : {}),
                evidenceCount: received,
                count: received,
                expected,
                pending,
                // A just-arrived event IS activity, so 'uploading' is the honest
                // label while anything is still outstanding.
                uploadStatus: pending > 0 ? 'uploading' : 'complete',
            },
        };
    }, [report, evidenceProgress]);

    useEffect(() => {
        actionsRef.current = actions;
    });

    useEffect(() => {
        if (!isOpen) return undefined;

        previouslyFocusedRef.current = document.activeElement;
        const focusFrame = window.requestAnimationFrame(() => closeButtonRef.current?.focus());
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') {
                if (event.defaultPrevented) return;
                // If evidence lightbox or higher-priority modal is active, let it handle Escape
                if (document.querySelector('[role="dialog"][aria-label="Enlarged evidence image viewer"]')) {
                    return;
                }
                if (actionsRef.current?.reviewDialog?.open) {
                    actionsRef.current.closeReview();
                    return;
                }
                if (actionsRef.current?.transferDialog?.open) {
                    actionsRef.current.closeTransfer();
                    return;
                }
                if (actionsRef.current?.disapproveDialog?.open) {
                    actionsRef.current.closeDisapprove();
                    return;
                }
                onClose();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.cancelAnimationFrame(focusFrame);
            window.removeEventListener('keydown', handleKeyDown);
            const focusTarget = previouslyFocusedRef.current;
            if (focusTarget?.isConnected) focusTarget.focus();
        };
    }, [isOpen, onClose]);

    useEffect(() => {
        if (!reportId) return;
        const activeElement = document.activeElement;
        if (activeElement && activeElement !== document.body && !panelRef.current?.contains(activeElement)) {
            previouslyFocusedRef.current = activeElement;
        }
    }, [reportId]);

    useLayoutEffect(() => {
        if (!reportId || !panelBodyRef.current) return;
        panelBodyRef.current.scrollTop = 0;
    }, [reportId]);

    useEffect(() => {
        if (!isOpen) {
            setEntered(false);
            return undefined;
        }

        const frame = window.requestAnimationFrame(() => setEntered(true));
        return () => window.cancelAnimationFrame(frame);
    }, [isOpen]);

    if (!report || typeof document === 'undefined') return null;

    const municipality = report.municipalityName || report.municipality?.name || '';
    const locationTitle = report.address || [report.barangay, municipality].filter(Boolean).join(', ') || 'Incident details';
    const effectiveHighlightedUpdateId = highlightedUpdateId || report.highlightedReporterUpdateId || '';

    // MainLayout renders pages inside a transformed motion wrapper and a separate
    // scroll container. Portaling keeps this fixed panel viewport-bound instead of
    // allowing those ancestors to become its containing/clipping block.
    return createPortal(
        <aside
            id="responder-incident-inspector"
            ref={panelRef}
            className={`fixed inset-y-0 right-0 z-40 flex min-h-0 w-full flex-col overflow-hidden border-l border-gray-200/90 bg-white shadow-2xl transition-transform duration-200 ease-out motion-reduce:transition-none dark:border-white/10 dark:bg-[#0c1813]/95 md:w-[30rem] md:max-w-[calc(100vw-2rem)] ${entered ? 'translate-x-0' : 'translate-x-full'}`}
            role="dialog"
            aria-modal="false"
            aria-labelledby="responder-incident-details-title"
            data-testid="responder-incident-inspector"
        >
            <header className="flex shrink-0 items-start justify-between gap-3 border-b border-gray-200/80 bg-white px-4 py-3.5 dark:border-white/10 dark:bg-gray-950 sm:px-5">
                <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-brand-700 dark:text-sky-400">Incident details</p>
                    {/* One line at every width, clipped with an ellipsis rather
                        than wrapped. This heading is the drawer's accessible name
                        and it sits above the scroll body, so a second line came
                        out of the record every time it appeared — and it is the
                        same incident named in the map's brief, which is held to
                        one line too. The full text is on the tooltip; clipping
                        the box does not shorten the name a screen reader reads. */}
                    <h2
                        id="responder-incident-details-title"
                        title={locationTitle}
                        className="mt-1 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-semibold leading-snug text-gray-900 sm:text-base dark:text-white"
                    >
                        {locationTitle}
                    </h2>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                        <IncidentSeverityIndicator severity={report.severity} />
                        <span className="text-gray-300 dark:text-gray-700" aria-hidden="true">&middot;</span>
                        <OperationalStatusIndicator status={report.status} />
                        <VerificationBadges report={report} />
                        <FalseInformationBadge report={report} />
                        <TransferDecisionBadge report={report} user={user} />
                    </div>
                </div>
                <button
                    ref={closeButtonRef}
                    type="button"
                    onClick={() => onClose()}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white sm:h-9 sm:w-9"
                    aria-label="Close incident details"
                >
                    <HiOutlineX className="h-5 w-5" aria-hidden="true" />
                </button>
            </header>

            <div
                ref={panelBodyRef}
                className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
                data-testid="incident-panel-scroll-body"
            >
                <IncidentDetailsContent
                    report={displayedReport}
                    user={user}
                    viewerRole={user?.role}
                    loading={detailLoading}
                    error={detailError}
                    restricted={detailRestricted}
                    onRetry={onRetryDetails}
                    onOpenMap={onOpenMap}
                    onViewImage={onViewImage}
                    highlightedUpdateId={effectiveHighlightedUpdateId}
                    openedFromNotification={openedFromNotification}
                />
            </div>

            {user?.role === 'responder' ? (
                <ResponderInspectorActions report={report} user={user} actions={actions} />
            ) : (
                <AdminInspectorActions report={report} user={user} actions={actions} />
            )}
        </aside>,
        document.body,
    );
};

export default ResponderIncidentInspector;
