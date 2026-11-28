/* Бригады (свои и внешние подрядчики) + списание материалов и начисление часов техники по норме в смене объекта. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { addMember, Client } from './helpers';

let owner: Client;
let foreman: Client;
let foremanId = '';
let inspectorId = '';
let other: Client;

const mk = async (c: Client, path: string, body: Record<string, unknown> = {}) => {
  const r = await c.post(path, body);
  if (r.status >= 300) throw new Error(`${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};
const uid = () => crypto.randomUUID();

beforeAll(async () => {
  owner = new Client();
  await owner.signup({ workspaceName: 'Brigades Shift WS' });
  foreman = await addMember(owner, 'member');
  const inspector = await addMember(owner, 'member');
  const membersList = (await owner.get('/members')).body.items as { id: string; email: string }[];
  foremanId = membersList.find(m => m.email === foreman.user!.email)!.id;
  inspectorId = membersList.find(m => m.email === inspector.user!.email)!.id;
  other = new Client();
  await other.signup({ workspaceName: 'Other Brigades WS' });
});

describe('справочник бригад и дневной отчёт с материалами и техникой', () => {
  test('CRUD бригад: своя и внешняя подрядная с контрагентом, старшим, проверяющим и составом', async () => {
    const contractor = await mk(owner, '/companies', { name: 'ООО ПодрядСтрой' });
    const w1 = await mk(owner, '/members/workers', { name: 'Иванов И.И.', personnelNumber: 'Б-01' });

    const ext = await mk(owner, '/brigades', {
      name: 'Бригада земляных работ №1',
      isExternal: true,
      counterpartyId: contractor.id,
      leadName: 'Петров П.П.',
      inspectorMemberId: inspectorId,
      memberIds: [w1.id],
      note: 'Подряд на траншеи',
    });
    expect(ext.isExternal).toBe(true);
    expect(ext.counterpartyName).toBe('ООО ПодрядСтрой');
    expect(ext.leadName).toBe('Петров П.П.');
    expect(ext.inspectorMemberId).toBe(inspectorId);
    expect(ext.memberIds).toEqual([w1.id]);

    const own = await mk(owner, '/brigades', {
      name: 'Своя электромонтажная',
      isExternal: false,
      leadMemberId: foremanId,
      memberIds: [w1.id],
    });
    expect(own.isExternal).toBe(false);
    expect(own.leadMemberId).toBe(foremanId);

    // Фильтр по внешним
    const extList = (await owner.get('/brigades?external=true')).body.items as any[];
    expect(extList.map(b => b.id)).toEqual([ext.id]);

    // Изоляция арендаторов
    const otherList = (await other.get('/brigades')).body.items as any[];
    expect(otherList).toHaveLength(0);

    // Архив и восстановление
    const del = await owner.del(`/brigades/${own.id}`);
    expect(del.status).toBe(200);
    const active = (await owner.get('/brigades')).body.items as any[];
    expect(active.some(b => b.id === own.id)).toBe(false);
    const restored = await mk(owner, `/brigades/${own.id}/restore`);
    expect(restored.archivedAt).toBeNull();
  });

  test('отчёт за день: укладка кабеля (списание со склада), копка траншеи (500 из 3000 м), вывоз 45 м³ грунта (техника по норме) + откат', async () => {
    const wh = await mk(owner, '/warehouses', { name: 'Склад объекта Кабель' });
    const contractor = await mk(owner, '/companies', { name: 'ООО КабельМонтаж' });
    const supplier = await mk(owner, '/companies', { name: 'Поставщик кабеля' });
    const cable = await mk(owner, '/products', { name: 'Кабель ВВГнг 3х2.5', sku: 'CAB-1', kind: 'goods', unitCode: '006' });

    // Приходуем 2500 м кабеля на склад объекта
    const receipt = await mk(owner, '/documents', {
      type: 'receipt',
      counterpartyId: supplier.id,
      warehouseId: wh.id,
      date: '2026-11-01',
      priceIncludesVat: false,
      lines: [{ productId: cable.id, qty: '2500', price: '100', discountPct: '0' }],
    });
    await mk(owner, `/documents/${receipt.id}/post`);

    // Машина в Автопарке с моточасами и часовой ставкой 2500 руб/ч
    const excavator = await mk(owner, '/fleet/vehicles', {
      plate: 'А123ВС77',
      name: 'Самосвал КАМАЗ',
      kind: 'truck',
      meterType: 'engine_hours',
      engineHours: '100',
      hourlyRate: '2500',
    });

    // Подрядная бригада
    const brigade = await mk(owner, '/brigades', {
      name: 'Подрядная бригада №2',
      isExternal: true,
      counterpartyId: contractor.id,
      leadName: 'Сидоров С.С.',
      inspectorMemberId: inspectorId,
    });

    // Объект со складом и согласованной сметой: траншея 3000 м, вывоз грунта 200 м³ (норма техники 0.2 ч/м³)
    const obj = await mk(owner, '/objects', { number: 'ОБ-КБЛ-1', name: 'Линия 10 кВ', warehouseId: wh.id, foremen: [foremanId] });
    const est = await mk(owner, `/objects/${obj.id}/estimates`, { name: 'Основная смета' });
    const trenchId = uid();
    const soilId = uid();
    const putEst = await owner.put(`/estimates/${est.id}/items`, {
      sections: [],
      items: [
        { id: trenchId, kind: 'work', name: 'Копка траншеи', unitCode: '006', qty: '3000', price: '500', costPrice: '300', laborHours: '0.1', equipmentHoursNorm: '0' },
        { id: soilId, kind: 'work', name: 'Вывоз грунта', unitCode: '113', qty: '200', price: '1000', costPrice: '600', laborHours: '0', equipmentHoursNorm: '0.2' },
      ],
    });
    expect(putEst.status).toBe(200);
    await mk(owner, `/estimates/${est.id}/approve`);

    // Открываем смену на подрядную бригаду (проверяющий подставляется из карточки бригады)
    const shift = await mk(foreman, `/objects/${obj.id}/shifts`, { workDate: '2026-11-10', brigadeId: brigade.id });
    expect(shift.brigadeId).toBe(brigade.id);
    expect(shift.brigadeIsExternal).toBe(true);
    expect(shift.inspectorId).toBe(inspectorId);

    // Сохраняем отчёт за день:
    // - 500 м траншеи и 45 м³ вывоза грунта
    // - списание 1000 м (1 км) кабеля
    // - техника на вывоз 45 м³ (часы не передаём — должны посчитаться по норме позиции сметы 45 × 0.2 = 9.00 ч)
    const save = await foreman.put(`/shifts/${shift.id}`, {
      volumes: [
        { estimateItemId: trenchId, qty: '500' },
        { estimateItemId: soilId, qty: '45' },
      ],
      materials: [{ productId: cable.id, qty: '1000', note: 'Укладка 1 км кабеля' }],
      equipment: [{ vehicleId: excavator.id, estimateItemId: soilId, volumeQty: '45' }],
    });
    expect(save.status).toBe(200);
    expect(save.body.equipment).toHaveLength(1);
    expect(save.body.equipment[0].hours).toBe('9.00');

    // Подтверждаем смену
    const confirmed = await mk(foreman, `/shifts/${shift.id}/confirm`);
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.writeOffDocument).not.toBeNull();
    expect(confirmed.writeOffDocument.status).toBe('posted');

    // 1. Объём работ в смете списался: 500 из 3000 м и 45 из 200 м³
    const estAfter = (await owner.get(`/estimates/${est.id}`)).body;
    const trenchAfter = estAfter.items.find((i: any) => i.id === trenchId);
    const soilAfter = estAfter.items.find((i: any) => i.id === soilId);
    expect(Number(trenchAfter.doneQty)).toBe(500);
    expect(Number(soilAfter.doneQty)).toBe(45);

    // 2. Остаток кабеля на складе объекта уменьшился на 1000 м (2500 -> 1500)
    const stock = (await owner.get(`/stock/balances?warehouseId=${wh.id}`)).body.items as any[];
    const cableStock = stock.find(s => s.productId === cable.id);
    expect(Number(cableStock.qty)).toBe(1500);

    // 3. Наработка техники выросла на 9.00 моточасов (100 -> 109), стоимость 9 × 2500 = 22500 попала в бюджет объекта (other)
    const vehAfter = (await owner.get(`/fleet/vehicles/${excavator.id}`)).body;
    expect(Number(vehAfter.engineHours)).toBe(109);
    const budget = (await owner.get(`/objects/${obj.id}/budget`)).body;
    expect(Number(budget.categories.material.fact)).toBe(100000); // 1000 × 100
    expect(Number(budget.categories.other.fact)).toBe(22500); // 9 × 2500

    // 4. Отмена подтверждения откатывает объёмы, списание и моточасы
    const unconf = await mk(owner, `/shifts/${shift.id}/unconfirm`, { reason: 'Ошибка ввода объёма' });
    expect(unconf.status).toBe('draft');
    expect(unconf.writeOffDocument).toBeNull();

    const estRolled = (await owner.get(`/estimates/${est.id}`)).body;
    expect(Number(estRolled.items.find((i: any) => i.id === trenchId).doneQty)).toBe(0);
    const stockRolled = (await owner.get(`/stock/balances?warehouseId=${wh.id}`)).body.items as any[];
    expect(Number(stockRolled.find(s => s.productId === cable.id).qty)).toBe(2500);
    const vehRolled = (await owner.get(`/fleet/vehicles/${excavator.id}`)).body;
    expect(Number(vehRolled.engineHours)).toBe(100);
  });

  test('дневное планирование из сметы на период и подтверждение факта с корректировкой +/− в смене', async () => {
    const wh = await mk(owner, '/warehouses', { name: 'Склад плана' });
    const supplier = await mk(owner, '/companies', { name: 'Поставщик плана' });
    const cable = await mk(owner, '/products', { name: 'Кабель План', sku: 'CAB-PLAN', kind: 'goods', unitCode: '006' });
    const receipt = await mk(owner, '/documents', {
      type: 'receipt',
      counterpartyId: supplier.id,
      warehouseId: wh.id,
      date: '2026-11-01',
      priceIncludesVat: false,
      lines: [{ productId: cable.id, qty: '5000', price: '50', discountPct: '0' }],
    });
    await mk(owner, `/documents/${receipt.id}/post`);

    const truck = await mk(owner, '/fleet/vehicles', {
      plate: 'В777ОР77',
      name: 'Экскаватор JCB',
      kind: 'special',
      meterType: 'engine_hours',
      engineHours: '50',
      hourlyRate: '3000',
    });
    const brigade = await mk(owner, '/brigades', { name: 'Бригада План-Факт', isExternal: false, inspectorMemberId: inspectorId });
    const obj = await mk(owner, '/objects', { number: 'ОБ-ПЛАН-1', name: 'Трасса', warehouseId: wh.id, foremen: [foremanId] });
    const est = await mk(owner, `/objects/${obj.id}/estimates`, { name: 'Смета трассы' });
    const trenchId = uid();
    const cableItemId = uid();
    await owner.put(`/estimates/${est.id}/items`, {
      sections: [],
      items: [
        { id: trenchId, kind: 'work', name: 'Траншея', unitCode: '006', qty: '1000', price: '400', costPrice: '200', laborHours: '0', equipmentHoursNorm: '0.02' },
        { id: cableItemId, kind: 'material', name: 'Кабель План', productId: cable.id, unitCode: '006', qty: '500', price: '80', costPrice: '50', laborHours: '0', equipmentHoursNorm: '0' },
      ],
    });
    await mk(owner, `/estimates/${est.id}/approve`);

    // Генерируем план на 5 рабочих дней (granularity: 'day', пн 2026-11-16 .. пт 2026-11-20): 200 м траншеи/день, 100 м кабеля/день, 4.00 ч техники/день
    const gen = await mk(owner, `/objects/${obj.id}/work-plan/generate`, {
      from: '2026-11-16',
      to: '2026-11-20',
      granularity: 'day',
      brigadeId: brigade.id,
      defaultVehicleId: truck.id,
      skipWeekends: true,
      onlyRemaining: true,
    });
    expect(gen.days).toBe(5);
    expect(gen.created).toBe(15); // 5 дней × (работа + техника + материал)

    // Бригадир открывает смену на 2026-11-16 и сразу видит свой план на этот день
    const sh = await mk(foreman, `/objects/${obj.id}/shifts`, { workDate: '2026-11-16', brigadeId: brigade.id });
    expect(sh.dayPlan.volumes).toHaveLength(1);
    expect(Number(sh.dayPlan.volumes[0].plannedQty)).toBe(200);
    expect(sh.dayPlan.materials).toHaveLength(1);
    expect(Number(sh.dayPlan.materials[0].plannedQty)).toBe(100);
    expect(sh.dayPlan.equipment).toHaveLength(1);
    expect(Number(sh.dayPlan.equipment[0].plannedHours)).toBe(4);

    // Бригадир подтверждает факт с корректировкой: траншея +20 м (220 вместо 200), кабель и техника по плану
    await foreman.put(`/shifts/${sh.id}`, {
      volumes: [{ estimateItemId: trenchId, qty: '220' }],
      materials: [{ productId: cable.id, qty: '100' }],
      equipment: [{ vehicleId: truck.id, estimateItemId: trenchId, volumeQty: '200', hoursNorm: '0.02', hours: '4' }],
    });
    await mk(foreman, `/shifts/${sh.id}/confirm`);

    // В плане работ за 2026-11-16 виден и план, и факт
    const planRows = (await owner.get(`/objects/${obj.id}/work-plan?from=2026-11-16&to=2026-11-16`)).body.items as any[];
    const volRow = planRows.find(r => r.kind === 'volume');
    const matRow = planRows.find(r => r.kind === 'material');
    const eqRow = planRows.find(r => r.kind === 'equipment');
    expect(Number(volRow.plannedQty)).toBe(200);
    expect(Number(volRow.actualQty)).toBe(220);
    expect(volRow.completionPct).toBe('110.0');
    expect(Number(matRow.actualQty)).toBe(100);
    expect(Number(eqRow.actualHours)).toBe(4);
  });

  test('недельное планирование (по умолчанию) и расчёт факта как % от недельной нормы по нескольким сменам', async () => {
    const brigade = await mk(owner, '/brigades', { name: 'Недельная бригада', isExternal: true, inspectorMemberId: inspectorId });
    const obj = await mk(owner, '/objects', { number: 'ОБ-НЕД-1', name: 'Объект неделя', foremen: [foremanId] });
    const est = await mk(owner, `/objects/${obj.id}/estimates`, { name: 'Смета недели' });
    const trenchId = uid();
    await owner.put(`/estimates/${est.id}/items`, {
      sections: [],
      items: [{ id: trenchId, kind: 'work', name: 'Траншея недельная', unitCode: '006', qty: '2000', price: '400', costPrice: '200', laborHours: '0', equipmentHoursNorm: '0' }],
    });
    await mk(owner, `/estimates/${est.id}/approve`);

    // Генерируем план на 2 недели (пн 2026-11-16 .. вс 2026-11-29): по 1000 м на каждую неделю
    const gen = await mk(owner, `/objects/${obj.id}/work-plan/generate`, {
      from: '2026-11-16',
      to: '2026-11-29',
      brigadeId: brigade.id,
    });
    expect(gen.granularity).toBe('week');
    expect(gen.periods).toBe(2);
    expect(gen.created).toBe(2);

    // День 1 недели (пн): выполнили 250 м → 25.0% от недельной нормы 1000 м
    const sh1 = await mk(foreman, `/objects/${obj.id}/shifts`, { workDate: '2026-11-16', brigadeId: brigade.id });
    expect(sh1.dayPlan.isWeekly).toBe(true);
    expect(sh1.dayPlan.periodStart).toBe('2026-11-16');
    expect(sh1.dayPlan.periodEnd).toBe('2026-11-22');
    expect(Number(sh1.dayPlan.volumes[0].plannedQty)).toBe(1000);
    await foreman.put(`/shifts/${sh1.id}`, { volumes: [{ estimateItemId: trenchId, qty: '250' }] });
    await mk(foreman, `/shifts/${sh1.id}/confirm`);

    // День 2 недели (ср): бригадир открывает смену и видит, что уже выполнено 250 м (25.0%), осталось 750 м
    const sh2 = await mk(foreman, `/objects/${obj.id}/shifts`, { workDate: '2026-11-18', brigadeId: brigade.id });
    expect(Number(sh2.dayPlan.volumes[0].actualQty)).toBe(250);
    expect(Number(sh2.dayPlan.volumes[0].remainingQty)).toBe(750);
    expect(sh2.dayPlan.volumes[0].completionPct).toBe('25.0');

    // Выполнили ещё 400 м → итого за неделю 650 м = 65.0%
    await foreman.put(`/shifts/${sh2.id}`, { volumes: [{ estimateItemId: trenchId, qty: '400' }] });
    await mk(foreman, `/shifts/${sh2.id}/confirm`);

    const planRows = (await owner.get(`/objects/${obj.id}/work-plan?from=2026-11-16&to=2026-11-29`)).body.items as any[];
    expect(planRows).toHaveLength(2);
    expect(planRows[0].planDate).toBe('2026-11-16');
    expect(planRows[0].planEndDate).toBe('2026-11-22');
    expect(Number(planRows[0].actualQty)).toBe(650);
    expect(planRows[0].completionPct).toBe('65.0');
    expect(planRows[1].completionPct).toBe('0.0');
  });
});
