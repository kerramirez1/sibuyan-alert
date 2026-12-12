import { useEffect, useRef } from 'react';
import {
    HiOutlineBadgeCheck,
    HiOutlineX,
} from 'react-icons/hi';
import Modal from '../ui/Modal';
import ResponderUnitModal from '../ResponderUnitModal';
import toast from '../../utils/appToast';
import { validateEvidenceImageFile } from '../../utils/evidenceImage';

const DialogButton = ({ children, onClick, tone = 'neutral', disabled = false, loading = false }) => {
    const tones = {
        neutral: 'border-transparent bg-white text-gray-700 hover:bg-gray-50',
        success: 'border-transparent bg-emerald-700 text-white hover:bg-emerald-800',
        danger: 'border-transparent bg-red-700 text-white hover:bg-red-800',
        violet: 'border-transparent bg-violet-700 text-white hover:bg-violet-800',
    };

    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled || loading}
            className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border px-3 text-center text-sm font-semibold leading-tight focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50 ${tones[tone]}`}
        >
            {loading && <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />}
            {children}
        </button>
    );
};

const ReportPreview = ({ report }) => (
    <div className="mb-5 rounded-lg border border-gray-200 bg-gray-50 p-3">
        <p className="text-sm font-semibold text-gray-900">{report?.address || 'Incident report'}</p>
        <p className="mt-1 line-clamp-2 text-xs text-gray-600">{report?.description || 'No description provided'}</p>
    </div>
);

// Optional resolution photos for the Resolve dialog. Photos ride the same
// multipart resolve request and land in the report's `resolutionImages`
// field — separate from the reporter's evidence. Selection stays capped at
// the field's own 5-photo maximum.
const MAX_RESOLUTION_PHOTOS = 5;

const ResolutionPhotoPicker = ({ actions }) => {
    const { resolveDialog } = actions;
    const fileInputRef = useRef(null);
    const photos = Array.isArray(resolveDialog.resolutionPhotos) ? resolveDialog.resolutionPhotos : [];
    const existingCount = resolveDialog.report?.resolutionImages?.length || 0;
    const totalRemaining = Math.max(0, MAX_RESOLUTION_PHOTOS - existingCount);
    const addableSlots = Math.max(0, totalRemaining - photos.length);

    // Previews are object URLs created at selection time; revoke them when a
    // photo leaves the selection (removed, or the dialog closed and reset)
    // so they never leak.
    const previousPhotosRef = useRef([]);
    useEffect(() => {
        const currentIds = new Set(photos.map((photo) => photo.id));
        for (const photo of previousPhotosRef.current) {
            if (!currentIds.has(photo.id) && photo.preview) URL.revokeObjectURL(photo.preview);
        }
        previousPhotosRef.current = photos;
    }, [photos]);

    const handlePhotoChange = (event) => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length || addableSlots <= 0) return;
        const reportId = resolveDialog.report?._id || 'report';
        const valid = [];
        for (const file of files.slice(0, addableSlots)) {
            const validationError = validateEvidenceImageFile(file);
            if (validationError) {
                toast.error(`${file.name || 'File'} ${validationError}`);
            } else {
                // The photoId is minted once per selection and never
                // regenerated, so a retry after a failed resolve dedups
                // server-side instead of duplicating.
                valid.push({
                    id: `resolution-${reportId}-${Date.now()}-${valid.length}-${Math.random().toString(36).slice(2, 8)}`,
                    file,
                    preview: URL.createObjectURL(file),
                });
            }
        }
        if (!valid.length) return;
        actions.setResolveDialog((current) => ({
            ...current,
            resolutionPhotos: [...(Array.isArray(current.resolutionPhotos) ? current.resolutionPhotos : []), ...valid],
        }));
    };

    const removePhoto = (id) => {
        actions.setResolveDialog((current) => ({
            ...current,
            resolutionPhotos: (Array.isArray(current.resolutionPhotos) ? current.resolutionPhotos : []).filter((photo) => photo.id !== id),
        }));
    };

    return (
        <div className="mt-4">
            <span className="text-sm font-semibold text-gray-800">Resolution photos <span className="font-normal text-gray-500">(optional)</span></span>
            {totalRemaining > 0 ? (
                <>
                    <p className="mt-1 text-xs text-gray-500">
                        Attach up to {totalRemaining} photo{totalRemaining === 1 ? '' : 's'} proving the incident is resolved. They upload before the incident is closed.
                    </p>
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        aria-label="Add resolution photos"
                        onChange={handlePhotoChange}
                    />
                    <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={addableSlots <= 0 || actions.resolveLoading}
                        className="mt-2 inline-flex min-h-9 items-center rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        Add photos
                    </button>
                    {photos.length > 0 && (
                        <div className="mt-3 grid grid-cols-3 gap-2">
                            {photos.map((photo) => (
                                <div key={photo.id} className="relative">
                                    <img src={photo.preview} alt="Resolution photo preview" className="h-20 w-full rounded-lg border border-gray-200 object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => removePhoto(photo.id)}
                                        aria-label="Remove resolution photo"
                                        className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
                                    >
                                        <HiOutlineX className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </>
            ) : (
                <p className="mt-1 text-xs text-gray-500">This report already has the maximum of 5 resolution photos.</p>
            )}
        </div>
    );
};

const isWholeNumberInput = (raw) => {
    if (raw === undefined || raw === null) return false;
    const text = typeof raw === 'number' ? String(raw) : String(raw).trim();
    return text !== '' && /^\d+$/.test(text);
};

const IncidentActionDialogs = ({ actions, municipality }) => {
    const { resolveDialog } = actions;
    const unverifiedConfirmDialog = actions.unverifiedConfirmDialog || { open: false, report: null };
    const resolveCasualties = resolveDialog.casualties || { injured: '', fatalities: '', missing: '' };
    const casualtiesIncomplete = !isWholeNumberInput(resolveCasualties.injured)
        || !isWholeNumberInput(resolveCasualties.fatalities)
        || (
            resolveCasualties.missing !== ''
            && resolveCasualties.missing !== null
            && resolveCasualties.missing !== undefined
            && !isWholeNumberInput(resolveCasualties.missing)
        );
    const updateResolveCasualty = (field, value) => {
        actions.setResolveDialog((current) => ({
            ...current,
            casualties: {
                injured: '',
                fatalities: '',
                missing: '',
                ...current.casualties,
                [field]: value,
            },
        }));
    };

    return (
        <>
            <Modal
                isOpen={unverifiedConfirmDialog.open}
                onClose={actions.closeUnverifiedConfirm}
                title="Report not verified yet"
                size="md"
            >
                <ReportPreview report={unverifiedConfirmDialog.report} />
                <p className="mb-5 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
                    This report has not been verified by an admin yet. Respond anyway?
                </p>
                <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
                    <DialogButton onClick={actions.closeUnverifiedConfirm}>Cancel</DialogButton>
                    <DialogButton onClick={actions.confirmUnverifiedRespond} tone="success">
                        Respond anyway
                    </DialogButton>
                </div>
            </Modal>

            <Modal
                isOpen={resolveDialog.open}
                onClose={actions.closeResolve}
                title="Resolve incident"
                size="md"
            >
                <ReportPreview report={resolveDialog.report} />
                <p className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
                    Confirm that the response is complete. The reporter will be notified and the incident will be closed.
                </p>
                {resolveDialog.report?.possibleFatalitiesObserved === true && (
                    <p
                        role="alert"
                        className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-900"
                    >
                        Possible fatalities were reported at intake — confirm on scene and record the official counts below.
                    </p>
                )}
                <fieldset className="mb-4">
                    <legend className="text-sm font-semibold text-gray-800">
                        Official casualties <span className="font-normal text-gray-500">(responder-recorded)</span>
                    </legend>
                    <p className="mt-1 text-xs text-gray-500">
                        Injured and fatalities are required (enter 0 if none). Missing is optional.
                    </p>
                    <div className="mt-2.5 grid grid-cols-3 gap-2.5">
                        <div>
                            <label htmlFor="resolve-casualties-injured" className="block text-xs font-semibold text-gray-700">
                                Injured <span className="text-red-600">*</span>
                            </label>
                            <input
                                id="resolve-casualties-injured"
                                type="number"
                                inputMode="numeric"
                                min="0"
                                step="1"
                                required
                                value={resolveCasualties.injured}
                                onChange={(event) => updateResolveCasualty('injured', event.target.value)}
                                placeholder="0"
                                className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-2 text-center text-sm font-semibold tabular-nums focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
                            />
                        </div>
                        <div>
                            <label htmlFor="resolve-casualties-fatalities" className="block text-xs font-semibold text-gray-700">
                                Fatalities <span className="text-red-600">*</span>
                            </label>
                            <input
                                id="resolve-casualties-fatalities"
                                type="number"
                                inputMode="numeric"
                                min="0"
                                step="1"
                                required
                                value={resolveCasualties.fatalities}
                                onChange={(event) => updateResolveCasualty('fatalities', event.target.value)}
                                placeholder="0"
                                className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-2 text-center text-sm font-semibold tabular-nums focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
                            />
                        </div>
                        <div>
                            <label htmlFor="resolve-casualties-missing" className="block text-xs font-semibold text-gray-700">
                                Missing <span className="font-normal text-gray-500">(opt.)</span>
                            </label>
                            <input
                                id="resolve-casualties-missing"
                                type="number"
                                inputMode="numeric"
                                min="0"
                                step="1"
                                value={resolveCasualties.missing}
                                onChange={(event) => updateResolveCasualty('missing', event.target.value)}
                                placeholder="—"
                                className="mt-1 w-full rounded-lg border border-gray-300 px-2.5 py-2 text-center text-sm font-semibold tabular-nums focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
                            />
                        </div>
                    </div>
                </fieldset>
                <label className="block">
                    <span className="text-sm font-semibold text-gray-800">Resolution notes {resolveDialog.isFalseInformation
                        ? <span className="font-normal text-gray-500">(required)</span>
                        : <span className="font-normal text-gray-500">(optional)</span>}</span>
                    <textarea
                        value={resolveDialog.resolutionNotes}
                        onChange={(event) => actions.setResolveDialog((current) => ({ ...current, resolutionNotes: event.target.value }))}
                        rows={4}
                        className="mt-2 w-full resize-none rounded-lg border border-gray-300 p-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"
                        placeholder="Describe the response outcome"
                    />
                </label>
                <label className="mt-4 flex cursor-pointer items-start gap-2.5">
                    <input
                        type="checkbox"
                        checked={Boolean(resolveDialog.isFalseInformation)}
                        onChange={(event) => actions.setResolveDialog((current) => ({ ...current, isFalseInformation: event.target.checked }))}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 accent-gray-700"
                    />
                    <span>
                        <span className="block text-sm font-semibold text-gray-800">This report was false information</span>
                        <span className="mt-0.5 block text-xs text-gray-500">The report will still be recorded as resolved, but it will not be counted in analytics.</span>
                    </span>
                </label>
                <ResolutionPhotoPicker actions={actions} />
                <div className="mt-5 grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
                    <DialogButton onClick={actions.closeResolve}>Cancel</DialogButton>
                    <DialogButton
                        onClick={actions.confirmResolve}
                        tone="success"
                        loading={actions.resolveLoading}
                        disabled={
                            casualtiesIncomplete
                            || (Boolean(resolveDialog.isFalseInformation) && !(resolveDialog.resolutionNotes || '').trim())
                        }
                    >
                        <HiOutlineBadgeCheck className="h-4 w-4" aria-hidden="true" />
                        Confirm resolved
                    </DialogButton>
                </div>
            </Modal>

            <ResponderUnitModal
                isOpen={actions.unitDialog.open}
                onClose={actions.closeUnit}
                onSelect={actions.selectUnit}
                municipality={municipality || ''}
            />
        </>
    );
};

export default IncidentActionDialogs;
