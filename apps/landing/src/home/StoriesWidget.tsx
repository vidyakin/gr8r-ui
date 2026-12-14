import * as React from 'react';
import { X } from 'lucide-react';
import type { Locale } from '../i18n';
import { STORIES, STORIES_COPY } from './stories-data';
import { StoriesLightbox } from './StoriesLightbox';
import './stories-widget.css';

interface Props {
  locale?: Locale;
}

const DECK_DURATION_MS = 5000;

export default function StoriesWidget({ locale = 'ru' }: Props) {
  const copy = STORIES_COPY[locale];
  const [index, setIndex] = React.useState(0);
  const [open, setOpen] = React.useState(false);
  const [minimized, setMinimized] = React.useState(false);
  const [hover, setHover] = React.useState(false);
  const [tabHidden, setTabHidden] = React.useState(false);
  const [reducedMotion, setReducedMotion] = React.useState(false);

  const storySrc = React.useCallback(
    (file: string) => `${import.meta.env.BASE_URL}stories/${file}`,
    [],
  );

  React.useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onMq = () => setReducedMotion(mq.matches);
    const onVis = () => setTabHidden(document.hidden);
    mq.addEventListener('change', onMq);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      mq.removeEventListener('change', onMq);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const total = STORIES.length;
  const current = STORIES[index]!;
  const next1 = STORIES[(index + 1) % total]!;
  const next2 = STORIES[(index + 2) % total]!;
  const paused = open || minimized || hover || tabHidden || reducedMotion;

  const advance = React.useCallback(() => {
    setIndex(i => (i + 1) % total);
  }, [total]);

  return (
    <>
      <aside className="hs-dock" aria-label={copy.label}>
        {minimized ? (
          <button
            type="button"
            className="hs-pill"
            onClick={() => { setMinimized(false); setOpen(true); }}
          >
            <span className="hs-pill-dot" aria-hidden="true" />
            {copy.label} · {total}
          </button>
        ) : (
          <div
            className={`hs-deck-wrap${paused ? ' hs-paused' : ''}`}
            style={{ '--hs-dur': `${DECK_DURATION_MS}ms` } as React.CSSProperties}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
          >
            <button
              type="button"
              className="hs-hide"
              aria-label={copy.hideAria}
              onClick={() => setMinimized(true)}
            >
              <X size={12} />
            </button>

            <button
              type="button"
              className="hs-deck-btn"
              aria-label={`${copy.openAria}: ${current.title}`}
              onClick={() => setOpen(true)}
            >
              <span className="hs-card-back hs-card-back-2" aria-hidden="true">
                <img src={storySrc(next2.file)} alt="" loading="lazy" decoding="async" />
              </span>
              <span className="hs-card-back hs-card-back-1" aria-hidden="true">
                <img src={storySrc(next1.file)} alt="" loading="lazy" decoding="async" />
              </span>

              <span className="hs-card-top">
                <span className="hs-bars" aria-hidden="true">
                  {STORIES.map((s, i) => (
                    <span key={s.id} className={`hs-bar${i < index ? ' done' : i === index ? ' active' : ''}`}>
                      <span
                        key={i === index ? `${s.id}-${index}` : s.id}
                        className="hs-bar-fill"
                        onAnimationEnd={i === index ? advance : undefined}
                      />
                    </span>
                  ))}
                </span>

                <img
                  key={current.id}
                  className="hs-card-img"
                  src={storySrc(current.file)}
                  alt={current.title}
                  decoding="async"
                />

                <span className="hs-deck-foot">
                  <span>{copy.label}</span>
                  <span className="hs-deck-count">{index + 1}/{total}</span>
                </span>
              </span>
            </button>
          </div>
        )}
      </aside>

      {open && (
        <StoriesLightbox
          index={index}
          locale={locale}
          storySrc={storySrc}
          onIndexChange={setIndex}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
