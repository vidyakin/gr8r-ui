import * as React from 'react';
import { useNavigate } from 'react-router';
import { PhoneIncoming } from 'lucide-react';
import { toast } from '@/components/ui';
import { useT } from '@/i18n';
import { useWorkspace } from '../data/store';
import { useWsId } from '../meta/data';
import { useSectionAccess } from '../positions/access';
import { SECTIONS } from '../routes';
import { fetchCallDetails } from './telephony-data';
import { TELEPHONY_EVENT, type WorkspaceTelephonyEvent } from './telephony-events';
import { ringingRecords } from './telephony-links';

export function IncomingCallBanner() {
  const t = useT();
  const ws = useWsId();
  const { data: { me } } = useWorkspace();
  const access = useSectionAccess();
  const navigate = useNavigate();
  const toastId = `incoming-call:${ws}`;
  const visible = React.useRef<string | null>(null);
  const onCall = React.useEffectEvent(async (event: Event) => {
    const message = (event as CustomEvent<WorkspaceTelephonyEvent>).detail;
    if (message.workspaceId !== ws) return;
    if (message.type === 'telephony.updated') {
      const id = visible.current;
      if (!id || (id !== message.callId && !message.coalesced)) return;
      // Outbox updates can carry only the record ID or fold updates for several calls.
      const reportedStatus = id === message.callId ? message.status : undefined;
      const status = reportedStatus ?? (await fetchCallDetails(ws, id).catch(() => null))?.status;
      if (id === visible.current && status && status !== 'ringing') {
        visible.current = null;
        toast.dismiss(toastId);
      }
      return;
    }
    const { call } = message;
    if (!access.id('crmCalls') || (call.memberId !== null && call.memberId !== me)) return;
    if (call.callId === visible.current) return;
    visible.current = call.callId;
    const records = ringingRecords(call).filter(record => access.id(record.section));
    const target = records[0];
    const close = () => { if (visible.current === call.callId) visible.current = null; };
    toast.info(t('telephony.incoming.title'), {
      id: toastId,
      icon: <PhoneIncoming size={15} />,
      duration: 90_000,
      closeButton: false,
      classNames: { cancelButton: 'ta' },
      description: (
        <div className="grid gap-1">
          <strong>{call.phone || t('telephony.journal.unknownNumber')}</strong>
          {records.map(record => <span key={record.kind}>{t(`telephony.entity.${record.kind}`)}{record.name && <> · {record.name}</>}</span>)}
        </div>
      ),
      action: {
        label: t(target ? 'telephony.incoming.open' : 'telephony.incoming.openJournal'),
        onClick: () => {
          close();
          void navigate(target?.href ?? SECTIONS.crmCalls.path);
        },
      },
      cancel: { label: t('common.close'), onClick: close },
      onDismiss: close,
      onAutoClose: close,
    });
  });
  React.useEffect(() => {
    const listener = (event: Event) => { void onCall(event); };
    window.addEventListener(TELEPHONY_EVENT, listener);
    return () => {
      window.removeEventListener(TELEPHONY_EVENT, listener);
      visible.current = null;
      toast.dismiss(toastId);
    };
  }, [toastId]);
  return null;
}
