import { useCallback, useState } from 'react';
import toast from '../utils/appToast';
import { adminAPI, reportsAPI } from '../services/api';
import { getIncidentCapabilities, isUnverifiedReport } from '../components/adminReports/incidentReportConfig';

const closedReview = { open: false, report: null, status: '', rejectionReason: '' };
const closedResolve = {
    open: false,
    report: null,
    resolutionNotes: '',
    resolutionPhotos: [],
    isFalseInformation: false,
    casualties: { injured: '', fatalities: '', missing: '' },
};
const closedTransfer = { open: false, report: null, targetMunicipalityId: '', reason: '' };
const closedDisapproveTransfer = { open: false, report: null, reason: '' };

const parseRequiredWholeNumber = (raw) => {
    if (raw === undefined || raw === null) return null;
    const text = typeof raw === 'number' ? String(raw) : String(raw).trim();
    if (text === '' || !/^\d+$/.test(text)) return null;
    const value = Number(text);
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
};

const parseOptionalWholeNumber = (raw) => {
    if (raw === undefined || raw === null) return { ok: true, value: null };
    const text = typeof raw === 'number' ? String(raw) : String(raw).trim();
    if (text === '') return { ok: true, value: null };
    if (!/^\d+$/.test(text)) return { ok: false, value: null };
    const value = Number(text);
    if (!Number.isSafeInteger(value) || value < 0) return { ok: false, value: null };
    return { ok: true, value };
};

const getApiError = (error, fallback) => error?.response?.data?.message || fallback;

const useIncidentActions = ({
    user,
    patchReport,
    removeReport,
    refreshReports,
    closeDetails,
    onResponseStarted,
    onIncidentResolved,
}) => {
    const [reviewDialog, setReviewDialog] = useState(closedReview);
    const [resolveDialog, setResolveDialog] = useState(closedResolve);
    const [transferDialog, setTransferDialog] = useState(closedTransfer);
    const [disapproveDialog, setDisapproveDialog] = useState(closedDisapproveTransfer);
    const [unitDialog, setUnitDialog] = useState({ open: false, report: null });
    const [unverifiedConfirmDialog, setUnverifiedConfirmDialog] = useState({ open: false, report: null });
    const [municipalities, setMunicipalities] = useState([]);
    const [reviewLoading, setReviewLoading] = useState(false);
    const [respondLoadingId, setRespondLoadingId] = useState(null);
    const [resolveLoading, setResolveLoading] = useState(false);
    const [transferLoading, setTransferLoading] = useState(false);
    const [disapproveLoading, setDisapproveLoading] = useState(false);
    const [transferDecisionLoadingId, setTransferDecisionLoadingId] = useState(null);
    const [deleteLoadingId, setDeleteLoadingId] = useState(null);

    const openReview = useCallback((report, status) => {
        const capabilities = getIncidentCapabilities(user, report);
        const allowed = status === 'verified' ? capabilities.canVerify : capabilities.canReject;
        if (!allowed) {
            toast.error('Only administrators can review this report at its current status.');
            return;
        }
        setTransferDialog(closedTransfer);
        setDisapproveDialog(closedDisapproveTransfer);
        setReviewDialog({ open: true, report, status, rejectionReason: '' });
    }, [user]);

    const confirmReview = useCallback(async () => {
        const { report, status, rejectionReason } = reviewDialog;
        if (!report || !report?._id || !status) return;
        if (status === 'rejected' && !rejectionReason.trim()) return;

        setReviewLoading(true);
        try {
            const payload = { status, rejectionReason };
            const response = await adminAPI.verifyReport(report?._id, payload);
            const serverReport = response.data?.data;
            const updatedReport = { ...report, ...(serverReport && typeof serverReport === 'object' && !Array.isArray(serverReport) ? serverReport : {}), status, rejectionReason };
            patchReport(report?._id, updatedReport);
            toast.success(response.data?.message || (status === 'verified' ? 'Incident verified successfully.' : `Report ${status} successfully`));
            setReviewDialog(closedReview);
            await refreshReports({ silent: true });
        } catch (error) {
            toast.error(getApiError(error, 'Failed to update report status'));
        } finally {
            setReviewLoading(false);
        }
    }, [patchReport, refreshReports, reviewDialog]);

    const performRespond = useCallback(async (report, unitData) => {
        if (!report || !report?._id || !getIncidentCapabilities(user, report).canRespond) {
            toast.error('Responder action is not available for this incident.');
            return;
        }

        setRespondLoadingId(report?._id);
        try {
            const response = await adminAPI.respondToReport(report?._id, {
                unitName: unitData?.unitName,
                unitType: unitData?.unitType,
            });
            const serverData = response.data?.data && typeof response.data.data === 'object' && !Array.isArray(response.data.data) ? response.data.data : {};
            patchReport(report?._id, { ...serverData, status: 'responding' });
            toast.success(response.data?.message || 'Response started');
            setUnitDialog({ open: false, report: null });
            if (onResponseStarted) {
                onResponseStarted({ ...report, ...serverData, status: 'responding' });
            } else {
                await refreshReports({ silent: true });
            }
        } catch (error) {
            toast.error(getApiError(error, 'Failed to respond to report'));
            if (error?.response?.status === 409) await refreshReports({ silent: true });
        } finally {
            setRespondLoadingId(null);
        }
    }, [onResponseStarted, patchReport, refreshReports, user]);

    const proceedRespond = useCallback((report) => {
        if (user?.agency) {
            performRespond(report, {
                unitName: user?.responderUnit || `${user?.agency} - ${user?.assignedMunicipality || 'Sibuyan'}`,
                unitType: user?.agency,
            });
            return;
        }

        setUnitDialog({ open: true, report });
    }, [performRespond, user]);

    const openRespond = useCallback((report) => {
        if (!getIncidentCapabilities(user, report).canRespond) {
            toast.error('Responder action is not available for this incident.');
            return;
        }

        // Responding to a report no admin has verified yet is allowed, but
        // never silently: the responder confirms first, so the response is a
        // deliberate act and verification stays a separate, parallel duty.
        if (isUnverifiedReport(report)) {
            setUnverifiedConfirmDialog({ open: true, report });
            return;
        }

        proceedRespond(report);
    }, [proceedRespond, user]);

    const confirmUnverifiedRespond = useCallback(() => {
        const report = unverifiedConfirmDialog.report;
        setUnverifiedConfirmDialog({ open: false, report: null });
        if (report) proceedRespond(report);
    }, [proceedRespond, unverifiedConfirmDialog.report]);

    const selectUnit = useCallback((unitData) => {
        performRespond(unitDialog.report, unitData);
    }, [performRespond, unitDialog.report]);

    const openResolve = useCallback((report) => {
        if (!getIncidentCapabilities(user, report).canResolve) {
            toast.error('Only an assigned responder can resolve this incident.');
            return;
        }
        setResolveDialog({
            open: true,
            report,
            resolutionNotes: '',
            resolutionPhotos: [],
            isFalseInformation: false,
            casualties: { injured: '', fatalities: '', missing: '' },
        });
    }, [user]);

    const confirmResolve = useCallback(async () => {
        const { report, resolutionNotes, resolutionPhotos, isFalseInformation, casualties } = resolveDialog;
        if (!report || !report?._id || !getIncidentCapabilities(user, report).canResolve) return;

        // A false-information closure must say why — the notes are the
        // only record of what the responder found. The server enforces
        // this too; blocking here just saves the round trip.
        if (isFalseInformation && !(typeof resolutionNotes === 'string' && resolutionNotes.trim())) {
            toast.error('Resolution notes are required when a report is closed as false information.');
            return;
        }

        const injuredCount = parseRequiredWholeNumber(casualties?.injured);
        if (injuredCount === null) {
            toast.error('Official injured count is required to resolve an incident (enter 0 if none).');
            return;
        }
        const fatalitiesCount = parseRequiredWholeNumber(casualties?.fatalities);
        if (fatalitiesCount === null) {
            toast.error('Official fatalities count is required to resolve an incident (enter 0 if none).');
            return;
        }
        const missingResult = parseOptionalWholeNumber(casualties?.missing);
        if (!missingResult.ok) {
            toast.error('Official missing count must be a non-negative whole number.');
            return;
        }

        setResolveLoading(true);
        try {
            // Resolution photos ride the same multipart PUT as the resolve, so
            // they are stored atomically with it: the evidence endpoint
            // rejects attachments once the status is `resolved`, and a
            // separate call could never be atomic. Each photo carries the
            // stable photoId assigned at selection, so a retried resolve
            // dedups server-side instead of duplicating.
            const photos = Array.isArray(resolutionPhotos) ? resolutionPhotos : [];
            let payload;
            if (photos.length > 0) {
                const formData = new FormData();
                formData.append('resolutionNotes', resolutionNotes || '');
                // Multipart fields are strings; the server reads only
                // 'true' as checked, so send the flag explicitly either way.
                formData.append('isFalseInformation', isFalseInformation ? 'true' : 'false');
                formData.append('casualties[injured]', String(injuredCount));
                formData.append('casualties[fatalities]', String(fatalitiesCount));
                if (missingResult.value !== null) {
                    formData.append('casualties[missing]', String(missingResult.value));
                }
                for (const photo of photos) {
                    formData.append('resolutionPhotos', photo.file, photo.file?.name || 'resolution-photo.jpg');
                    formData.append('photoIds', photo.id);
                }
                payload = formData;
            } else if (isFalseInformation) {
                // No photos: still send a multipart body so the flag and
                // the notes travel the same shape as the photo path.
                const formData = new FormData();
                formData.append('resolutionNotes', resolutionNotes || '');
                formData.append('isFalseInformation', 'true');
                formData.append('casualties[injured]', String(injuredCount));
                formData.append('casualties[fatalities]', String(fatalitiesCount));
                if (missingResult.value !== null) {
                    formData.append('casualties[missing]', String(missingResult.value));
                }
                payload = formData;
            } else {
                payload = {
                    resolutionNotes,
                    casualties: {
                        injured: injuredCount,
                        fatalities: fatalitiesCount,
                        ...(missingResult.value !== null ? { missing: missingResult.value } : {}),
                    },
                };
            }

            const response = await adminAPI.resolveReport(report?._id, payload);
            const serverData = response.data?.data && typeof response.data.data === 'object' && !Array.isArray(response.data.data) ? response.data.data : {};
            // The resolve response carries the stored resolutionImages, so the
            // galleries update without a refetch; when absent the key is
            // omitted and the refreshReports fallback below covers it.
            const resolutionImages = Array.isArray(serverData.resolutionImages) ? serverData.resolutionImages : null;
            const imagesPatch = resolutionImages ? { resolutionImages } : {};
            const resolvedAtFallback = serverData.resolvedAt || new Date().toISOString();
            const officialCasualtiesPatch = serverData.casualties && serverData.casualties.recordedAt
                ? serverData.casualties
                : {
                    injured: injuredCount,
                    fatalities: fatalitiesCount,
                    missing: missingResult.value,
                    recordedBy: user?._id || user?.id || null,
                    recordedAt: resolvedAtFallback,
                };
            patchReport(report?._id, {
                ...serverData,
                status: 'resolved',
                resolutionNotes,
                casualties: officialCasualtiesPatch,
                isFalseInformation: Boolean(isFalseInformation),
                ...imagesPatch,
            });
            toast.success(response.data?.message || 'Incident resolved');
            setResolveDialog(closedResolve);
            if (onIncidentResolved) {
                onIncidentResolved({
                    ...report,
                    ...serverData,
                    status: 'resolved',
                    resolutionNotes,
                    casualties: officialCasualtiesPatch,
                    isFalseInformation: Boolean(isFalseInformation),
                    ...imagesPatch,
                });
            } else {
                await refreshReports({ silent: true });
            }
        } catch (error) {
            toast.error(getApiError(error, 'Failed to resolve report'));
        } finally {
            setResolveLoading(false);
        }
    }, [onIncidentResolved, patchReport, refreshReports, resolveDialog, user]);

    const openTransfer = useCallback(async (report) => {
        if (!getIncidentCapabilities(user, report).canTransfer) {
            toast.error('Only administrators can request a transfer for this incident.');
            return;
        }

        setReviewDialog(closedReview);
        setDisapproveDialog(closedDisapproveTransfer);
        setTransferDialog({ ...closedTransfer, open: true, report });
        if (municipalities.length > 0) return;

        try {
            const response = await reportsAPI.getMunicipalities();
            const data = response.data?.data;
            setMunicipalities(Array.isArray(data) ? data : []);
        } catch {
            toast.error('Failed to load neighboring municipalities');
        }
    }, [municipalities.length, user]);

    const confirmTransfer = useCallback(async () => {
        const { report, targetMunicipalityId, reason } = transferDialog;
        if (!report || !report?._id || !targetMunicipalityId || reason.trim().length < 10) return;

        if (!getIncidentCapabilities(user, report).canTransfer) {
            toast.error('Cannot request a transfer for this incident at its current status.');
            return;
        }

        setTransferLoading(true);
        try {
            const response = await adminAPI.transferReport(report?._id, {
                targetMunicipalityId,
                reason: reason.trim(),
            });
            const serverReport = response.data?.data;
            const municipalityName = (Array.isArray(municipalities) ? municipalities : []).find((item) => String(item?._id) === String(targetMunicipalityId))?.name;
            const hasServerReport = Boolean(serverReport && typeof serverReport === 'object' && !Array.isArray(serverReport));
            const optimisticTransfer = {
                fromMunicipalityName: report?.municipalityName,
                toMunicipalityName: municipalityName || '',
                reason: reason.trim(),
                decision: 'pending',
                transferredAt: new Date().toISOString(),
            };
            const updatedReport = hasServerReport
                ? { ...report, ...serverReport }
                : {
                    ...report,
                    transferHistory: [
                        ...(Array.isArray(report?.transferHistory) ? report.transferHistory : []),
                        optimisticTransfer,
                    ],
                    transferTrail: [
                        ...(Array.isArray(report?.transferTrail) ? report.transferTrail : []),
                        {
                            fromMunicipalityName: report?.municipalityName,
                            toMunicipalityName: municipalityName || '',
                            decision: 'pending',
                            transferredAt: optimisticTransfer.transferredAt,
                        },
                    ],
                };
            patchReport(report?._id, updatedReport);
            toast.success(response.data?.message || 'Transfer request sent');
            setTransferDialog(closedTransfer);
            await refreshReports({ silent: true });
        } catch (error) {
            toast.error(getApiError(error, 'Failed to send transfer request'));
        } finally {
            setTransferLoading(false);
        }
    }, [municipalities, patchReport, refreshReports, transferDialog, user]);

    const submitTransferDecision = useCallback(async (report, { decision, reason, errorFallback, successFallback, onSuccess }) => {
        if (!report?._id) return;

        setTransferDecisionLoadingId(report._id);
        try {
            const response = await adminAPI.decideTransfer(report._id, {
                decision,
                ...(reason !== undefined ? { reason } : {}),
            });
            const serverData = response.data?.data && typeof response.data.data === 'object' && !Array.isArray(response.data.data)
                ? response.data.data
                : {};
            patchReport(report._id, serverData);
            toast.success(response.data?.message || successFallback);
            if (onSuccess) onSuccess();
            await refreshReports({ silent: true });
        } catch (error) {
            toast.error(getApiError(error, errorFallback));
            if (error?.response?.status === 409) await refreshReports({ silent: true });
        } finally {
            setTransferDecisionLoadingId(null);
        }
    }, [patchReport, refreshReports]);

    const approveTransfer = useCallback(async (report) => {
        if (!getIncidentCapabilities(user, report).canApproveTransfer) {
            toast.error('Only the target municipal administrator can approve this transfer request.');
            return;
        }
        await submitTransferDecision(report, {
            decision: 'approved',
            successFallback: 'Transfer request approved',
            errorFallback: 'Failed to approve transfer request',
        });
    }, [submitTransferDecision, user]);

    const disapproveTransfer = useCallback((report) => {
        if (!getIncidentCapabilities(user, report).canDisapproveTransfer) {
            toast.error('Only the target municipal administrator can disapprove this transfer request.');
            return;
        }
        setReviewDialog(closedReview);
        setTransferDialog(closedTransfer);
        setDisapproveDialog({ open: true, report, reason: '' });
    }, [user]);

    const confirmDisapproveTransfer = useCallback(async () => {
        const { report, reason } = disapproveDialog;
        const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
        if (!report?._id) return;
        if (!getIncidentCapabilities(user, report).canDisapproveTransfer) {
            toast.error('Only the target municipal administrator can disapprove this transfer request.');
            return;
        }
        if (trimmedReason.length < 10 || trimmedReason.length > 1000) {
            toast.error('Disapproval reason must be between 10 and 1000 characters.');
            return;
        }

        setDisapproveLoading(true);
        try {
            await submitTransferDecision(report, {
                decision: 'disapproved',
                reason: trimmedReason,
                successFallback: 'Transfer request disapproved',
                errorFallback: 'Failed to disapprove transfer request',
                onSuccess: () => setDisapproveDialog(closedDisapproveTransfer),
            });
        } finally {
            setDisapproveLoading(false);
        }
    }, [disapproveDialog, submitTransferDecision, user]);

    const cancelTransfer = useCallback(async (report) => {
        if (!getIncidentCapabilities(user, report).canCancelTransfer) {
            toast.error('Only the handling administrator can cancel this transfer request.');
            return;
        }
        await submitTransferDecision(report, {
            decision: 'cancelled',
            successFallback: 'Transfer request cancelled',
            errorFallback: 'Failed to cancel transfer request',
        });
    }, [submitTransferDecision, user]);

    const deleteReport = useCallback(async (report) => {
        if (!getIncidentCapabilities(user, report).canDelete) {
            toast.error('Only administrators can delete incident reports.');
            return;
        }
        if (!report?._id) return;
        if (!window.confirm('Are you sure you want to delete this report?')) return;

        setDeleteLoadingId(report?._id);
        try {
            await adminAPI.deleteReport(report?._id);
            removeReport(report?._id);
            closeDetails(report?._id);
            toast.success('Report deleted');
            await refreshReports({ silent: true, force: true });
        } catch (error) {
            toast.error(getApiError(error, 'Failed to delete report'));
        } finally {
            setDeleteLoadingId(null);
        }
    }, [closeDetails, refreshReports, removeReport, user]);

    const dismissReport = useCallback(async (report) => {
        if (!getIncidentCapabilities(user, report).canDismiss) {
            toast.error('Only the originating municipality can remove a transferred report from its queue.');
            return;
        }
        if (!report?._id) return;
        if (!window.confirm('Remove this transferred report from your queue? The owning municipality keeps full access.')) return;

        setDeleteLoadingId(report?._id);
        try {
            const response = await adminAPI.dismissReport(report?._id);
            removeReport(report?._id);
            closeDetails(report?._id);
            toast.success(response.data?.message || 'Report removed from your queue');
            await refreshReports({ silent: true, force: true });
        } catch (error) {
            toast.error(getApiError(error, 'Failed to remove report from queue'));
        } finally {
            setDeleteLoadingId(null);
        }
    }, [closeDetails, refreshReports, removeReport, user]);

    return {
        reviewDialog,
        setReviewDialog,
        closeReview: () => setReviewDialog(closedReview),
        confirmReview,
        reviewLoading,
        unitDialog,
        closeUnit: () => setUnitDialog({ open: false, report: null }),
        selectUnit,
        unverifiedConfirmDialog,
        closeUnverifiedConfirm: () => setUnverifiedConfirmDialog({ open: false, report: null }),
        confirmUnverifiedRespond,
        respondLoadingId,
        resolveDialog,
        setResolveDialog,
        closeResolve: () => setResolveDialog(closedResolve),
        confirmResolve,
        resolveLoading,
        transferDialog,
        setTransferDialog,
        closeTransfer: () => setTransferDialog(closedTransfer),
        confirmTransfer,
        transferLoading,
        disapproveDialog,
        setDisapproveDialog,
        closeDisapprove: () => setDisapproveDialog(closedDisapproveTransfer),
        confirmDisapproveTransfer,
        disapproveLoading,
        municipalities,
        transferDecisionLoadingId,
        deleteLoadingId,
        openReview,
        openRespond,
        openResolve,
        openTransfer,
        approveTransfer,
        disapproveTransfer,
        cancelTransfer,
        deleteReport,
        dismissReport,
    };
};

export default useIncidentActions;
