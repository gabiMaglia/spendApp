import {
  metricasDelMes, monedasConDatos, monedaInicial, mesAnteriorDe, type FuentesMetricas,
} from '@/src/algorithms/metricasDelMes';
import { useAuthStore } from '@/src/store/authStore';
import { recargarAlias, restaurarAlias } from '@/src/store/identityAlias';
import type { Expense, Group, PersonalEntry, User } from '@/src/types/models';

const YO = 'u_yo';
const NOV = (dia: number) => new Date(2026, 10, dia, 12, 0).getTime();
const OCT = (dia: number) => new Date(2026, 9, dia, 12, 0).getTime();

const grupo = (id: string, extra: Partial<Group> = {}): Group => ({
  id, name: id, memberIds: [YO, 'u_sofi'], miembros: {} as Group['miembros'],
  currency: 'ARS', createdAt: 0, createdById: YO, updatedAt: 0, isDeleted: false, ...extra,
} as Group);

const gasto = (id: string, extra: Partial<Expense> = {}): Expense => ({
  id, groupId: 'g1', description: id, amount: 10_000, currency: 'ARS',
  paidById: 'u_sofi', splitMode: 'equal', category: 'food',
  splits: [{ userId: YO, amount: 5_000, isPaid: false }, { userId: 'u_sofi', amount: 5_000, isPaid: false }],
  date: NOV(10), createdAt: NOV(10), createdById: 'u_sofi', updatedAt: NOV(10), isDeleted: false,
  ...extra,
} as Expense);

const personal = (id: string, extra: Partial<PersonalEntry> = {}): PersonalEntry => ({
  id, kind: 'expense', description: id, amount: 3_000, currency: 'ARS', category: 'shopping',
  date: NOV(3), createdAt: NOV(3), updatedAt: NOV(3), isDeleted: false, ...extra,
} as PersonalEntry);

const fuentes = (p: Partial<FuentesMetricas> = {}): FuentesMetricas => ({
  expenses: [], personalEntries: [], groups: [grupo('g1')], archivedIds: [], me: YO, ...p,
});

describe('mesAnteriorDe', () => {
  it('resta un mes y cruza el año', () => {
    expect(mesAnteriorDe('2026-11')).toBe('2026-10');
    expect(mesAnteriorDe('2026-01')).toBe('2025-12');
  });
});

describe('metricasDelMes', () => {
  it('suma mi split de los gastos de grupo y mis gastos personales del mes', () => {
    const m = metricasDelMes(fuentes({ expenses: [gasto('e1')], personalEntries: [personal('p1')] }), '2026-11', 'ARS');
    expect(m.loQueTeToco).toBe(8_000);
  });

  it('un gasto donde no participo aporta 0', () => {
    const ajeno = gasto('e1', { splits: [{ userId: 'u_sofi', amount: 10_000, isPaid: false }] });
    expect(metricasDelMes(fuentes({ expenses: [ajeno] }), '2026-11', 'ARS').loQueTeToco).toBe(0);
  });

  it('excluye borrados, otra moneda, otro mes, grupos archivados o ajenos', () => {
    const f = fuentes({
      groups: [grupo('g1'), grupo('g2'), grupo('g3', { memberIds: ['u_otro'] })],
      archivedIds: ['g2'],
      expenses: [
        gasto('borrado', { isDeleted: true }),
        gasto('usd', { currency: 'USD' }),
        gasto('octubre', { date: OCT(20) }),
        gasto('archivado', { groupId: 'g2' }),
        gasto('ajeno', { groupId: 'g3' }),
      ],
    });
    expect(metricasDelMes(f, '2026-11', 'ARS').loQueTeToco).toBe(0);
  });

  it('de lo personal sólo cuentan los gastos: no ingresos, saldados, arrastres ni réplicas viejas', () => {
    const f = fuentes({ personalEntries: [
      personal('in', { kind: 'income', category: 'salary' }),
      personal('out', { kind: 'payment_out' }),
      personal('pin', { kind: 'payment_in' }),
      personal('carry', { kind: 'carryover' }),
      personal('rep', { kind: 'group_replicated' }),
      personal('borrado', { isDeleted: true }),
    ] });
    expect(metricasDelMes(f, '2026-11', 'ARS').loQueTeToco).toBe(0);
  });

  it('respeta los bordes del mes en hora local', () => {
    const f = fuentes({ personalEntries: [
      personal('primero', { date: new Date(2026, 10, 1, 0, 0).getTime() }),
      personal('ultimo', { date: new Date(2026, 10, 30, 23, 59).getTime() }),
      personal('diciembre', { date: new Date(2026, 11, 1, 0, 0).getTime() }),
    ] });
    expect(metricasDelMes(f, '2026-11', 'ARS').loQueTeToco).toBe(6_000);
  });

  it('calcula el mes anterior con la misma regla', () => {
    const f = fuentes({ expenses: [gasto('nov'), gasto('oct', { date: OCT(5) })] });
    const m = metricasDelMes(f, '2026-11', 'ARS');
    expect(m.loQueTeToco).toBe(5_000);
    expect(m.mesAnterior).toBe(5_000);
  });

  it('agrupa por categoría de mayor a menor, y desde la sexta en «otras»', () => {
    const cats = ['food', 'transport', 'accommodation', 'entertainment', 'utilities', 'health', 'taxes'] as const;
    const f = fuentes({ personalEntries: cats.map((c, i) => personal(c, { category: c, amount: (7 - i) * 1_000 })) });
    const m = metricasDelMes(f, '2026-11', 'ARS');
    expect(m.categorias.map(c => c.categoria)).toEqual(['food', 'transport', 'accommodation', 'entertainment', 'utilities', 'otras']);
    expect(m.categorias[5].monto).toBe(3_000);
  });

  it('con 6 categorías o menos no hay «otras»', () => {
    const f = fuentes({ personalEntries: [personal('a', { category: 'food' }), personal('b', { category: 'health' })] });
    expect(metricasDelMes(f, '2026-11', 'ARS').categorias.map(c => c.categoria)).toEqual(['food', 'health']);
  });

  it('reparte en 4 semanas por día del mes; la última llega al fin de mes', () => {
    const f = fuentes({ personalEntries: [1, 8, 15, 22, 31].map(d => personal(`d${d}`, { date: new Date(2026, 9, d, 12).getTime() })) });
    expect(metricasDelMes(f, '2026-10', 'ARS').semanas).toEqual([3_000, 3_000, 3_000, 6_000]);
  });

  it('mes sin datos devuelve todo en 0 y sin categorías', () => {
    expect(metricasDelMes(fuentes(), '2026-11', 'ARS')).toEqual({ loQueTeToco: 0, mesAnterior: 0, categorias: [], semanas: [0, 0, 0, 0] });
  });
});

describe('metricasDelMes con identidades viejas', () => {
  const VIEJA = 'apple:vieja';
  afterEach(() => {
    restaurarAlias([]);
    useAuthStore.setState({ currentUser: null });
    recargarAlias();
  });

  it('mi split bajo una identidad vieja también cuenta', () => {
    useAuthStore.setState({ currentUser: { id: YO, name: 'Yo' } as User });
    recargarAlias();
    restaurarAlias([VIEJA]);
    const e = gasto('e1', { splits: [{ userId: VIEJA, amount: 4_000, isPaid: false }, { userId: 'u_sofi', amount: 6_000, isPaid: false }] });
    expect(metricasDelMes(fuentes({ expenses: [e] }), '2026-11', 'ARS').loQueTeToco).toBe(4_000);
  });
});

describe('monedasConDatos / monedaInicial', () => {
  it('lista las monedas con algo que me tocó en el mes, de mayor a menor monto', () => {
    const f = fuentes({ personalEntries: [
      personal('ars', { amount: 1_000 }),
      personal('eur', { currency: 'EUR', amount: 5_000 }),
      personal('usd-oct', { currency: 'USD', date: OCT(1) }),
    ] });
    expect(monedasConDatos(f, '2026-11')).toEqual(['EUR', 'ARS']);
  });

  it('arranca en la moneda del presupuesto si tiene datos; si no, en la primera', () => {
    expect(monedaInicial(['EUR', 'ARS'], 'ARS')).toBe('ARS');
    expect(monedaInicial(['EUR', 'ARS'], 'USD')).toBe('EUR');
    expect(monedaInicial(['EUR'], null)).toBe('EUR');
    expect(monedaInicial([], 'ARS')).toBeNull();
  });
});
