import { quienPone, gruposConGasto } from '@/src/algorithms/quienPone';
import { useAuthStore } from '@/src/store/authStore';
import { recargarAlias, restaurarAlias } from '@/src/store/identityAlias';
import type { Expense, Group, User } from '@/src/types/models';

const YO = 'u_yo';
const NOV = new Date(2026, 10, 10, 12).getTime();
const OCT = new Date(2026, 9, 10, 12).getTime();

const grupo = (id: string, name: string, extra: Partial<Group> = {}): Group => ({
  id, name, memberIds: [YO, 'u_sofi', 'u_martin'], miembros: {} as Group['miembros'],
  currency: 'ARS', createdAt: 0, createdById: YO, updatedAt: 0, isDeleted: false, ...extra,
} as Group);

const gasto = (id: string, extra: Partial<Expense> = {}): Expense => ({
  id, groupId: 'g1', description: id, amount: 9_000, currency: 'ARS', paidById: 'u_sofi',
  splitMode: 'equal', category: 'food',
  splits: [YO, 'u_sofi', 'u_martin'].map(userId => ({ userId, amount: 3_000, isPaid: false })),
  date: NOV, createdAt: NOV, createdById: 'u_sofi', updatedAt: NOV, isDeleted: false, ...extra,
} as Expense);

describe('quienPone', () => {
  it('por persona: lo que pagó y lo que le toca, ordenado por lo que pagó', () => {
    const filas = quienPone([gasto('a'), gasto('b', { paidById: YO, amount: 3_000,
      splits: [YO, 'u_sofi', 'u_martin'].map(userId => ({ userId, amount: 1_000, isPaid: false })) })], 'g1', '2026-11', 'ARS', YO);
    expect(filas).toEqual([
      { userId: 'u_sofi', pago: 9_000, leToca: 4_000 },
      { userId: YO, pago: 3_000, leToca: 4_000 },
      { userId: 'u_martin', pago: 0, leToca: 4_000 },
    ]);
  });

  it('con varios pagadores reparte lo pagado entre ellos', () => {
    const e = gasto('a', { payers: [{ userId: 'u_sofi', amount: 6_000 }, { userId: YO, amount: 3_000 }] } as Partial<Expense>);
    const filas = quienPone([e], 'g1', '2026-11', 'ARS', YO);
    expect(filas.find(f => f.userId === 'u_sofi')?.pago).toBe(6_000);
    expect(filas.find(f => f.userId === YO)?.pago).toBe(3_000);
  });

  it('quien pagó sin participar aparece con le toca 0', () => {
    const e = gasto('a', { paidById: 'u_caro' });
    expect(quienPone([e], 'g1', '2026-11', 'ARS', YO).find(f => f.userId === 'u_caro')).toEqual({ userId: 'u_caro', pago: 9_000, leToca: 0 });
  });

  it('ignora otro grupo, otro mes, otra moneda y borrados', () => {
    const filas = quienPone([
      gasto('otro', { groupId: 'g2' }), gasto('oct', { date: OCT }),
      gasto('usd', { currency: 'USD' }), gasto('borrado', { isDeleted: true }),
    ], 'g1', '2026-11', 'ARS', YO);
    expect(filas).toEqual([]);
  });
});

describe('quienPone con identidades viejas', () => {
  const VIEJA = 'apple:vieja';
  afterEach(() => {
    restaurarAlias([]);
    useAuthStore.setState({ currentUser: null });
    recargarAlias();
  });

  it('mi identidad vieja y la actual son una sola fila, con el id activo', () => {
    useAuthStore.setState({ currentUser: { id: YO, name: 'Yo' } as User });
    recargarAlias();
    restaurarAlias([VIEJA]);
    const e = gasto('a', {
      paidById: VIEJA,
      splits: [
        { userId: VIEJA, amount: 3_000, isPaid: false },
        { userId: YO, amount: 3_000, isPaid: false },
        { userId: 'u_sofi', amount: 3_000, isPaid: false },
      ],
    });
    const filas = quienPone([e], 'g1', '2026-11', 'ARS', YO);
    expect(filas.filter(f => f.userId === YO || f.userId === VIEJA)).toEqual([{ userId: YO, pago: 9_000, leToca: 6_000 }]);
  });
});

describe('gruposConGasto', () => {
  it('lista mis grupos con gasto en el mes y la moneda, de mayor a menor', () => {
    const f = {
      groups: [grupo('g1', 'Bariloche'), grupo('g2', 'Asado'), grupo('g3', 'Río', { currency: 'BRL' }), grupo('g4', 'Ajeno', { memberIds: ['u_x'] })],
      archivedIds: [], me: YO,
      expenses: [gasto('a'), gasto('b', { groupId: 'g2', amount: 20_000 }), gasto('c', { groupId: 'g3', currency: 'BRL' }), gasto('d', { groupId: 'g4' })],
    };
    expect(gruposConGasto(f, '2026-11', 'ARS')).toEqual([
      { id: 'g2', name: 'Asado', total: 20_000 },
      { id: 'g1', name: 'Bariloche', total: 9_000 },
    ]);
  });

  it('empate: por nombre', () => {
    const f = { groups: [grupo('g1', 'Zeta'), grupo('g2', 'Alfa')], archivedIds: [], me: YO,
      expenses: [gasto('a'), gasto('b', { groupId: 'g2' })] };
    expect(gruposConGasto(f, '2026-11', 'ARS').map(g => g.name)).toEqual(['Alfa', 'Zeta']);
  });

  it('sin gastos: lista vacía', () => {
    expect(gruposConGasto({ groups: [grupo('g1', 'B')], archivedIds: [], me: YO, expenses: [] }, '2026-11', 'ARS')).toEqual([]);
  });
});
