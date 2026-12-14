import * as React from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react';
import type { Locale } from '../i18n';
import { STORIES, STORIES_COPY } from './stories-data';

interface Props {
  index: number;
  locale: Locale;
  storySrc: (file: string) => string;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}

const LIGHTBOX_DURATION_MS = 6500;

export function StoriesLightbox({ index, locale, storySrc, onIndexChange, onClose }: Props) {
  const copy = STORIES_COPY[locale];
  const [paused, setPaused] = React.useState(false);
  const total = STORIES.length;
  const current = STORIES[index]!;

  const goPrev = React.useCallback(() => {
    onIndexChange((index - 1 + total) % total);
  }, [index, total, onIndexChange]);

  const goNext = React.useCallback(() => {
    onIndexChange((index + 1) % total);
  }, [index, total, onIndexChange]);

  // Блокируем скролл фона и вешаем горячие клавиши
  React.useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); goNext(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); goPrev(); }
      else if (e.key === ' ') { e.preventDefault(); setPaused(p => !p); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [goNext, goPrev, onClose]);

  // Предзагрузка соседних карточек для мгновенного переключения
  React.useEffect(() => {
    const preload = [STORIES[(index + 1) % total], STORIES[(index - 1 + total) % total]];
    for (const item of preload) {
      if (!item) continue;
      const img = new Image();
      img.src = storySrc(item.file);
    }
  }, [index, total, storySrc]);

  return (
    <div
      className={`hs-lb${paused ? ' hs-paused' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={copy.label}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="hs-lb-stage">
        <button type="button" className="hs-nav" aria-label={copy.prevAria} onClick={goPrev}>
          <ChevronLeft size={24} />
        </button>

        <div
          className="hs-lb-frame"
          style={{ '--hs-dur': `${LIGHTBOX_DURATION_MS}ms` } as React.CSSProperties}
        >
          <div className="hs-bars" aria-hidden="true">
            {STORIES.map((s, i) => (
              <div key={s.id} className={`hs-bar${i < index ? ' done' : i === index ? ' active' : ''}`}>
                <span
                  key={i === index ? `${s.id}-${index}` : s.id}
                  className="hs-bar-fill"
                  onAnimationEnd={i === index ? goNext : undefined}
                />
              </div>
            ))}
          </div>

          <div className="hs-lb-head">
            <span className="hs-lb-meta">{index + 1} / {total}</span>
            <div className="hs-lb-actions">
              <button
                type="button"
                className="hs-lb-ic"
                aria-label={paused ? copy.playAria : copy.pauseAria}
                onClick={() => setPaused(p => !p)}
              >
                {paused ? <Play size={15} /> : <Pause size={15} />}
              </button>
              <button type="button" className="hs-lb-ic" aria-label={copy.closeAria} onClick={onClose}>
                <X size={16} />
              </button>
            </div>
          </div>

          <img key={current.id} className="hs-card-img" src={storySrc(current.file)} alt={current.title} />

          <div className="hs-lb-tap">
            <button type="button" aria-label={copy.prevAria} onClick={goPrev} />
            <button type="button" aria-label={copy.nextAria} onClick={goNext} />
          </div>
        </div>

        <button type="button" className="hs-nav" aria-label={copy.nextAria} onClick={goNext}>
          <ChevronRight size={24} />
        </button>
      </div>
    </div>
  );
}
