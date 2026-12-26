/* Обзор раздела «Маркировка» (задача 1380, docs/plans/2026-11-07-marking.md, п. 13): счётчики кодов по статусам,
   активные ошибки, итог последней синхронизации и ручной запуск «Синхронизировать сейчас».
   Ручной запуск нужен, когда ночной проход пропущен (истёк токен True API) или коды проверены давно. */
import * as React from 'react';
import { Link } from 'react-router';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { MARKING_CODE_STATUSES, type MarkingCodeStatus, type MarkingSyncStatus } from '@erp/shared';
import { Alert, Badge, Button, Select, Skeleton, toast } from '@/components/ui';
import { t, useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { useSession } from '../data/session';
import { useIsAdmin } from '../catalog/data';
import { useMarkingOverview, useRunMarkingSync, type MarkingOverview, type MarkingSyncRun } from './data';
import { MarkingExpiringWidget } from './MarkingExpiringWidget';

export const CODE_STATUS_TONE: Record<MarkingCodeStatus, 'neutral' | 'accent' | 'green' | 'amber' | 'red' | 'violet' | 'gray'> = {
  received: 'gray',
  printed: 'violet',
  applied: 'accent',
  introduced: 'green',
  transferred: 'violet',
  retired: 'neutral',
  rejected: 'red',
};

export const SYNC_STATUS_TONE: Record<MarkingSyncStatus, 'neutral' | 'accent' | 'green' | 'amber' | 'red' | 'gray'> = {
  running: 'amber',
  ok: 'green',
  token_expired: 'amber',
  error: 'red',
};

/** Итог прохода одной строкой: время, вид запуска и счётчики. Используется в обзоре и журнале. */
export function SyncSummary({ run }: { run: MarkingSyncRun }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone={SYNC_STATUS_TONE[run.status]} dot>{t(`marking.syncStatus.${run.status}`)}</Badge>
      <Badge tone="gray">{t(`marking.syncTrigger.${run.trigger}`)}</Badge>
      <span className="muted">{run.finishedAt ? fmtDateTime(run.finishedAt) : fmtDateTime(run.startedAt)}</span>
      <Badge>{t('marking.syncChecked', { count: fmtNumber(run.checkedCount) })}</Badge>
      <Badge>{t('marking.syncTransferred', { count: fmtNumber(run.transferredCount) })}</Badge>
      <Badge>{t('marking.syncRetired', { count: fmtNumber(run.retiredCount) })}</Badge>
    </div>
  );
}

/** Понятный текст ошибки прохода по статусу: техническое сообщение сервера показываем только в журнале (в подсказке) */
export function syncFailureText(status: MarkingSyncStatus) {
  return status === 'token_expired' ? t('marking.syncTokenExpired') : t('marking.syncFailed');
}

export function MarkingOverviewTab() {
  const t = useT();
  const isAdmin = useIsAdmin();
  const overview = useMarkingOverview();
  const sync = useRunMarkingSync();
  // Гость только читает: сервер всё равно отклонит запуск (403), поэтому кнопку не показываем
  const canSync = useSession().active?.role !== 'guest';
  const [picked, setPicked] = React.useState('');
  const connections = overview.data?.connections ?? [];
  const organizationId = picked || connections[0]?.organizationId || '';
  const connection = connections.find(row => row.organizationId === organizationId);

  if (overview.isPending) return <Skeleton w="100%" h={220} />;
  if (overview.isError) return <Alert tone="danger">{errorMessage(overview.error)}</Alert>;

  const data = overview.data as MarkingOverview;
  const total = data.total;
  const counts = data.counts;
  const result = sync.data;

  const runSync = () => {
    if (!organizationId) return;
    sync.mutate(organizationId, {
      onSuccess: run => {
        if (run.status === 'ok') toast(t('marking.syncDone', { checked: fmtNumber(run.checkedCount), transferred: fmtNumber(run.transferredCount), retired: fmtNumber(run.retiredCount) }));
        else toast.error(syncFailureText(run.status));
      },
    });
  };

  return (
    <div className="stack" style={{ gap: 14 }}>
      {/* Счётчики по статусам реестра: сколько кодов на каждом шаге, включая отклонённые ЧЗ */}
      <div className="stats !grid-cols-2 sm:!grid-cols-4 xl:!grid-cols-8">
        {MARKING_CODE_STATUSES.map(status => (
          <div className="stat" key={status}>
            <div className="k">{t(`marking.status.${status}`)}</div>
            <div className="v num">{fmtNumber(counts[status])}</div>
            <div className="d">{total ? `${fmtNumber(Math.round((counts[status] * 100) / total))}%` : '—'}</div>
          </div>
        ))}
        <div className="stat">
          <div className="k">{t('marking.overviewErrors')}</div>
          <div className={data.errors.codes ? 'v num neg' : 'v num'}>{fmtNumber(data.errors.codes)}</div>
          <div className={data.errors.documents ? 'd bad' : 'd'}>{t('marking.overviewDocumentErrors', { count: fmtNumber(data.errors.documents) })}</div>
        </div>
      </div>

      {/* Последняя синхронизация: что проверили, сколько обновили и чем закончился проход */}
      <div className="pane stack" style={{ gap: 10 }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="sec">{t('marking.lastSyncTitle')}</h2>
            <p className="muted">{t('marking.lastSyncHint')}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {connections.length > 1 && (
              <Select
                aria-label={t('marking.organization')}
                className="w-auto min-w-[180px] max-w-[260px]"
                value={organizationId}
                onValueChange={setPicked}
                options={connections.map(row => ({ value: row.organizationId, label: row.organizationName }))}
              />
            )}
            {canSync && (
              <Button className="shrink-0 whitespace-nowrap" variant="primary" loading={sync.isPending} disabled={!organizationId} onClick={runSync}>
                <RefreshCw size={14} /> {t('marking.syncNow')}
              </Button>
            )}
          </div>
        </div>
        {data.lastSync ? (
          <>
            <SyncSummary run={data.lastSync} />
            {data.lastSync.errorMessage && (
              <Alert tone={data.lastSync.status === 'token_expired' ? 'warn' : 'danger'}>{syncFailureText(data.lastSync.status)}</Alert>
            )}
          </>
        ) : (
          <p className="muted">{t('marking.noSyncRuns')}</p>
        )}
        {result && result.status !== 'ok' && (
          <Alert tone={result.status === 'token_expired' ? 'warn' : 'danger'}>{syncFailureText(result.status)}</Alert>
        )}
        {sync.isError && <Alert tone="danger">{errorMessage(sync.error)}</Alert>}
        {connection && !connection.credentialsUsable && (
          <Alert tone="warn">
            {t('marking.credentialsMissing')}
            {isAdmin && <> <Link className="crm-link" to="/settings/marking">{t('marking.openSettings')}</Link></>}
          </Alert>
        )}
      </div>

      {/* Подключения организаций: срок токена и итог последней синхронизации объясняют, почему ночью нет обновлений */}
      <div className="pane stack" style={{ gap: 8 }}>
        <h2 className="sec">{t('marking.connectionsTitle')}</h2>
        {!connections.length && <p className="muted">{t('marking.noOrganization')}</p>}
        {connections.map(row => (
          <div key={row.organizationId} className="row" style={{ gap: 10, flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 8 }}>
            <strong>{row.organizationName}</strong>
            <span className="mono muted">{row.inn || t('marking.noInn')}</span>
            {row.enabledGroups.length ? row.enabledGroups.map(group => <Badge key={group}>{t(`marking.groups.${group}`)}</Badge>) : <Badge tone="gray">{t('marking.noGroups')}</Badge>}
            <Badge tone={row.credentialsUsable ? 'green' : 'amber'} dot>
              {row.credentialsUsable ? t('marking.credentialsReady') : t('marking.credentialsMissingShort')}
            </Badge>
            <span className="muted">
              {/* Постоянный токен из ЛК работает ночью без подписи: срок жизни есть только у токена True API */}
              {row.hasApiKey ? t('marking.apiKeyReady')
                : row.trueTokenExpiresAt ? t('marking.tokenUntil', { date: fmtDateTime(row.trueTokenExpiresAt) }) : t('marking.noToken')}
            </span>
            <span className="muted">{row.lastSyncAt ? t('marking.syncAt', { date: fmtDateTime(row.lastSyncAt) }) : t('marking.noSync')}</span>
            {row.lastError && (
              <Badge tone="red" title={row.lastError}>
                <CircleAlert size={11} /> {t('marking.syncHasError')}
              </Badge>
            )}
          </div>
        ))}
      </div>
      <MarkingExpiringWidget />
    </div>
  );
}
