import { cancelarRecurrente, pausarRecurrente, reanudarRecurrente } from '../recurrentes';
import { materializeRecurring } from '../materializeRecurring';
import { applyDueRecurring } from '@/src/store/session';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useAuthStore } from '@/src/store/authStore';
import { mergeByIdLevels } from '@/src/store/mergeLevels';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import type { Group, RecurringExpense, User, Expense } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  startRelay: jest.fn(async () => {}), reiniciarSyncPorCambioDeCuenta: jest.fn(),
  schedulePublish: jest.fn(), deviceId: () => 'dev',
}));

const d = (m: number, day: number) => Date.UTC(2026, m - 1, day, 12);
const reloj = (at: number) => jest.setSystemTime(at);

const plantilla = (over: Partial<RecurringExpense> = {}) => ({
  id: 'r1', groupId: 'g1', description: 'Alquiler', amount: 30000, currency: 'ARS',
  paidById: 'ua', splitMode: 'equal', memberIds: ['ua', 'ub'], category: 'other',
  rule: { frequency: 'monthly', startDate: d(1, 10) },
  lastMaterializedAt: d(1, 10), isActive: true,
  createdAt: d(1, 10), createdById: 'ua', updatedAt: d(1, 10), isDeleted: false,
  ...over,
}) as RecurringExpense;

const grupo = (over: Partial<Group> = {}) =>
  ({ id: 'g1', name: 'Depto', memberIds: ['ua', 'ub'], currency: 'ARS', miembros: {},
    updatedAt: d(1, 1), isDeleted: false, ...over }) as unknown as Group;

const soy = (id: string) => useAuthStore.setState({ currentUser: { id } as User });
const tpl = () => useRecurringStore.getState().recurring[0]!;
const cuotas = () => useExpenseStore.getState().expenses.filter(e => !e.isDeleted);
/** El merge de un teléfono 1.0.7/1.0.9: `mergeByIdLevels` sin nada más. */
const mergeViejo = (local: RecurringExpense, remoto: RecurringExpense) =>
  mergeByIdLevels('recurring', [local], [remoto], Date.now())[0]!;
const delta = (recurring: RecurringExpense[], expenses: Expense[] = []) =>
  applyDelta({ version: 1, fromUserId: 'ub', timestamp: Date.now(), groups: [], expenses, payments: [], users: [], recurring }, 'ua');

beforeEach(() => {
  jest.useFakeTimers();
  reloj(d(1, 20));
  createSecureStorage('recurring').clearAll();
  createSecureStorage('expenses').clearAll();
  soy('ua');
  useGroupStore.setState({ groups: [grupo()] });
  useExpenseStore.setState({ expenses: [] });
  useRecurringStore.setState({ recurring: [] });
  useRecurringStore.getState().addRecurring(plantilla());
  jest.mocked(schedulePublish).mockClear();
});
afterEach(() => jest.useRealTimers());

describe('pausar y reanudar', () => {
  it('pausada no genera cuotas, y reanudar NO crea las del tiempo pausado', () => {
    expect(pausarRecurrente('r1')).toBe(true);
    reloj(d(4, 15));
    applyDueRecurring(Date.now());
    expect(cuotas()).toHaveLength(0);

    expect(reanudarRecurrente('r1')).toBe(true);
    applyDueRecurring(Date.now());
    expect(cuotas()).toHaveLength(0);

    reloj(d(5, 15));
    applyDueRecurring(Date.now());
    expect(cuotas().map(c => c.date)).toEqual([expect.any(Number)]);
  });

  it('publica el grupo, y un teléfono viejo recibe la pausa', () => {
    const viejo = tpl();
    reloj(d(2, 1));
    pausarRecurrente('r1');
    expect(schedulePublish).toHaveBeenCalledWith('g1');
    expect(mergeViejo(viejo, tpl()).isActive).toBe(false);
  });

  it('sólo el creador: otro miembro no pausa ni reanuda', () => {
    soy('ub');
    expect(pausarRecurrente('r1')).toBe(false);
    expect(tpl().isActive).toBe(true);
    useRecurringStore.setState({ recurring: [{ ...tpl(), isActive: false }] });
    expect(reanudarRecurrente('r1')).toBe(false);
    expect(tpl().isActive).toBe(false);
  });

  it('por qué: la pausa de un no-autor no le gana al merge de nadie', () => {
    const original = tpl();
    const pausadaPorOtro = { ...original, isActive: false, updatedAt: d(3, 1) };
    expect(mergeViejo(original, pausadaPorOtro).isActive).toBe(true);
  });

  it('la cuota que un teléfono sin enterarse creó durante la pausa queda anulada, aun después de reanudar', () => {
    const viejo = tpl();
    reloj(d(2, 1));
    pausarRecurrente('r1');
    reloj(d(3, 15));
    const atrasadas = materializeRecurring([viejo], Date.now()).expenses;
    expect(atrasadas).toHaveLength(2);

    reanudarRecurrente('r1');
    delta([], atrasadas);
    expect(cuotas()).toHaveLength(0);
  });
});

describe('cancelar', () => {
  it('cualquier miembro cancela, aunque el creador ya no esté en el grupo', () => {
    useGroupStore.setState({ groups: [grupo({ memberIds: ['ub'] })] });
    soy('ub');
    cancelarRecurrente('r1');
    expect(tpl().isDeleted).toBe(true);
    reloj(d(3, 15));
    applyDueRecurring(Date.now());
    expect(cuotas()).toHaveLength(0);
  });

  it('las cuotas anteriores quedan', () => {
    reloj(d(2, 15));
    applyDueRecurring(Date.now());
    cancelarRecurrente('r1');
    delta([tpl()]);
    expect(cuotas()).toHaveLength(1);
  });

  it('un teléfono viejo que materializa sin haberse enterado no la resucita, y termina cancelada en los dos', () => {
    let viejo = tpl();
    reloj(d(2, 1));
    cancelarRecurrente('r1');

    reloj(d(2, 15));
    const r = materializeRecurring([viejo], Date.now());
    viejo = { ...viejo, lastMaterializedAt: r.updatedTemplates[0]!.lastMaterializedAt, updatedAt: Date.now() };
    jest.mocked(schedulePublish).mockClear();

    delta([viejo], r.expenses);
    expect(tpl().isDeleted).toBe(true);
    expect(cuotas()).toHaveLength(0);
    expect(schedulePublish).toHaveBeenCalledWith('g1');
    // El teléfono viejo recibe la baja y las cuotas anuladas.
    expect(mergeViejo(viejo, tpl()).isDeleted).toBe(true);
    const suyas = mergeByIdLevels('expense', r.expenses, useExpenseStore.getState().expenses, Date.now());
    expect(suyas.every(e => e.isDeleted)).toBe(true);
  });

  it('el teléfono que todavía no sabía acepta la baja ajena aunque la suya sea más nueva', () => {
    const viva = tpl();
    const bajaVieja = { ...viva, isDeleted: true, cancelledAt: d(1, 21), updatedAt: d(1, 21) };
    useRecurringStore.setState({ recurring: [{ ...viva, updatedAt: d(2, 1) }] });
    reloj(d(2, 2));
    delta([bajaVieja]);
    expect(tpl().isDeleted).toBe(true);
    expect(tpl().updatedAt).toBeGreaterThan(d(2, 1));
  });

  it('una cuota restaurada a mano no se vuelve a anular', () => {
    cancelarRecurrente('r1');
    reloj(d(3, 1));
    const [cuota] = materializeRecurring([plantilla()], Date.now()).expenses;
    useExpenseStore.setState({ expenses: [{ ...cuota!, restoredById: 'ub' }] });
    delta([]);
    expect(cuotas()).toHaveLength(1);
  });
});

describe('grupo borrado (PLA-8)', () => {
  it('no materializa, y si vuelve a estar vivo se ponen al día las cuotas pendientes', () => {
    reloj(d(3, 15));
    useGroupStore.setState({ groups: [grupo({ isDeleted: true })] });
    applyDueRecurring(Date.now());
    expect(cuotas()).toHaveLength(0);
    expect(tpl().lastMaterializedAt).toBe(d(1, 10));

    useGroupStore.setState({ groups: [grupo()] });
    applyDueRecurring(Date.now());
    expect(cuotas()).toHaveLength(2);
  });
});
