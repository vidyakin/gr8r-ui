import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, RefreshCw, Send, Trash2 } from 'lucide-react';
import { Badge, Button, Field, IconButton, Input, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { call, useWsId } from '../meta/data';
import { SRow } from './parts';

export interface TelegramLeadRecipient {
  chatId: string;
  label?: string;
  addedAt?: string;
}

export interface TelegramLeadsView {
  chatId: string | null;
  recipients: TelegramLeadRecipient[];
  inviteCode: string | null;
  botUsername: string | null;
  inviteUrl: string | null;
  webhookRegistered?: boolean;
}

export function TelegramLeadsNotify({
  isSet,
  busy,
  run,
}: {
  isSet: boolean;
  busy: boolean;
  run: <T>(method: 'PUT' | 'DELETE' | 'POST', path: string, body?: unknown) => Promise<T | null>;
}) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const [manualChatId, setManualChatId] = React.useState('');

  const q = useQuery({
    queryKey: ['ws', ws, 'telegram-leads-notify'],
    queryFn: () => call<TelegramLeadsView>(ws, 'GET', '/secrets/telegram/leads'),
    enabled: !!ws,
    staleTime: 0,
  });

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['ws', ws, 'telegram-leads-notify'] });
  const recipients = q.data?.recipients ?? [];
  const inviteUrl = q.data?.inviteUrl ?? null;

  const createInvite = async () => {
    const res = await run<TelegramLeadsView>('POST', '/secrets/telegram/leads/invite');
    if (!res) return;
    invalidate();
    toast(res.webhookRegistered === false ? t('secrets.telegram.leadsInviteLocalWarn') : t('secrets.telegram.leadsInviteCreated'));
  };

  const copyInvite = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      toast(t('secrets.telegram.leadsInviteCopied'));
    } catch {
      /* ignore clipboard denial */
    }
  };

  const addManual = async () => {
    const id = manualChatId.trim();
    if (!id) return;
    const res = await run<TelegramLeadsView>('POST', '/secrets/telegram/leads/recipients', { chatId: id });
    if (res) {
      setManualChatId('');
      invalidate();
      toast(t('secrets.telegram.leadsSaved'));
    }
  };

  const removeRecipient = async (chatId: string) => {
    const res = await run<TelegramLeadsView>('DELETE', `/secrets/telegram/leads/recipients/${encodeURIComponent(chatId)}`);
    if (res) {
      invalidate();
      toast(t('secrets.telegram.leadsRemoved'));
    }
  };

  const sendTest = async () => {
    const res = await run<{ sent: number; failed: number }>('POST', '/secrets/telegram/leads/test');
    if (res) toast(t('secrets.telegram.leadsTestOk', { count: res.sent }));
  };

  return (
    <div className="srow" style={{ display: 'block', marginTop: 12 }}>
      <SRow t={t('secrets.telegram.leadsTitle')} d={t('secrets.telegram.leadsHint')} />

      {/* Ссылка-приглашение для сотрудников */}
      <div style={{ marginTop: 10 }}>
        {inviteUrl ? (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 320px', minWidth: 0 }}>
              <Field label={t('secrets.telegram.leadsInviteLabel')}>
                {p => <Input {...p} readOnly value={inviteUrl} onFocus={e => e.currentTarget.select()} />}
              </Field>
            </div>
            <Button size="sm" variant="ghost" onClick={copyInvite}>
              <Copy size={14} />
              {t('secrets.telegram.leadsCopy')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || !isSet} onClick={createInvite}>
              <RefreshCw size={14} />
              {t('secrets.telegram.leadsInviteRefresh')}
            </Button>
          </div>
        ) : (
          <Button size="sm" disabled={busy || !isSet} onClick={createInvite}>
            {t('secrets.telegram.leadsInviteCreate')}
          </Button>
        )}
      </div>

      {/* Список подписанных получателей */}
      <div style={{ marginTop: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <span className="muted" style={{ fontSize: 12.5, fontWeight: 500 }}>{t('secrets.telegram.leadsRecipients')} ({recipients.length})</span>
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" variant="ghost" disabled={q.isFetching} onClick={() => void q.refetch()}>
              <RefreshCw size={13} />
            </Button>
            {isSet && recipients.length > 0 && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={sendTest}>
                <Send size={13} />
                {t('secrets.telegram.leadsTest')}
              </Button>
            )}
          </div>
        </div>
        {recipients.length === 0 ? (
          <div className="muted" style={{ fontSize: 12.5 }}>{t('secrets.telegram.leadsRecipientsEmpty')}</div>
        ) : (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {recipients.map(r => (
              <Badge key={r.chatId} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, paddingRight: 4 }}>
                <span>{r.label ? `${r.label} · ${r.chatId}` : r.chatId}</span>
                <IconButton
                  size="sm"
                  label={t('secrets.telegram.delete')}
                  disabled={busy}
                  onClick={() => removeRecipient(r.chatId)}
                >
                  <Trash2 size={12} />
                </IconButton>
              </Badge>
            ))}
          </div>
        )}
      </div>

      {/* Ручное добавление Chat ID (группы/каналы) */}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 14 }}>
        <Field label={t('secrets.telegram.leadsChatId')}>
          {p => <Input {...p} maxLength={64} placeholder="-1001234567890" value={manualChatId} onChange={e => setManualChatId(e.target.value)} />}
        </Field>
        <Button size="sm" variant="ghost" disabled={busy || !manualChatId.trim()} onClick={addManual}>
          {t('secrets.telegram.leadsAdd')}
        </Button>
      </div>
    </div>
  );
}
