import { useEffect, useRef, useState } from 'react';
import { HiOutlineVideoCamera } from 'react-icons/hi';
import { checkVideo, trimVideo, UNSUPPORTED_TRIM, VIDEO_MAX_SECONDS, VIDEO_TYPES } from '../../utils/evidenceVideo';

const time = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const action = 'btn-outline min-h-11 justify-center text-sm';

const VideoPicker = ({ video, onChange, disabled }) => {
    const input = useRef(null);
    const player = useRef(null);
    const job = useRef(null);
    const [candidate, setCandidate] = useState(null);
    const [start, setStart] = useState(0);
    const [progress, setProgress] = useState(null);
    const [checking, setChecking] = useState(false);
    const [message, setMessage] = useState('');
    const [url, setUrl] = useState('');
    const file = candidate?.file || video?.file;
    const cutting = progress !== null;
    const end = start + VIDEO_MAX_SECONDS;

    useEffect(() => {
        if (!file) return undefined;
        const next = URL.createObjectURL(file);
        setUrl(next);
        return () => URL.revokeObjectURL(next);
    }, [file]);
    useEffect(() => () => job.current?.abort(), []);

    const reset = (notice = '') => {
        job.current?.abort();
        setProgress(null);
        setChecking(false);
        setCandidate(null);
        setStart(0);
        setMessage(notice);
        setUrl('');
        onChange(null);
    };

    const select = async event => {
        const picked = event.target.files?.[0];
        event.target.value = '';
        if (!picked) return;
        reset();
        const controller = new AbortController();
        job.current = controller;
        setChecking(true);
        try {
            const clip = await checkVideo(picked);
            if (controller.signal.aborted) return;
            if (clip.durationSeconds > VIDEO_MAX_SECONDS) {
                setCandidate(clip);
                if (!window.VideoEncoder || !window.VideoDecoder) setMessage(UNSUPPORTED_TRIM);
            } else onChange(clip);
        } catch (error) {
            if (!controller.signal.aborted) setMessage(error.message);
        } finally {
            if (!controller.signal.aborted) setChecking(false);
        }
    };

    const cut = async () => {
        player.current?.pause();
        const controller = new AbortController();
        job.current = controller;
        setProgress(0);
        try {
            const result = await trimVideo(candidate, start, controller.signal, value => {
                if (!controller.signal.aborted) setProgress(value);
            });
            if (controller.signal.aborted) return;
            setCandidate(null);
            setProgress(null);
            setUrl('');
            onChange(result);
        } catch {
            if (!controller.signal.aborted) reset('Could not cut this video on this device. Nothing attached. Choose a video of 30 seconds or less.');
        }
    };

    const seek = seconds => {
        if (!player.current) return;
        player.current.pause();
        player.current.currentTime = seconds;
    };

    return (
        <section className="mt-5 space-y-3 border-t border-[var(--border)] pt-4" aria-labelledby="video-heading">
            <h3 id="video-heading" className="flex items-center gap-2 text-sm font-semibold">
                <HiOutlineVideoCamera className="h-5 w-5" aria-hidden="true" />
                {candidate ? 'Trim video' : 'Private video (optional)'}
            </h3>
            <p className="text-xs leading-5 text-[var(--text-secondary)]">
                {candidate
                    ? 'Choose 30 seconds to keep. Only the cut clip will be attached. Submitting now sends the report without video.'
                    : 'One MP4, WebM or MOV up to 30 seconds and 20 MB. Only you and authorized staff can view it.'}
            </p>
            <input type="file" ref={input} hidden aria-label="Choose evidence video"
                accept={VIDEO_TYPES.join(',')} onChange={select} disabled={disabled || cutting} />
            {checking && <p role="status" className="text-sm">Checking video…</p>}
            {file && url && (
                <video key={url} ref={player} src={url} playsInline controls={!candidate} preload="metadata"
                    aria-label={candidate ? 'Selected segment' : 'Attached video'}
                    className="max-h-60 w-full rounded-lg bg-black"
                    onTimeUpdate={({ currentTarget }) => {
                        if (candidate && currentTarget.currentTime >= end) currentTarget.pause();
                    }}
                    onError={() => setMessage(candidate ? UNSUPPORTED_TRIM : 'Preview unavailable on this device. The video is attached.')}
                />
            )}
            {candidate ? (
                <>
                    <div className="flex justify-between text-xs font-semibold tabular-nums">
                        <label htmlFor="clip-start">Clip start</label>
                        <output htmlFor="clip-start">{time(start)} – {time(end)}</output>
                    </div>
                    <input type="range" id="clip-start" min="0" step="any" max={candidate.durationSeconds - VIDEO_MAX_SECONDS}
                        className="block h-8 w-full accent-neutral-600" value={start} disabled={cutting || disabled}
                        aria-valuetext={`${time(start)} to ${time(end)}`}
                        onChange={event => {
                            const seconds = Number(event.target.value);
                            setStart(seconds);
                            seek(seconds);
                        }} />
                    {cutting ? (
                        <div className="space-y-2">
                            <p role="status" className="text-sm">Cutting on this device… {progress}%</p>
                            <progress className="w-full accent-neutral-600" max="100" value={progress} aria-label="Cutting video" />
                            <button type="button" className={action} onClick={() => reset('Trim cancelled. No video attached.')}>Cancel trim</button>
                        </div>
                    ) : (
                        <div className="flex flex-wrap gap-2">
                            <button type="button" className={action} disabled={disabled || !url} onClick={() => {
                                seek(start);
                                player.current?.play()?.catch(() => setMessage(UNSUPPORTED_TRIM));
                            }}>Preview clip</button>
                            <button type="button" disabled={disabled || Boolean(message)}
                                className="min-h-11 rounded-lg bg-neutral-900 px-4 text-sm font-semibold text-white disabled:opacity-50 dark:bg-white dark:text-black"
                                onClick={cut}>Cut and attach</button>
                            <button type="button" className={action} onClick={() => reset('No video attached.')}>Do not attach</button>
                        </div>
                    )}
                </>
            ) : (
                <>
                    {video && <p role="status" className="text-xs">Video attached · {time(Math.ceil(video.durationSeconds))} · {(video.file.size / 1048576).toFixed(1)} MB</p>}
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className={action} disabled={disabled || checking} onClick={() => input.current?.click()}>
                            {video ? 'Replace video' : 'Choose video'}
                        </button>
                        {video && <button type="button" className={action} disabled={disabled} onClick={() => reset()}>Remove video</button>}
                    </div>
                </>
            )}
            {message && <p role="status" className="text-sm text-[var(--text-secondary)]">{message}</p>}
        </section>
    );
};

export default VideoPicker;
