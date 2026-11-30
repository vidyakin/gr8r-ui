import * as React from 'react';
import { Download, Pause, Play } from 'lucide-react';
import './audio-player.css';

const SPEEDS = [1, 1.5, 2] as const;
const PLAY_EVENT = 'erp-audio-play';

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export interface AudioPlayerProps {
  src: string;
  variant?: 'default' | 'compact';
  durationHint?: number | null;
  downloadName?: string;
  autoPlay?: boolean;
  ariaLabel?: string;
  className?: string;
  onError?: () => void;
}

export function AudioPlayer({
  src,
  variant = 'default',
  durationHint,
  downloadName,
  autoPlay = false,
  ariaLabel,
  className,
  onError,
}: AudioPlayerProps) {
  const audioRef = React.useRef<HTMLAudioElement>(null);
  const trackRef = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const [playing, setPlaying] = React.useState(false);
  const [current, setCurrent] = React.useState(0);
  const [duration, setDuration] = React.useState<number>(durationHint && durationHint > 0 ? durationHint : 0);
  const [speedIdx, setSpeedIdx] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);

  React.useEffect(() => {
    if (durationHint && durationHint > 0 && duration === 0) setDuration(durationHint);
  }, [durationHint, duration]);

  // Ставим на паузу, если пользователь запустил другой плеер на странице
  React.useEffect(() => {
    const onOtherPlay = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== id && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    window.addEventListener(PLAY_EVENT, onOtherPlay);
    return () => window.removeEventListener(PLAY_EVENT, onOtherPlay);
  }, [id]);

  React.useEffect(() => {
    const el = audioRef.current;
    if (!el || !autoPlay) return;
    window.dispatchEvent(new CustomEvent(PLAY_EVENT, { detail: id }));
    void el.play().catch(() => {});
  }, [autoPlay, src, id]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      window.dispatchEvent(new CustomEvent(PLAY_EVENT, { detail: id }));
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const cycleSpeed = () => {
    const next = (speedIdx + 1) % SPEEDS.length;
    setSpeedIdx(next);
    if (audioRef.current) audioRef.current.playbackRate = SPEEDS[next];
  };

  const seekAtClientX = (clientX: number) => {
    const el = audioRef.current;
    const track = trackRef.current;
    if (!el || !track) return;
    const total = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
    if (total <= 0) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const target = ratio * total;
    setCurrent(target);
    if (Number.isFinite(el.duration) && el.duration > 0) el.currentTime = target;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    seekAtClientX(e.clientX);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging) seekAtClientX(e.clientX);
  };
  const onPointerUp = () => setDragging(false);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = audioRef.current;
    if (!el || duration <= 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const delta = e.key === 'ArrowRight' ? 5 : -5;
      const next = Math.min(duration, Math.max(0, current + delta));
      setCurrent(next);
      if (Number.isFinite(el.duration) && el.duration > 0) el.currentTime = next;
    } else if (e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  };

  const pct = duration > 0 ? Math.min(100, Math.max(0, (current / duration) * 100)) : 0;
  const remaining = Math.max(0, duration - current);
  const isCompact = variant === 'compact';
  const iconSize = isCompact ? 11 : 14;

  return (
    <div className={`erp-audio${isCompact ? ' erp-audio--compact' : ''}${className ? ` ${className}` : ''}`} role="group" aria-label={ariaLabel}>
      <audio
        ref={audioRef}
        src={src}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setCurrent(0); }}
        onLoadedMetadata={e => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
          e.currentTarget.playbackRate = SPEEDS[speedIdx];
        }}
        onTimeUpdate={e => { if (!dragging) setCurrent(e.currentTarget.currentTime); }}
        onError={onError}
      />
      <button type="button" className="erp-audio-play" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
        {playing ? <Pause size={iconSize} fill="currentColor" strokeWidth={0} /> : <Play size={iconSize} fill="currentColor" strokeWidth={0} style={{ marginLeft: 1 }} />}
      </button>
      <span className="erp-audio-time">{fmtSec(current)}</span>
      <div
        ref={trackRef}
        className="erp-audio-track"
        role="slider"
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={Math.floor(duration)}
        aria-valuenow={Math.floor(current)}
        aria-label={ariaLabel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <div className="erp-audio-rail">
          <div className="erp-audio-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <span className="erp-audio-time erp-audio-time--rem">-{fmtSec(remaining)}</span>
      <button type="button" className="erp-audio-rate" onClick={cycleSpeed} title="Playback speed">
        {SPEEDS[speedIdx]}×
      </button>
      <a className="erp-audio-dl" href={src} download={downloadName ?? ''} aria-label="Download" title="Download">
        <Download size={isCompact ? 14 : 15} />
      </a>
    </div>
  );
}
