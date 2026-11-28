/* Встроенный просмотрщик DOCX на docx-preview с ленивым импортом, масштабом и переключением на текст */
import * as React from 'react';
import { CircleAlert, Download, FileText, Loader2, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, EmptyState, IconButton } from '@/components/ui';

export interface KbDocxViewerProps {
  fileUrl: string;
  downloadUrl: string;
  plainText: string;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 2;
const STEP = 0.1;

export function KbDocxViewer({ fileUrl, downloadUrl, plainText }: KbDocxViewerProps) {
  const [mode, setMode] = React.useState<'preview' | 'text'>('preview');
  const [scale, setScale] = React.useState(1);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    let active = true;
    const container = containerRef.current;
    if (!container) return;
    container.innerHTML = '';
    setLoading(true);
    setError(null);

    void (async () => {
      const res = await fetch(fileUrl, { credentials: 'include' });
      if (!res.ok) throw new Error(`Ошибка загрузки файла (${res.status})`);
      const buf = await res.arrayBuffer();
      if (!active) return;
      const { renderAsync } = await import('docx-preview');
      if (!active || !containerRef.current) return;
      await renderAsync(buf, containerRef.current, undefined, {
        inWrapper: true,
        ignoreWidth: false,
        breakPages: true,
      });
      if (active) setLoading(false);
    })().catch(err => {
      if (!active) return;
      setError(err instanceof Error ? err.message : 'Не удалось отобразить DOCX');
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [fileUrl]);

  const adjustScale = (delta: number) => {
    setScale(s => Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round((s + delta) * 10) / 10)));
  };

  return (
    <div className="kb-doc-wrap">
      <div className="kb-pdf-bar">
        <div className="row" style={{ gap: 4 }}>
          <Button variant={mode === 'preview' ? 'primary' : 'ghost'} size="sm" onClick={() => setMode('preview')}>
            Просмотр
          </Button>
          <Button variant={mode === 'text' ? 'primary' : 'ghost'} size="sm" onClick={() => setMode('text')}>
            <FileText size={13} />
            Текст
          </Button>
        </div>

        {mode === 'preview' && (
          <div className="row" style={{ gap: 4 }}>
            <IconButton size="sm" label="Уменьшить" disabled={loading || !!error || scale <= MIN_SCALE} onClick={() => adjustScale(-STEP)}>
              <ZoomOut size={15} />
            </IconButton>
            <span className="kb-pdf-zoom-label">{Math.round(scale * 100)}%</span>
            <IconButton size="sm" label="Увеличить" disabled={loading || !!error || scale >= MAX_SCALE} onClick={() => adjustScale(STEP)}>
              <ZoomIn size={15} />
            </IconButton>
            <Button variant="ghost" size="sm" disabled={loading || !!error || scale === 1} onClick={() => setScale(1)}>
              100%
            </Button>
          </div>
        )}

        <Button asChild variant="secondary" size="sm">
          <a href={downloadUrl} download>
            <Download size={14} />
            Скачать
          </a>
        </Button>
      </div>

      {mode === 'text' ? (
        <div className="kb-doc-text-stage">
          <div className="kb-extracted-text" style={{ maxHeight: 'none' }}>
            {plainText || 'Текст документа пока не извлечён.'}
          </div>
        </div>
      ) : (
        <div className="kb-docx-stage">
          {loading && (
            <div className="kb-pdf-status">
              <Loader2 size={20} className="animate-spin" />
              <span>Загрузка DOCX...</span>
            </div>
          )}
          {error && !loading && (
            <EmptyState
              icon={<CircleAlert size={20} />}
              error
              title="Не удалось открыть DOCX"
              action={
                <Button asChild variant="primary" size="sm">
                  <a href={downloadUrl} download>
                    <Download size={14} />
                    Скачать
                  </a>
                </Button>
              }
            >
              {error}
            </EmptyState>
          )}
          <div
            ref={containerRef}
            className="kb-docx-host"
            hidden={loading || !!error}
            style={{ transform: `scale(${scale})`, transformOrigin: 'top center' }}
          />
        </div>
      )}
    </div>
  );
}
