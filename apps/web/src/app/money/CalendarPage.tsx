/* Платёжный календарь: прогноз остатка денег по дням, KPI-сводка в карточках и компактные таблицы */
import * as React from 'react';
import { Link } from 'react-router';
import { ArrowDownLeft, ArrowUpRight, CircleAlert } from 'lucide-react';
import { Alert, Badge, Button, EmptyState, Field, Select, Skeleton } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { fmtDate } from '../lib/dates';
import { typeLabel } from '../docs/data';
import { usePaymentCalendar, type CalendarDay } from './data';

const HORIZONS = [14, 30, 60, 90, 180];

/** Разница в календарных днях от сегодня до YYYY-MM-DD (>0 — осталось дней, 0 — сегодня, <0 — просрочено) */
function diffDaysFromToday(isoDate: string): number {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return 0;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dueUtc = Date.UTC(y, m - 1, d);
  return Math.round((dueUtc - todayUtc) / 86_400_000);
}

/** Линия остатка по дням: ниже нуля — красная область, точка разрыва подсвечена */
function BalanceChart({ days, label }: { days: CalendarDay[]; label: string }) {
  const W = 760;
  const H = 140;
  const vals = days.map(d => Number(d.balance));
  const max = Math.max(0, ...vals);
  const min = Math.min(0, ...vals);
  const span = max - min || 1;
  const x = (i: number) => (days.length > 1 ? (i / (days.length - 1)) * W : W / 2);
  const y = (v: number) => 10 + ((max - v) / span) * (H - 20);
  const zero = y(0);
  const path = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={label} style={{ maxHeight: 165, display: 'block' }}>
      <line x1={0} x2={W} y1={zero} y2={zero} stroke="currentColor" strokeOpacity={0.22} strokeDasharray="4 3" />
      {min < 0 && <rect x={0} y={zero} width={W} height={H - zero} fill="var(--red, #dc2626)" fillOpacity={0.06} />}
      <path d={path} fill="none" stroke="var(--accent, #2563eb)" strokeWidth={2} />
      {days.map((d, i) => (d.gap ? <circle key={d.date} cx={x(i)} cy={y(vals[i]!)} r={2.5} fill="var(--red, #dc2626)" /> : null))}
    </svg>
  );
}

const cardStyle: React.CSSProperties = {
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  overflow: 'hidden',
};

const thCompact: React.CSSProperties = { padding: '7px 12px', fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap' };
const tdCompact: React.CSSProperties = { padding: '7px 12px', fontSize: 13, verticalAlign: 'middle' };

export function PaymentCalendarPage() {
  const tt = useT();
  const [days, setDays] = React.useState(60);
  const [pending, setPending] = React.useState(true);
  const [onlyMoves, setOnlyMoves] = React.useState(true);
  const q = usePaymentCalendar({ days, includePending: pending });
  const k = q.data;

  const rows = k ? (onlyMoves ? k.days.filter(d => Number(d.in) !== 0 || Number(d.out) !== 0) : k.days) : [];

  const kpiCards = k
    ? [
        { key: 'opening', label: tt('money.calendar.opening'), text: fmtAmount(k.opening.total), tone: Number(k.opening.total) < 0 ? 'danger' : 'neutral' },
        { key: 'in', label: tt('money.calendar.planIn'), text: `+${fmtAmount(k.totals.in)}`, tone: 'ok' },
        { key: 'out', label: tt('money.calendar.planOut'), text: `−${fmtAmount(k.totals.out)}`, tone: 'warn' },
        { key: 'end', label: tt('money.calendar.endBalance'), text: fmtAmount(k.endBalance), tone: Number(k.endBalance) < 0 ? 'danger' : 'neutral' },
        { key: 'min', label: tt('money.calendar.minBalance'), text: fmtAmount(k.minBalance), tone: Number(k.minBalance) < 0 ? 'danger' : 'neutral' },
      ]
    : [];

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{tt('money.calendar.title')}</h1>
          <p>{tt('money.calendar.subtitle')}</p>
        </div>
      </div>

      <div className="row" style={{ gap: 14, padding: '0 var(--gutter) 14px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Field label={tt('money.calendar.horizon')}>
          {p => <Select id={p.id} value={String(days)} onValueChange={v => setDays(Number(v))} options={HORIZONS.map(n => ({ value: String(n), label: tt('money.calendar.days', { n }) }))} aria-label={tt('money.calendar.horizon')} />}
        </Field>
        <label className="row" style={{ gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={pending} onChange={e => setPending(e.target.checked)} />
          {tt('money.calendar.includePending')}
        </label>
        <label className="row" style={{ gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={onlyMoves} onChange={e => setOnlyMoves(e.target.checked)} />
          {tt('money.calendar.onlyMovements')}
        </label>
      </div>

      {q.isError ? (
        <EmptyState icon={<CircleAlert size={20} />} error title={tt('money.calendar.title')} action={<Button size="sm" onClick={() => q.refetch()}>{tt('money.common.retry')}</Button>}>
          {(q.error as Error).message}
        </EmptyState>
      ) : !k ? (
        <div style={{ padding: '0 var(--gutter)' }}>
          <Skeleton w="100%" h={120} />
        </div>
      ) : (
        <div style={{ padding: '0 var(--gutter) 28px', display: 'grid', gap: 14 }}>
          {/* KPI-сводка в блоках с тонкой рамкой */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 10 }}>
            {kpiCards.map(c => (
              <div
                key={c.key}
                style={{
                  ...cardStyle,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <span className="faint" style={{ fontSize: 12, fontWeight: 500 }}>{c.label}</span>
                <span
                  className="num"
                  style={{
                    fontSize: 19,
                    fontWeight: 600,
                    letterSpacing: '-0.02em',
                    color:
                      c.tone === 'danger'
                        ? 'var(--red, #dc2626)'
                        : c.tone === 'ok'
                          ? 'var(--green, #16a34a)'
                          : undefined,
                  }}
                >
                  {c.text}
                </span>
              </div>
            ))}
          </div>

          <Alert tone={k.firstGap ? 'danger' : 'ok'}>
            {k.firstGap ? (
              <>
                <strong>{tt('money.calendar.gapTitle')}.</strong> {tt('money.calendar.gap', { date: fmtDate(k.firstGap.date, true), balance: fmtAmount(k.firstGap.balance), n: k.gapDays })}
              </>
            ) : (
              tt('money.calendar.noGap')
            )}
          </Alert>

          <section style={{ ...cardStyle, padding: '12px 14px' }} aria-label={tt('money.calendar.chart')}>
            <BalanceChart days={k.days} label={tt('money.calendar.chart')} />
          </section>

          {/* Компактная таблица плановых статей */}
          <section aria-label={tt('money.calendar.items')}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <h2 style={{ fontSize: 13.5, fontWeight: 600, margin: 0 }}>{tt('money.calendar.items')}</h2>
              <span className="faint" style={{ fontSize: 12 }}>{k.items.length}</span>
            </div>
            {!k.items.length ? (
              <div style={{ ...cardStyle, padding: 16 }}>
                <EmptyState icon={<CircleAlert size={20} />} title={tt('money.calendar.noItems')}>{tt('money.calendar.noItemsHint')}</EmptyState>
              </div>
            ) : (
              <div className="table-wrap" style={cardStyle}>
                <table className="dtbl" aria-label={tt('money.calendar.items')}>
                  <thead>
                    <tr>
                      <th style={{ ...thCompact, width: 102 }}>{tt('money.calendar.colDate')}</th>
                      <th style={{ ...thCompact, width: 126 }}>{tt('money.calendar.colType')}</th>
                      <th style={{ ...thCompact, width: 102 }}>{tt('money.calendar.colDue')}</th>
                      <th style={{ ...thCompact, width: 148 }}>{tt('money.calendar.colDueStatus')}</th>
                      <th style={thCompact}>{tt('money.calendar.colDoc')}</th>
                      <th style={thCompact}>{tt('money.calendar.colCounterparty')}</th>
                      <th style={thCompact}>{tt('money.calendar.colSource')}</th>
                      <th style={{ ...thCompact, width: 136 }} className="r">{tt('money.form.amount')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {k.items.map(i => {
                      const diff = diffDaysFromToday(i.dueDate);
                      const isOverdue = i.overdue || diff < 0;
                      const overdueDays = Math.abs(diff);
                      return (
                        <tr key={`${i.source}-${i.documentId}`}>
                          <td style={tdCompact} className="num">{fmtDate(i.date)}</td>
                          <td style={tdCompact}>
                            <Badge tone={i.direction === 'in' ? 'green' : 'amber'}>
                              {i.direction === 'in' ? <ArrowDownLeft size={12} style={{ marginRight: 3 }} /> : <ArrowUpRight size={12} style={{ marginRight: 3 }} />}
                              {i.direction === 'in' ? tt('money.calendar.kindIn') : tt('money.calendar.kindOut')}
                            </Badge>
                          </td>
                          <td style={tdCompact} className="muted num">{fmtDate(i.dueDate)}</td>
                          <td style={tdCompact}>
                            {isOverdue ? (
                              <Badge tone="red">
                                {overdueDays > 0 ? tt('money.calendar.overdueDays', { n: overdueDays }) : tt('money.calendar.overdue')}
                              </Badge>
                            ) : diff === 0 ? (
                              <Badge tone="amber">{tt('money.calendar.dueToday')}</Badge>
                            ) : (
                              <Badge tone={diff <= 3 ? 'amber' : 'gray'}>{tt('money.calendar.dueInDays', { n: diff })}</Badge>
                            )}
                          </td>
                          <td style={tdCompact} className="mono">
                            <Link to={i.source === 'request' ? `/money/requests/${i.documentId}` : `/documents/${i.documentId}`} className="crm-link">
                              {i.source === 'request' ? tt('money.request.title') : typeLabel(i.documentType)} {i.number ?? ''}
                            </Link>
                          </td>
                          <td style={tdCompact}>{i.counterpartyName}</td>
                          <td style={tdCompact} className="muted">
                            {i.source === 'request' ? tt('money.calendar.sourceRequest') : tt('money.calendar.sourceDocument')}
                            {i.state ? ` · ${tt(`money.request.states.${i.state as 'pending'}`)}` : ''}
                          </td>
                          <td
                            style={{
                              ...tdCompact,
                              fontWeight: 500,
                              color: i.direction === 'in' ? 'var(--green, #16a34a)' : undefined,
                            }}
                            className="r num"
                          >
                            {i.direction === 'in' ? '+' : '−'}{fmtAmount(i.amount)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {k.beyond > 0 && <p className="faint" style={{ fontSize: 12, marginTop: 8 }}>{tt('money.calendar.beyond', { n: k.beyond })}</p>}
          </section>

          {/* Компактная таблица по дням */}
          <section aria-label={tt('money.calendar.byDay')}>
            <h2 style={{ fontSize: 13.5, fontWeight: 600, margin: '0 0 8px' }}>{tt('money.calendar.byDay')}</h2>
            <div className="table-wrap" style={cardStyle}>
              <table className="dtbl" aria-label={tt('money.calendar.byDay')}>
                <thead>
                  <tr>
                    <th style={{ ...thCompact, width: 130 }}>{tt('money.calendar.colDate')}</th>
                    <th style={thCompact} className="r">{tt('money.calendar.colIn')}</th>
                    <th style={thCompact} className="r">{tt('money.calendar.colOut')}</th>
                    <th style={thCompact} className="r">{tt('money.calendar.colBalance')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(d => (
                    <tr key={d.date} data-gap={d.gap || undefined}>
                      <td style={tdCompact} className="num">{fmtDate(d.date)}</td>
                      <td style={{ ...tdCompact, color: Number(d.in) ? 'var(--green, #16a34a)' : undefined }} className="r num">
                        {Number(d.in) ? `+${fmtAmount(d.in)}` : ''}
                      </td>
                      <td style={tdCompact} className="r num">{Number(d.out) ? `−${fmtAmount(d.out)}` : ''}</td>
                      <td style={{ ...tdCompact, color: d.gap ? 'var(--red, #dc2626)' : undefined, fontWeight: d.gap ? 600 : 500 }} className="r num">
                        {fmtAmount(d.balance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
