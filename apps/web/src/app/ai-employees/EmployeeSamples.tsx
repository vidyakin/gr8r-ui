import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AI_EMPLOYEE_SAMPLE_KINDS, aiEmployeeSampleInput, type AiEmployeeSampleKind, type AiEmployeeStyleProfile, type AiEmployeeVersionInput } from '@erp/shared';
import { Alert, Button, Field, Input, Select, Skeleton, Textarea, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';
import { aiKey } from './data';
import { TextVersionDiff } from './TextVersionDiff';

interface SamplesView {
  samples: { id: string; title: string; kind: AiEmployeeSampleKind }[];
  documents: { id: string; title: string }[];
}
type Draft = AiEmployeeVersionInput & { previousPrompt: string; baseVersionId: string; styleProfileJson: AiEmployeeStyleProfile };
interface TestResult {
  answer: string | null;
  run: { promptTokens: number; completionTokens: number; costUsd: string; latencyMs: number; errorCode: string | null };
  chunks: { chunkId: string; itemTitle: string; content: string; score: number }[];
}

export function EmployeeSamples({ id, write }: { id: string; write: boolean }) {
  const t = useT();
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  const qc = useQueryClient();
  const path = '/ai-employees/' + id;
  const queryKey = [...aiKey(ws, 'samples'), id];
  const results = useQuery({ queryKey, enabled: ready, queryFn: () => call<SamplesView>(ws, 'GET', path + '/samples') });
  const [selected, setSelected] = useState<string[]>([]);
  const [kind, setKind] = useState<AiEmployeeSampleKind>('tz');
  const [itemId, setItemId] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [question, setQuestion] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const onError = (error: Error) => toast.error(errorMessage(error));
  const input = aiEmployeeSampleInput.safeParse(itemId ? { kind, itemId } : { kind, title, content });
  const add = useMutation({
    mutationFn: (body: unknown) => call(ws, 'POST', path + '/samples', body),
    onSuccess: () => {
      setTitle(''); setContent(''); setItemId('');
      void qc.invalidateQueries({ queryKey });
    }, onError,
  });
  const compose = useMutation({
    mutationFn: () => call<Draft>(ws, 'POST', path + '/compose-instruction', { sampleIds: selected }),
    onSuccess: setDraft, onError,
  });
  const publish = useMutation({
    mutationFn: (body: Draft) => call(ws, 'POST', path + '/versions', body),
    onSuccess: () => { setDraft(null); void qc.invalidateQueries({ queryKey: aiKey(ws) }); }, onError,
  });
  const run = useMutation({
    mutationFn: () => call<TestResult>(ws, 'POST', path + '/test-run', { question }),
    onError,
  });
  return (
    <div className="grid gap-4">
      {results.isPending && <Skeleton w="100%" h={64} />}
      {results.isError && <Alert tone="warn">{errorMessage(results.error)}</Alert>}
      {write && (
        <form className="grid gap-2" onSubmit={event => { event.preventDefault(); if (input.success) add.mutate(input.data); }}>
          <Field label={t('aiEmployees.sampleKind')}>{props => (
            <Select {...props} value={kind} options={AI_EMPLOYEE_SAMPLE_KINDS.map(value => ({ value, label: t(`aiEmployees.sampleKinds.${value}`) }))}
              onValueChange={value => { const next = AI_EMPLOYEE_SAMPLE_KINDS.find(entry => entry === value); if (next) setKind(next); }} />
          )}</Field>
          <Field label={t('aiEmployees.sampleDocument')}>{props => (
            <Select {...props} value={itemId || 'text'} onValueChange={value => setItemId(value === 'text' ? '' : value)}
              options={[{ value: 'text', label: t('aiEmployees.pasteText') }, ...(results.data?.documents ?? []).map(doc => ({ value: doc.id, label: doc.title }))]} />
          )}</Field>
          {!itemId && <>
            <Field label={t('aiEmployees.name')}>{props => <Input {...props} required value={title} onChange={event => setTitle(event.target.value)} />}</Field>
            <Field label={t('aiEmployees.pasteText')}>{props => <Textarea {...props} rows={4} required value={content} onChange={event => setContent(event.target.value)} />}</Field>
          </>}
          <Button type="submit" disabled={!input.success || add.isPending}>{t('aiEmployees.addSample')}</Button>
        </form>
      )}
      <fieldset>
        <legend>{t('aiEmployees.sampleSelection')}</legend>
        {results.data?.samples.map(sample => (
          <label key={sample.id} className="flex gap-2 items-center">
            <input type="checkbox" disabled={!write || (!selected.includes(sample.id) && selected.length === 5)} checked={selected.includes(sample.id)}
              onChange={event => {
                setSelected(ids => event.target.checked ? [...ids, sample.id] : ids.filter(id => id !== sample.id));
                setDraft(null);
              }} />
            {sample.title} · {t(`aiEmployees.sampleKinds.${sample.kind}`)}
          </label>
        ))}
      </fieldset>
      {write && <Button disabled={selected.length < 3 || compose.isPending} onClick={() => compose.mutate()}>{t('aiEmployees.compose')}</Button>}
      {draft && (
        <section className="grid gap-2">
          <h3>{t('aiEmployees.instructionDiff')}</h3>
          <TextVersionDiff before={draft.previousPrompt} after={draft.systemPrompt} />
          <Button disabled={!write || publish.isPending} onClick={() => publish.mutate(draft)}>{t('aiEmployees.saveVersion')}</Button>
        </section>
      )}
      {write && (
        <form className="grid gap-2" onSubmit={event => { event.preventDefault(); if (question.trim()) run.mutate(); }}>
          <Field label={t('aiEmployees.testQuestion')}>{props => <Textarea {...props} required maxLength={4000} rows={3} value={question} onChange={event => setQuestion(event.target.value)} />}</Field>
          <Button type="submit" disabled={!question.trim() || run.isPending}>{t('aiEmployees.testRun')}</Button>
        </form>
      )}
      {run.isPending && <Skeleton w="100%" h={64} />}
      {run.data && (
        <section className="grid gap-2">
          {run.data.run.errorCode && <Alert tone="warn">{t(`errors.${run.data.run.errorCode}` as 'errors.ai_provider_failed')}</Alert>}
          {run.data.answer && <p className="whitespace-pre-wrap">{run.data.answer}</p>}
          <p>{t('aiEmployees.testMetrics', {
            input: fmtNumber(run.data.run.promptTokens), output: fmtNumber(run.data.run.completionTokens),
            cost: fmtNumber(Number(run.data.run.costUsd), { maximumFractionDigits: 12 }), latency: fmtNumber(run.data.run.latencyMs),
          })}</p>
          <h3>{t('aiEmployees.chunks')}</h3>
          {run.data.chunks.length === 0 && <p>{t('aiEmployees.noChunks')}</p>}
          <ol>
            {run.data.chunks.map(chunk => (
              <li key={chunk.chunkId}><strong>{chunk.itemTitle}</strong> · {fmtNumber(chunk.score, { maximumFractionDigits: 4 })}<p>{chunk.content}</p></li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
