/* Сканер DataMatrix с камеры телефона через встроенный BarcodeDetector (с понятным fallback). */
import * as React from 'react';
import { X } from 'lucide-react';
import { Alert, Button } from '@/components/ui';
import { useT } from '@/i18n';

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

export function CameraBarcodeScanner({ onScan, onClose }: { onScan: (code: string) => void; onClose: () => void }) {
  const t = useT();
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const [error, setError] = React.useState<string | null>(null);
  const lastRef = React.useRef<{ code: string; at: number }>({ code: '', at: 0 });

  React.useEffect(() => {
    const Detector = window.BarcodeDetector;
    if (!Detector) {
      setError(t('marking.scanQueue.cameraUnsupported'));
      return;
    }
    let stream: MediaStream | null = null;
    let rafId = 0;
    let stopped = false;
    const detector = new Detector({ formats: ['data_matrix', 'qr_code'] });

    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (stopped || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        const loop = async () => {
          if (stopped || !videoRef.current) return;
          try {
            const found = await detector.detect(videoRef.current);
            const raw = found[0]?.rawValue?.trim();
            const now = Date.now();
            if (raw && (raw !== lastRef.current.code || now - lastRef.current.at > 1800)) {
              lastRef.current = { code: raw, at: now };
              onScan(raw);
            }
          } catch {
            // кадр ещё не готов
          }
          rafId = requestAnimationFrame(() => void loop());
        };
        void loop();
      } catch (e) {
        setError(e instanceof Error ? e.message : t('marking.scanQueue.cameraError'));
      }
    };
    void start();

    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach(tr => tr.stop());
    };
  }, [onScan, t]);

  return (
    <div className="card col" style={{ gap: 10, padding: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{t('marking.scanQueue.cameraTitle')}</div>
        <Button variant="ghost" size="sm" onClick={onClose}>
          <X size={14} />
          {t('common.close')}
        </Button>
      </div>
      {error ? (
        <Alert tone="warn" title={error} />
      ) : (
        <div style={{ position: 'relative', borderRadius: 10, overflow: 'hidden', background: '#000' }}>
          <video ref={videoRef} playsInline muted style={{ width: '100%', maxHeight: 280, objectFit: 'cover', display: 'block' }} />
        </div>
      )}
    </div>
  );
}
