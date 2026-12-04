/* Встроенный просмотрщик PDF на pdfjs-dist: пагинация, масштаб (в т.ч. «По ширине»), поворот и HiDPI canvas */
import * as React from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ChevronLeft, ChevronRight, CircleAlert, Download, ExternalLink, Loader2, Maximize2, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, EmptyState, IconButton } from '@/components/ui';

// Версия в query сбрасывает закэшированный immutable-ответ со старым MIME application/octet-stream
GlobalWorkerOptions.workerSrc = `${workerUrl}${workerUrl.includes('?') ? '&' : '?'}v=2`;

const assets = import.meta.glob<string>(
  '../../../node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm}',
  { eager: true, query: '?url&no-inline', import: 'default' },
);
const assetFolders = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };

class PdfAssets {
  async fetch({ kind, filename }: { kind: keyof typeof assetFolders; filename: string }) {
    const url = assets[`../../../node_modules/pdfjs-dist/${assetFolders[kind]}/${filename}`];
    if (!url) throw new Error('Unknown PDF.js resource');
    const response = await fetch(url);
    if (!response.ok) throw new Error('Could not load a PDF.js resource');
    return new Uint8Array(await response.arrayBuffer());
  }
}

export interface KbPdfViewerProps {
  fileUrl: string;
  downloadUrl: string;
  title: string;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const ZOOM_STEP = 0.2;
const clampScale = (v: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(v * 100) / 100));

export function KbPdfViewer({ fileUrl, downloadUrl, title }: KbPdfViewerProps) {
  const [pdf, setPdf] = React.useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = React.useState(1);
  const [pageInput, setPageInput] = React.useState('1');
  const [scaleMode, setScaleMode] = React.useState<'fit' | 'custom'>('fit');
  const [customScale, setCustomScale] = React.useState(1);
  const [fitScale, setFitScale] = React.useState(1);
  const [rotation, setRotation] = React.useState<0 | 90 | 180 | 270>(0);
  const [containerWidth, setContainerWidth] = React.useState(0);
  const [loadingDoc, setLoadingDoc] = React.useState(true);
  const [rendering, setRendering] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);

  React.useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  React.useEffect(() => {
    let active = true;
    setLoadingDoc(true);
    setError(null);
    setPdf(null);
    setPage(1);
    setPageInput('1');

    const task = getDocument({
      url: fileUrl,
      withCredentials: true,
      useWorkerFetch: false,
      BinaryDataFactory: PdfAssets,
      enableXfa: false,
    });

    void task.promise
      .then(doc => {
        if (!active) return;
        setPdf(doc);
        setLoadingDoc(false);
      })
      .catch(err => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Не удалось загрузить PDF');
        setLoadingDoc(false);
      });

    return () => {
      active = false;
      void task.destroy().catch(() => {});
    };
  }, [fileUrl]);

  const numPages = pdf?.numPages ?? 0;

  const goToPage = React.useCallback(
    (next: number) => {
      if (!numPages) return;
      const clamped = Math.min(numPages, Math.max(1, Math.trunc(next) || 1));
      setPage(clamped);
      setPageInput(String(clamped));
    },
    [numPages],
  );

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement | null)?.isContentEditable) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToPage(page - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToPage(page + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goToPage, page]);

  React.useEffect(() => {
    if (!pdf || !canvasRef.current) return;
    const canvas = canvasRef.current;
    let active = true;
    let task: RenderTask | undefined;
    setRendering(true);

    void (async () => {
      const pdfPage = await pdf.getPage(page);
      if (!active) return;
      const base = pdfPage.getViewport({ scale: 1, rotation });
      const availableW = Math.max(240, (containerWidth || 800) - 48);
      const computedFit = clampScale(availableW / base.width);
      setFitScale(computedFit);
      const effectiveScale = scaleMode === 'fit' ? computedFit : customScale;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = pdfPage.getViewport({ scale: effectiveScale, rotation });
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      const renderViewport = pdfPage.getViewport({ scale: effectiveScale * dpr, rotation });
      task = pdfPage.render({ canvas, viewport: renderViewport });
      await task.promise;
      if (active) setRendering(false);
    })().catch(err => {
      if (!active) return;
      if ((err as { name?: string } | null)?.name === 'RenderingCancelledException') return;
      setError(err instanceof Error ? err.message : 'Ошибка отображения страницы PDF');
      setRendering(false);
    });

    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, page, rotation, scaleMode, customScale, containerWidth]);

  const activeScale = scaleMode === 'fit' ? fitScale : customScale;

  const zoomBy = (delta: number) => {
    setScaleMode('custom');
    setCustomScale(clampScale(activeScale + delta));
  };

  return (
    <div className="kb-pdf-wrap" aria-label={title}>
      <div className="kb-pdf-bar">
        <div className="row" style={{ gap: 4 }}>
          <IconButton size="sm" label="Предыдущая страница" shortcut="←" disabled={!pdf || page <= 1} onClick={() => goToPage(page - 1)}>
            <ChevronLeft size={15} />
          </IconButton>
          <input
            type="number"
            min={1}
            max={numPages || 1}
            value={pageInput}
            disabled={!pdf}
            aria-label="Номер страницы"
            className="input kb-pdf-page-input"
            onChange={e => setPageInput(e.target.value)}
            onBlur={() => goToPage(Number(pageInput))}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                goToPage(Number(pageInput));
              }
            }}
          />
          <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-3)', marginRight: 2 }}>/ {numPages || '…'}</span>
          <IconButton size="sm" label="Следующая страница" shortcut="→" disabled={!pdf || page >= numPages} onClick={() => goToPage(page + 1)}>
            <ChevronRight size={15} />
          </IconButton>
        </div>

        <div className="row" style={{ gap: 4 }}>
          <IconButton size="sm" label="Уменьшить" disabled={!pdf || activeScale <= MIN_SCALE} onClick={() => zoomBy(-ZOOM_STEP)}>
            <ZoomOut size={15} />
          </IconButton>
          <span className="kb-pdf-zoom-label">{Math.round(activeScale * 100)}%</span>
          <IconButton size="sm" label="Увеличить" disabled={!pdf || activeScale >= MAX_SCALE} onClick={() => zoomBy(ZOOM_STEP)}>
            <ZoomIn size={15} />
          </IconButton>
          <Button
            variant={scaleMode === 'fit' ? 'primary' : 'ghost'}
            size="sm"
            disabled={!pdf}
            onClick={() => setScaleMode('fit')}
            title="По ширине области просмотра"
          >
            <Maximize2 size={13} />
            По ширине
          </Button>
          <IconButton size="sm" label="Повернуть на 90°" disabled={!pdf} onClick={() => setRotation(r => ((r + 90) % 360) as 0 | 90 | 180 | 270)}>
            <RotateCw size={15} />
          </IconButton>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <Button asChild variant="secondary" size="sm">
            <a href={fileUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} />
              Открыть в новой вкладке
            </a>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <a href={downloadUrl} download>
              <Download size={14} />
              Скачать
            </a>
          </Button>
        </div>
      </div>

      <div ref={stageRef} className="kb-pdf-stage">
        {loadingDoc && (
          <div className="kb-pdf-status">
            <Loader2 size={20} className="animate-spin" />
            <span>Загрузка PDF...</span>
          </div>
        )}
        {error && !loadingDoc && (
          <EmptyState icon={<CircleAlert size={20} />} error title="Не удалось открыть PDF">
            {error}
          </EmptyState>
        )}
        {!loadingDoc && !error && (
          <div className="kb-pdf-canvas-wrap">
            {rendering && (
              <div className="kb-pdf-rendering" aria-label="Рендеринг страницы">
                <Loader2 size={16} className="animate-spin" />
              </div>
            )}
            <canvas ref={canvasRef} className="kb-pdf-canvas" />
          </div>
        )}
      </div>
    </div>
  );
}
