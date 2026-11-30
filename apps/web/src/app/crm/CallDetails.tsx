import * as React from 'react';
import { useIsMutating } from '@tanstack/react-query';
import { AudioLines, PhoneCall } from 'lucide-react';
import { telephonyClickToCallSchema, type CallStatus, type TelephonyCallDetails, type TelephonyClickToCallInput } from '@erp/shared';
import { AudioPlayer, Badge, Button, IconButton } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { useCanWrite } from '../meta/custom-fields';
import { useWsId } from '../meta/data';
import { useSectionAccess } from '../positions/access';
import { fetchCallRecording, recordingUrl, telephonyKey, useCallDetails, useClickToCall, useTranscribeCall } from './telephony-data';

const STATUS_TONE = { ringing: 'accent', answered: 'green', missed: 'red', failed: 'red', busy: 'amber' } as const;

export function CallStatusBadge({ status }: { status: CallStatus }) {
  const t = useT();
  return <Badge dot tone={STATUS_TONE[status]}>{t(`telephony.status.${status}`)}</Badge>;
}

export function formatCallDuration(seconds: number | null) {
  if (seconds == null) return '—';
  return `${fmtNumber(Math.floor(seconds / 60), { useGrouping: false })}:${fmtNumber(seconds % 60, { minimumIntegerDigits: 2 })}`;
}

function CallRecording({ id, compact, durationHint }: { id: string; compact?: boolean; durationHint?: number | null }) {
  const t = useT();
  const ws = useWsId();
  const [fallback, setFallback] = React.useState(false);
  const [blobUrl, setBlobUrl] = React.useState<string>();
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!fallback) return;
    // Native audio requests cannot set X-Workspace-Id. Retry once with the workspace header.
    const controller = new AbortController();
    let source: string | undefined;
    setBlobUrl(undefined);
    void fetchCallRecording(ws, id, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      source = URL.createObjectURL(blob);
      setBlobUrl(source);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (source) URL.revokeObjectURL(source);
    };
  }, [fallback, ws, id]);

  if (failed) return (
    <div role="status" className="flex flex-wrap items-center gap-2">
      <span>{t('telephony.recording.playFailed')}</span>
      <Button size="sm" variant="ghost" onClick={() => {
        setBlobUrl(undefined);
        setFallback(false);
        setFailed(false);
      }}>{t('common.retry')}</Button>
    </div>
  );
  if (fallback && !blobUrl) return <span className="muted" role="status">{t('common.loading')}</span>;
  return (
    <AudioPlayer
      variant={compact ? 'compact' : 'default'}
      src={blobUrl ?? recordingUrl(ws, id)}
      durationHint={durationHint}
      downloadName={`call-${id}.mp3`}
      autoPlay={!!blobUrl}
      ariaLabel={t('telephony.recording.label')}
      onError={() => (blobUrl ? setFailed(true) : setFallback(true))}
    />
  );
}

export function CallDetails({ call, activity = false }: { call: TelephonyCallDetails; activity?: boolean }) {
  const t = useT();
  const canWrite = useCanWrite();
  const ws = useWsId();
  const transcribe = useTranscribeCall();
  const submitting = useIsMutating({ mutationKey: telephonyKey(ws, 'transcribe'), predicate: m => m.state.variables === call.id }) > 0;
  const { recordingStatus } = call;
  const ready = recordingStatus === 'ready';
  const pending = call.transcriptStatus === 'pending';
  const failed = call.transcriptStatus === 'failed';
  const [expanded, setExpanded] = React.useState(false);
  const needsText = (call.transcriptStatus === 'ready' && call.transcript == null) || (call.aiSummaryStatus === 'ready' && call.aiSummary == null);
  const text = useCallDetails(call.id, expanded && needsText);
  const transcript = call.transcript ?? text.data?.transcript;
  const summary = call.aiSummary ?? text.data?.aiSummary;
  const canTranscribe = ready && canWrite && !pending && call.transcriptStatus !== 'ready';
  const summaryState = call.aiSummaryStatus === 'pending' ? t('telephony.transcription.summaryPending') : call.aiSummaryStatus === 'failed' ? t('telephony.transcription.summaryFailed') : null;
  const transcriptState = pending ? t('telephony.transcription.pending') : failed ? t('telephony.transcription.failed') : null;
  return (
    <div className="grid min-w-0 gap-2" style={activity ? undefined : { padding: '6px 4px' }}>
      {activity && (
        <div className="flex flex-wrap items-center gap-2">
          <CallStatusBadge status={call.status} />
          {(call.durationSec ?? call.talkSec) != null && <span className="muted">{t('telephony.transcription.duration', { duration: formatCallDuration(call.durationSec ?? call.talkSec) })}</span>}
        </div>
      )}
      {ready ? <CallRecording id={call.id} compact={!activity} durationHint={call.talkSec || call.durationSec} /> : <span className="muted">{t(`telephony.recording.${recordingStatus}`)}</span>}
      {(transcriptState || summaryState || canTranscribe) && (
        <div className="flex flex-wrap items-center gap-2">
          {canTranscribe && (
            <Button size="sm" loading={submitting} onClick={() => transcribe.mutate(call.id)}>
              <AudioLines size={14} />{t(failed ? 'telephony.transcription.retry' : 'telephony.transcription.start')}
            </Button>
          )}
          {transcriptState && <span className="muted" role="status">{transcriptState}</span>}
          {summaryState && <span className="muted" role="status">{summaryState}</span>}
        </div>
      )}
      {(transcript || summary || needsText) && (
        <details onToggle={event => setExpanded(event.currentTarget.open)}>
          <summary className="cursor-pointer">{t('telephony.transcription.details')}</summary>
          {needsText && text.isPending && <span className="muted" role="status">{t('common.loading')}</span>}
          {needsText && text.isError && (
            <Button size="sm" onClick={() => void text.refetch()}>{t('common.retry')}</Button>
          )}
          {summary && <div className="mt-2">
            <strong>{t('telephony.transcription.summary')}</strong>
            <p className="whitespace-pre-wrap break-words">{summary}</p>
          </div>}
          {transcript && <div className="mt-2">
            <strong>{t('telephony.transcription.transcript')}</strong>
            <p className="whitespace-pre-wrap break-words">{transcript}</p>
          </div>}
        </details>
      )}
    </div>
  );
}

export function ClickToCallButton({ phone, ...record }: TelephonyClickToCallInput) {
  const t = useT();
  const canWrite = useCanWrite();
  const access = useSectionAccess();
  const dial = useClickToCall();
  const input = telephonyClickToCallSchema.safeParse({ phone, ...record });
  if (!input.success || !canWrite || !access.id('crmCalls')) return null;
  return (
    <IconButton size="sm" label={t('telephony.dial.action')} disabled={dial.isPending} aria-busy={dial.isPending || undefined} onClick={() => dial.mutate(input.data)}>
      <PhoneCall size={15} />
    </IconButton>
  );
}
