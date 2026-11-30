import { useHiddenFields } from '../positions/data';
/* Общие компоненты CRM: значок этапа, логотип компании, поля сделки, карточка воронки, запись активности и её форма */
import * as React from 'react';
import { Link } from 'react-router';
import { ArrowRightLeft, Calendar as CalendarIcon, GitBranch, Mail, Plus } from 'lucide-react';
import { Avatar, Button, Checkbox, Popover, PopoverContent, PopoverTrigger, Segmented, toast } from '@/components/ui';
import { Calendar } from '@/components/shadcn/calendar';
import { cn } from '@/lib/utils';
import { useWorkspace } from '../data/store';
import { member } from '../data/selectors';
import { ago, dOff, diffDays, fmtDate, iso, parse, relDate, today } from '../lib/dates';
import { PillMenu } from '../components/fields';
import { MemberAvatar } from '../components/workspace';
import { ACTIVITY_TYPES, activityType, isOpen, stage, stagesOf } from './stages';
import { dealOverdue, useStageHistory } from './pipelines';
import { money, pct } from './format';
import { company as findCompany, contact as findContact, deal as findDeal, isOverdueDeal, probability } from './selectors';
import { activityName, activityVerb, stageName } from './labels';
import { useCrm } from './store';
import { ComposeDialog } from '../email/ComposeDialog';
import { useEmailsByIds } from '../email/data';
import { EmailStatus } from '../email/EmailStatus';
import { useCrmUi } from './ui-context';
import { useMembersWith } from '../positions/data';
import { fmtDateTime, useT, weekStartsOn } from '@/i18n';
import { CallDetails } from './CallDetails';
import type { ActivityType, CrmActivity, Deal, StageId } from './types';

/** Имя участника воркспейса по id — для сортировки и подписей в таблицах */
export function useOwnerName() {
  const { data } = useWorkspace();
  const t = useT();
  return React.useCallback((id: string) => member(data, id)?.name ?? t('crm.deals.unassigned'), [data, t]);
}

/** Значок этапа воронки: кольцо с долей, равной вероятности этапа (как StatusIcon у задач) */
export function StageIcon({ stage: id, size = 14 }: { stage: StageId; size?: number }) {
  const s = stage(id);
  const c = s.c;
  const r = 5.4;
  const f = s.p;
  const a = f * Math.PI * 2;
  const wedge = `M7 7 L7 3.4 A3.6 3.6 0 ${f > 0.5 ? 1 : 0} 1 ${(7 + 3.6 * Math.sin(a)).toFixed(2)} ${(7 - 3.6 * Math.cos(a)).toFixed(2)} Z`;
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden className="shrink-0">
      {s.category === 'in_progress' && f === 0 && <circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" strokeDasharray="1.9 2.1" />}
      {s.category === 'in_progress' && f > 0 && (
        <>
          <circle cx="7" cy="7" r={r} fill="none" stroke={c} strokeWidth="1.5" />
          <path d={wedge} fill={c} />
        </>
      )}
      {s.category === 'won' && (
        <>
          <circle cx="7" cy="7" r="6.2" fill={c} />
          <path d="M4.4 7.2 6.2 9 9.7 5.3" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {s.category === 'lost' && (
        <>
          <circle cx="7" cy="7" r="6.2" fill={c} />
          <path d="M4.9 4.9 9.1 9.1M9.1 4.9 4.9 9.1" stroke="var(--surface)" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

const LOGO_COLORS = ['var(--accent)', 'var(--blue)', 'var(--violet)', 'var(--teal)', 'var(--rose)', 'var(--orange)', 'var(--green)'];
const hash = (s: string) => [...s].reduce((a, c) => a + c.charCodeAt(0), 0);

/** Квадратный «логотип» компании: инициал на цветном фоне (по образцу ProjectIcon) */
export function CompanyLogo({ name, size = 22, className }: { name: string; size?: number; className?: string }) {
  return (
    <span className={cn('picon crm-logo', className)} style={{ '--c': LOGO_COLORS[hash(name) % LOGO_COLORS.length], '--sz': `${size}px`, fontSize: Math.round(size * 0.5) } as React.CSSProperties} aria-hidden>
      {name[0]}
    </span>
  );
}

/** Ссылка на страницу компании */
export function CompanyLink({ id, className, logo }: { id: string; className?: string; logo?: boolean }) {
  const { data } = useCrm();
  const co = findCompany(data, id);
  if (!co) return <span className="faint">—</span>;
  return (
    <Link to={`/crm/companies/${co.id}`} className={cn('crm-link', logo && 'row', className)} style={logo ? { gap: 6, display: 'inline-flex' } : undefined} onClick={e => e.stopPropagation()}>
      {logo && <CompanyLogo name={co.name} size={16} />}
      <span className="trunc">{co.name}</span>
    </Link>
  );
}

/** Кнопка-ссылка, открывающая карточку контакта */
export function ContactLink({ id, className }: { id: string; className?: string }) {
  const { data } = useCrm();
  const ui = useCrmUi();
  const c = findContact(data, id);
  if (!c) return null;
  return (
    <button
      type="button"
      className={cn('crm-link', className)}
      onClick={e => {
        e.stopPropagation();
        ui.openContact(c.id);
      }}
    >
      {c.name}
    </button>
  );
}

export function DealLink({ id, className }: { id: string; className?: string }) {
  const { data } = useCrm();
  const ui = useCrmUi();
  const d = findDeal(data, id);
  if (!d) return null;
  return (
    <button
      type="button"
      className={cn('crm-link', className)}
      onClick={e => {
        e.stopPropagation();
        ui.openDeal(d.id);
      }}
    >
      {d.name}
    </button>
  );
}

/** Владелец: аватар и имя */
export function OwnerCell({ id, short }: { id: string; short?: boolean }) {
  const { data } = useWorkspace();
  const t = useT();
  const m = member(data, id);
  return (
    <span className="row" style={{ gap: 6, minWidth: 0 }}>
      <MemberAvatar id={id} size="sm" tooltip={false} />
      <span className="trunc">{m ? (short ? m.name.split(' ')[0] : m.name) : t('crm.deals.unassigned')}</span>
    </span>
  );
}

/** Контакт: аватар с инициалами и имя */
export function PersonCell({ name, sub }: { name: string; sub?: string }) {
  return (
    <span className="row" style={{ gap: 8, minWidth: 0 }}>
      <Avatar name={name} size="sm" tooltip={false} />
      <span className="trunc" style={{ fontWeight: 450 }}>
        {name}
      </span>
      {sub && <span className="faint trunc hide-m">{sub}</span>}
    </span>
  );
}

/** Этап: значок и название */
export function StageLabel({ stage: id }: { stage: StageId }) {
  const s = stage(id);
  return (
    <span className="row" style={{ gap: 6 }}>
      <StageIcon stage={id} />
      {stageName(id, s.name)}
    </span>
  );
}

/** Выбор этапа сделки в «таблетке»; смена идёт через useCrmUi().moveDeal (подтверждение Won / причина Lost) */
export function StageField({ deal }: { deal: Deal }) {
  const ui = useCrmUi();
  const t = useT();
  return (
    <PillMenu<StageId>
      label={`${t('crm.deals.drawer.stageLabel')}: ${stage(deal.stage).name}`}
      value={deal.stage}
      onChange={s => s !== deal.stage && ui.moveDeal(deal.id, s)}
      options={stagesOf(deal.pipeline ?? stage(deal.stage).pipelineId).map(s => ({ value: s.id, label: stageName(s.id, s.name), icon: <StageIcon stage={s.id} /> }))}
      trigger={<StageLabel stage={deal.stage} />}
    />
  );
}

/** Воронка сделки: смена переносит сделку на первый этап выбранной воронки (через useCrmUi().movePipeline) */
export function PipelineField({ deal }: { deal: Deal }) {
  const ui = useCrmUi();
  const t = useT();
  const { pipes } = useCrm();
  const current = pipes.pipelines.find(p => p.id === (deal.pipeline ?? stage(deal.stage).pipelineId));
  return (
    <PillMenu<string>
      label={`${t('crm.pipelines.pipeline')}: ${current?.name ?? ''}`}
      value={current?.id ?? ''}
      onChange={id => id !== current?.id && ui.movePipeline(deal.id, id)}
      options={pipes.pipelines.map(p => ({ value: p.id, label: p.name, icon: <GitBranch size={14} /> }))}
      trigger={<span>{current?.name ?? '—'}</span>}
    />
  );
}

/** История этапов сделки: из какого этапа в какой, кто и когда; время на этапе до следующего перехода */
export function StageHistory({ deal }: { deal: Deal }) {
  const t = useT();
  const { pipes } = useCrm();
  const ownerName = useOwnerName();
  const { data: rows } = useStageHistory(deal.id);
  const name = (stageId: string | null) => pipes.stages.find(s => s.id === stageId)?.name ?? '—';
  const pipeName = (id: string | null) => pipes.pipelines.find(p => p.id === id)?.name ?? '';
  if (!rows?.length) return <p className="faint" style={{ fontSize: 13, margin: '10px 0' }}>{t('crm.pipelines.noHistory')}</p>;
  return (
    <div className="feed">
      {rows.map((h, i) => {
        const next = rows[i - 1]; // список идёт от новых к старым: «следующий» переход — предыдущий элемент
        const days = Math.max(0, Math.round(((next ? new Date(next.createdAt).getTime() : Date.now()) - new Date(h.createdAt).getTime()) / 86_400_000));
        return (
          <div key={h.id} className="row" style={{ gap: 8, minHeight: 32, fontSize: 13, flexWrap: 'wrap' }}>
            <StageIcon stage={h.toStageId} />
            <span>
              {h.fromStageId ? `${pipeName(h.fromPipelineId) !== pipeName(h.toPipelineId) ? pipeName(h.fromPipelineId) + ' / ' : ''}${name(h.fromStageId)} → ` : ''}
              <b>{pipeName(h.fromPipelineId) !== pipeName(h.toPipelineId) && h.fromStageId ? pipeName(h.toPipelineId) + ' / ' : ''}{name(h.toStageId)}</b>
            </span>
            <span className="faint" style={{ fontSize: 12 }}>
              {h.memberId ? ownerName(h.memberId) : t('crm.pipelines.bySystem')} · {fmtDateTime(h.createdAt)} · {t('crm.pipelines.daysOnStage', { count: days })}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Выбор владельца в «таблетке» */
export function OwnerField({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { data } = useWorkspace();
  const t = useT();
  const people = useMembersWith(data.members.filter(m => m.status === 'active'), 'sales_manager', [value]);
  return (
    <PillMenu<string>
      label={t('crm.deals.drawer.ownerField')}
      value={value}
      onChange={onChange}
      options={people.map(m => ({ value: m.id, label: m.name + (m.id === data.me ? t('crm.deals.you') : ''), icon: <MemberAvatar id={m.id} size="sm" tooltip={false} /> }))}
      trigger={<OwnerCell id={value} />}
    />
  );
}

/** Дата в «таблетке» с быстрыми значениями и календарём (по образцу DueField) */
export function DateField({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [open, setOpen] = React.useState(false);
  const t = useT();
  const set = (v: string) => {
    onChange(v);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="pillbtn" aria-label={label}>
          <CalendarIcon size={13} />
          <span className="num">{fmtDate(value)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="!max-w-none !p-1">
        <div className="flex max-w-[248px] flex-wrap gap-1 p-1 pb-0">
          {(
            [
              [t('crm.activities.dateField.in2w'), 14],
              [t('crm.activities.dateField.inMonth'), 30],
              [t('crm.activities.dateField.in3m'), 90],
            ] as const
          ).map(([l, n]) => (
            <button key={l} className="btn btn-sm btn-ghost" onClick={() => set(dOff(n))}>
              {l}
            </button>
          ))}
        </div>
        <Calendar mode="single" weekStartsOn={weekStartsOn()} selected={parse(value)} defaultMonth={parse(value)} onSelect={d => d && set(iso(d))} />
      </PopoverContent>
    </Popover>
  );
}

/** Ожидаемая дата закрытия: просроченная красная, ближайшая неделя жёлтая; у закрытых — дата закрытия */
export function CloseDate({ deal: d }: { deal: Deal }) {
  if (!isOpen(d.stage)) return <span className="due">{d.closedAt ? fmtDate(d.closedAt) : '—'}</span>;
  const n = diffDays(parse(d.closeDate), today());
  return (
    <span className={cn('due', n < 0 ? 'over' : n <= 7 && 'soon')}>
      <CalendarIcon size={12} />
      {relDate(d.closeDate)}
    </span>
  );
}

/** Карточка сделки в воронке (по образцу KCard задач) */
export function DealCard({ deal: d }: { deal: Deal }) {
  const hidden = useHiddenFields();
  const showAmount = !hidden.includes('deal.amount');
  const { data, pipes } = useCrm();
  const ui = useCrmUi();
  const t = useT();
  const co = findCompany(data, d.company);
  const closed = !isOpen(d.stage);
  const st = stage(d.stage);
  const overdueStage = dealOverdue(d, st.slaDays, st.category);
  const reason = pipes.reasons.find(r => r.id === d.lostReasonId)?.name ?? d.lostReason;
  const open = () => ui.openDeal(d.id);
  return (
    <div className={cn('kcard crm-deal', st.category === 'lost' && 'lost', overdueStage && 'stage-overdue')} role="button" tabIndex={0} aria-label={showAmount ? `${d.name}, ${money(d.amount)}` : d.name} onClick={open} onKeyDown={e => e.key === 'Enter' && e.target === e.currentTarget && open()}>
      <div className="top">
        <div className="title">{d.name}</div>
      </div>
      {co && (
        <div className="crm-co">
          <CompanyLogo name={co.name} size={16} />
          <span className="trunc">{co.name}</span>
        </div>
      )}
      <div className="meta">
        {showAmount && <span className="amt num">{money(d.amount)}</span>}
        {!closed && !hidden.includes('deal.probability') && <span className="m num">{pct(probability(d))}</span>}
        <CloseDate deal={d} />
        {st.category === 'lost' && reason && <span className="m trunc">{reason}</span>}
        {overdueStage && <span className="m" style={{ color: 'var(--red)' }}>{t('crm.pipelines.overdueBadge', { days: st.slaDays ?? 0 })}</span>}
        <MemberAvatar id={d.owner} size="sm" />
      </div>
      {isOverdueDeal(d) && <span className="sr">{t('crm.activities.overdueDeal')}</span>}
    </div>
  );
}

/* ---------- активности ---------- */

const ACT_COLORS: Record<ActivityType, string> = { call: 'var(--green)', email: 'var(--blue)', meeting: 'var(--violet)', note: 'var(--amber)', task: 'var(--teal)' };

/** Запись ленты активностей; флаги show* добавляют ссылки на связанные сделку, компанию и контакт */
export function ActivityRow({ a, showDeal, showCompany, showContact = true }: { a: CrmActivity; showDeal?: boolean; showCompany?: boolean; showContact?: boolean }) {
  const { data: ws } = useWorkspace();
  const { dispatch } = useCrm();
  const t = useT();
  const email = useEmailsByIds(a.emailId ? [a.emailId] : []);
  const m = member(ws, a.by);
  const who = m?.id === ws.me ? t('crm.activities.you') : (m?.name ?? t('crm.activities.someone'));
  const at = activityType(a.type);
  const verb = activityVerb(a.type, at.verb);
  const overdue = a.type === 'task' && !a.done && a.due && diffDays(parse(a.due), today()) < 0;
  const ctx: React.ReactNode[] = [];
  if (a.type === 'task' && a.due) ctx.push(<span key="due" className={cn(overdue && 'crm-over')}>{t('crm.activities.dueRel', { date: relDate(a.due) })}</span>);
  if (showContact && a.contact) ctx.push(<span key="c">{t('crm.activities.withContact')} <ContactLink id={a.contact} /></span>);
  if (showDeal && a.deal) ctx.push(<DealLink key="d" id={a.deal} />);
  if (showCompany && a.company) ctx.push(<CompanyLink key="co" id={a.company} />);
  return (
    <div className="fitem crm-act">
      {a.type === 'task' ? (
        <span className="crm-ico crm-chk">
          <Checkbox round checked={!!a.done} onChange={() => dispatch({ type: 'activity/toggle', id: a.id })} aria-label={`${a.done ? t('crm.common.reopenAria', { subject: a.subject }) : t('crm.common.completeAria', { subject: a.subject })}`} />
        </span>
      ) : (
        <span className="crm-ico" style={{ '--c': a.system ? 'var(--gray)' : ACT_COLORS[a.type] } as React.CSSProperties} aria-hidden>
          {a.system ? <ArrowRightLeft size={11} /> : <at.icon size={11} />}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div>
          <b>{who}</b> <span className="muted">{a.system ? t('crm.activities.updatedDeal') : verb}</span>
        </div>
        <div className={cn('crm-subj', a.done && 'done', a.system && 'muted')}>{a.subject}</div>
        {a.body && <div className="crm-body">{a.body}</div>}
        {a.emailId && <EmailStatus email={email.data?.get(a.emailId)} />}
        {a.type === 'call' && a.call && <CallDetails call={a.call} activity />}
        {!!ctx.length && (
          <div className="crm-ctx faint">
            {ctx.map((c, i) => (
              <React.Fragment key={i}>
                {i > 0 && <span aria-hidden>·</span>}
                {c}
              </React.Fragment>
            ))}
          </div>
        )}
      </div>
      <time>{ago(a.at)}</time>
    </div>
  );
}

/** Форма добавления активности к сделке, компании или контакту: заметка, звонок, письмо, встреча или follow-up */
export function ActivityComposer({ deal, company, contact }: { deal?: string; company?: string; contact?: string }) {
  const { data: ws } = useWorkspace();
  const { data: crm, dispatch } = useCrm();
  const t = useT();
  const [composing, setComposing] = React.useState(false);
  const [type, setType] = React.useState<ActivityType>('note');
  const [text, setText] = React.useState('');
  const [due, setDue] = React.useState(dOff(2));
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const post = () => {
    const subject = text.trim();
    if (!subject) return ref.current?.focus();
    dispatch({ type: 'activity/add', activity: { type, subject, by: ws.me, deal, company, contact, due: type === 'task' ? due : undefined } });
    setText('');
    toast(type === 'task' ? t('crm.activities.scheduled') : t('crm.activities.logged', { type: activityName(type, type) }), { duration: 1800 });
  };
  return (
    <div className="row" style={{ alignItems: 'flex-start', gap: 10, marginTop: 10 }}>
      {composing && <ComposeDialog links={{ dealId: deal, companyId: company, contactId: contact }} defaultTo={findContact(crm, contact ?? findDeal(crm, deal)?.contacts[0])?.email ?? ''} onClose={() => setComposing(false)} />}
      <MemberAvatar id={ws.me} size="md" tooltip={false} />
      <div className="cbox" style={{ flex: 1, minWidth: 0 }}>
        <textarea
          ref={ref}
          rows={2}
          value={text}
          aria-label={t('crm.activities.activityLabel')}
          placeholder={type === 'task' ? t('crm.activities.followUpPlaceholder') : type === 'note' ? t('crm.activities.notePlaceholder') : t('crm.activities.summarizeAs', { type: activityName(type, type) })}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              post();
            }
          }}
        />
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <Segmented
            aria-label={t('crm.activities.typeLabel')}
            value={type}
            onValueChange={setType}
            items={ACTIVITY_TYPES.map(a => ({ value: a.id, label: <span className="hide-m">{activityName(a.id, a.name)}</span>, icon: <a.icon size={13} />, 'aria-label': activityName(a.id, a.name) }))}
          />
          {type === 'task' && (
            <span className="row" style={{ gap: 4 }}>
              <span className="faint" style={{ fontSize: 12 }}>{t('crm.activities.due')}</span>
              <DateField value={due} onChange={setDue} label={t('crm.activities.followUpDueLabel')} />
            </span>
          )}
          <span className="sp" />
          <Button size="sm" onClick={() => setComposing(true)}>
            <Mail size={13} />
            {t('email.newEmail')}
          </Button>
          <Button size="sm" variant="primary" onClick={post}>
            <Plus size={13} />
            {t('crm.activities.add')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Лента активностей с пустым состоянием */
export function ActivityFeed({ items, ...flags }: { items: CrmActivity[] } & Pick<Parameters<typeof ActivityRow>[0], 'showDeal' | 'showCompany' | 'showContact'>) {
  const t = useT();
  if (!items.length)
    return (
      <p className="faint" style={{ fontSize: 13, margin: '10px 0' }}>
        {t('crm.activities.noActivity')}
      </p>
    );
  return (
    <div className="feed lined">
      {items.map(a => (
        <ActivityRow key={a.id} a={a} {...flags} />
      ))}
    </div>
  );
}
