/* Settings → Production: источник цены материалов при расчёте себестоимости (настройка воркспейса, меняет admin и выше). */
import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { MATERIAL_PRICE_SOURCES, WASTE_PRICE_SOURCES, type MaterialPriceSource, type ProductionSettings, type WastePriceSource } from '@erp/shared';
import { Alert, Button, Field, Input, Radio, Skeleton, Switch, toast } from '@/components/ui';
import { useIsAdmin } from '../catalog/data';
import { useProductionApi, useSnapshot } from '../production/data';
import { usePeriods, usePeriodSettings } from '../production/closing-data';
import { SettingsHead, SRow, Toggle } from './parts';
import { useT } from '@/i18n';
import { cn } from '@/lib/utils';
import { DateInput } from '@/components/erp/date-picker';
import { licenseKey, useLicense } from '../licensing/data';
import { useWsId } from '../meta/data';

export function PlmSection({ title }: { title: string }) {
  const t = useT();
  return (
    <>
      <SettingsHead title={title} lead={t('settings.production.plm.hint')} />
      <Button asChild>
        <Link to="/plm">{t('settings.production.plm.openModule')}</Link>
      </Button>
    </>
  );
}

export function ProductionSection({ title }: { title: string }) {
  const t = useT();
  const isAdmin = useIsAdmin();
  const snap = useSnapshot();
  const api = useProductionApi();
  const ws = useWsId();
  const qc = useQueryClient();
  const license = useLicense().data;
  const togglePlm = useMutation({
    mutationFn: (plmEnabled: boolean) => api<ProductionSettings>('PATCH', '/production/settings', { plmEnabled }),
    onSuccess: async saved => {
      if (!saved) return;
      await qc.invalidateQueries({ queryKey: licenseKey(ws) });
      toast(t('settings.common.preferenceSaved'), { duration: 1500 });
    },
  });
  const toggleMarking = useMutation({
    mutationFn: (markingEnabled: boolean) => api<ProductionSettings>('PATCH', '/production/settings', { markingEnabled }),
    onSuccess: async saved => {
      if (!saved) return;
      await qc.invalidateQueries({ queryKey: licenseKey(ws) });
      toast(t('settings.common.preferenceSaved'), { duration: 1500 });
    },
  });
  const periods = usePeriods();
  const lock = usePeriodSettings();
  const savedMat = snap.data?.settings.materialPriceSource;
  const savedWaste = snap.data?.settings.wastePriceSource;
  // Выбор виден сразу, не дожидаясь ответа сервера; при ошибке возвращается сохранённое значение
  const [pickedMat, setPickedMat] = React.useState<MaterialPriceSource | null>(null);
  const [pickedWaste, setPickedWaste] = React.useState<WastePriceSource | null>(null);
  const currentMat = pickedMat ?? savedMat;
  const currentWaste = pickedWaste ?? savedWaste ?? 'purchase';
  // допустимое превышение передачи материалов, %: правится в поле, сохраняется при уходе из поля
  const savedOver = snap.data?.settings.materialOvertransferPct;
  const [over, setOver] = React.useState<string | null>(null);
  const saveOver = async () => {
    if (over === null) return;
    const v = over.trim() === '' ? '0' : over.trim();
    if (!(Number(v) >= 0)) return void toast.error(t('settings.production.overtransfer.invalid'));
    const ok = await api('PATCH', '/production/settings', { materialOvertransferPct: v });
    if (ok) toast(t('settings.production.overtransfer.saved'), { duration: 1500 });
    setOver(null);
  };

  const chooseMat = async (v: MaterialPriceSource) => {
    if (v === currentMat) return;
    setPickedMat(v);
    const ok = await api('PATCH', '/production/settings', { materialPriceSource: v });
    if (ok) toast(t('settings.production.priceSource.saved'), { duration: 1500 });
    setPickedMat(null);
  };
  const chooseWaste = async (v: WastePriceSource) => {
    if (v === currentWaste) return;
    setPickedWaste(v);
    const ok = await api('PATCH', '/production/settings', { wastePriceSource: v });
    if (ok) toast(t('settings.production.wastePriceSource.saved'), { duration: 1500 });
    setPickedWaste(null);
  };

  // в словаре ключ варианта — avgCost (camelCase), значение настройки — avg_cost
  const optKey = (v: MaterialPriceSource) => (v === 'avg_cost' ? 'avgCost' : v);
  const optTitle = (v: MaterialPriceSource) => t(`settings.production.priceSource.options.${optKey(v)}.title` as 'settings.production.priceSource.options.purchase.title');
  const optDesc = (v: MaterialPriceSource) => t(`settings.production.priceSource.options.${optKey(v)}.desc` as 'settings.production.priceSource.options.purchase.desc');
  const optWasteTitle = (v: WastePriceSource) => t(`settings.production.wastePriceSource.options.${v}.title` as 'settings.production.wastePriceSource.options.purchase.title');
  const optWasteDesc = (v: WastePriceSource) => t(`settings.production.wastePriceSource.options.${v}.desc` as 'settings.production.wastePriceSource.options.purchase.desc');

  return (
    <>
      <SettingsHead title={title} lead={t('settings.production.lead')} />
      {license?.plan.allModules && (
        <div className="sblock boxed">
          <SRow t={t('settings.production.plm.title')} d={t('settings.production.plm.hint')}>
            <Switch
              aria-label={t('settings.production.plm.title')}
              checked={snap.data?.settings.plmEnabled ?? false}
              disabled={!isAdmin || !snap.data || togglePlm.isPending || license.states.production.state !== 'active'}
              onChange={e => togglePlm.mutate(e.target.checked)}
            />
          </SRow>
          <SRow t={t('settings.production.marking.title')} d={t('settings.production.marking.hint')}>
            <Switch
              aria-label={t('settings.production.marking.title')}
              checked={snap.data?.settings.markingEnabled ?? false}
              disabled={!isAdmin || !snap.data || toggleMarking.isPending || license.states.production.state !== 'active'}
              onChange={e => toggleMarking.mutate(e.target.checked)}
            />
          </SRow>
        </div>
      )}
      <div className="sblock boxed">
        <h2>{t('settings.production.priceSource.title')}</h2>
        <p className="muted" style={{ margin: '4px 0 12px' }}>
          {t('settings.production.priceSource.hint')}
        </p>
        {snap.isPending ? (
          <Skeleton w="100%" h={90} />
        ) : (
          <div className="choice-cards" role="radiogroup" aria-label={t('settings.production.priceSource.aria')}>
            {MATERIAL_PRICE_SOURCES.map(v => (
              <label key={v} className={cn('choice-card', currentMat === v && 'on', !isAdmin && 'ro')}>
                <Radio className="sr-only" name="price-source" value={v} aria-label={optTitle(v)} checked={currentMat === v} disabled={!isAdmin} onChange={() => void chooseMat(v)} />
                <div className="t">{optTitle(v)}</div>
                <div className="d">{optDesc(v)}</div>
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="sblock boxed">
        <h2>{t('settings.production.wastePriceSource.title')}</h2>
        <p className="muted" style={{ margin: '4px 0 12px' }}>
          {t('settings.production.wastePriceSource.hint')}
        </p>
        {snap.isPending ? (
          <Skeleton w="100%" h={90} />
        ) : (
          <div className="choice-cards" role="radiogroup" aria-label={t('settings.production.wastePriceSource.aria')}>
            {WASTE_PRICE_SOURCES.map(v => (
              <label key={v} className={cn('choice-card', currentWaste === v && 'on', !isAdmin && 'ro')}>
                <Radio className="sr-only" name="waste-price-source" value={v} aria-label={optWasteTitle(v)} checked={currentWaste === v} disabled={!isAdmin} onChange={() => void chooseWaste(v)} />
                <div className="t">{optWasteTitle(v)}</div>
                <div className="d">{optWasteDesc(v)}</div>
              </label>
            ))}
          </div>
        )}
        {!isAdmin && (
          <Alert tone="info" className="mt-3">
            {t('settings.production.onlyAdmins')}
          </Alert>
        )}
      </div>
      <div className="sblock boxed">
        <h2>{t('settings.production.overtransfer.title')}</h2>
        <p className="muted" style={{ margin: '4px 0 12px' }}>
          {t('settings.production.overtransfer.hint')}
        </p>
        <Field label={t('settings.production.overtransfer.label')}>
          {p => <Input {...p} inputMode="decimal" disabled={!isAdmin || snap.isPending} value={over ?? String(Number(savedOver ?? 0))} onChange={e => setOver(e.target.value)} onBlur={() => void saveOver()} />}
        </Field>
      </div>
      <div className="sblock boxed">
        <h2>{t('settings.production.periodClosing.title')}</h2>
        <p className="muted" style={{ margin: '4px 0 12px' }}>
          {t('settings.production.periodClosing.hint')}
        </p>
        <div className="stack" style={{ gap: 10 }}>
          <Field label={t('settings.production.periodClosing.lockLabel')}>
            {p => (
              <div className="row" style={{ gap: 8 }}>
                <DateInput {...p} value={periods.data?.closedThrough ?? ''} disabled={!isAdmin} onChange={v => void lock.mutateAsync({ closedThrough: v || null }).catch(err => toast.error(err.message))} />
                <Button size="sm" disabled={!isAdmin || !periods.data?.closedThrough} onClick={() => void lock.mutateAsync({ closedThrough: null }).then(() => toast(t('settings.production.periodClosing.unlocked'), { duration: 1500 }))}>
                  {t('settings.production.periodClosing.unlock')}
                </Button>
              </div>
            )}
          </Field>
          <label className="srow">
            <div>
              <div className="t">{t('settings.production.periodClosing.moveLockTitle')}</div>
              <div className="d">{t('settings.production.periodClosing.moveLockHint')}</div>
            </div>
            <Toggle
              checked={periods.data?.closeMovesLock ?? false}
              label={t('settings.production.periodClosing.moveLockTitle')}
              onChange={v => void lock.mutateAsync({ closeMovesLock: v }).then(() => toast(t('settings.production.periodClosing.saved'), { duration: 1200 }))}
            />
          </label>
        </div>
        <p className="muted" style={{ margin: '10px 0 0' }}>
          <Link to="/production/closing" className="crm-link">
            {t('settings.production.periodClosing.openClosing')}
          </Link>
          {t('settings.production.periodClosing.openClosingHint')}
        </p>
      </div>
      <div className="sblock boxed">
        <h2>{t('settings.production.workCenters.title')}</h2>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          {t('settings.production.workCenters.hintStart')}
          <Link to="/work-centers" className="crm-link">
            {t('settings.production.workCenters.link')}
          </Link>
          {t('settings.production.workCenters.hintEnd')}
        </p>
      </div>
    </>
  );
}
