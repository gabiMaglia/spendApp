import { traspasarGrupo } from '../groupTraspaso';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { Group, Expense, Payment } from '@/src/types/models';

/** ARQ-4 (T-325): el traspaso escribe y sincroniza el saldo; lo borrado no entra. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'dev', startRelay: jest.fn(),
  announceGroupToContacts: jest.fn(),
}));
jest.mock('@/src/services/notifications', () => ({
  announceRecurringTraspasoBlocked: jest.fn().mockResolvedValue(1),
}));

const viejo: Group = {
  id: 'g-viejo', name: 'Viaje', currency: 'ARS', memberIds: ['ana', 'beto'],
  miembros: { ana: { estado: 'in', at: 0 }, beto: { estado: 'in', at: 1 } },
  createdAt: 1_000, updatedAt: 1_000, isDeleted: false, createdById: 'ana',
};

const gasto = (id: string, amount: number, isDeleted: boolean): Expense => ({
  id, groupId: viejo.id, description: 'x', amount, currency: 'ARS', paidById: 'ana',
  splits: [{ userId: 'beto', amount, isPaid: false }], splitMode: 'custom', category: 'other',
  date: 1_000, createdAt: 1_000, updatedAt: 1_000, createdById: 'ana', isDeleted,
});

const pago = (id: string, amount: number, isDeleted: boolean): Payment => ({
  id, groupId: viejo.id, fromUserId: 'beto', toUserId: 'ana', amount, currency: 'ARS',
  date: 1_000, createdAt: 1_000, createdById: 'beto', updatedAt: 1_000, isDeleted,
});

beforeEach(() => {
  (['groups', 'expenses', 'payments'] as const).forEach(b => createSecureStorage(b).clearAll());
  useGroupStore.setState({ groups: [viejo] });
  useExpenseStore.setState({ expenses: [gasto('vivo', 20_000, false), gasto('borrado', 7_000, true)] });
  usePaymentStore.setState({ payments: [pago('vivo', 5_000, false), pago('borrado', 3_000, true)] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
  useRecurringStore.setState({ recurring: [] });
});

it('el saldo trasladado ignora gastos y pagos borrados', () => {
  const nuevo = traspasarGrupo(viejo, 'Saldo trasladado', 'ana');
  const trasladados = useExpenseStore.getState().expenses.filter(e => e.groupId === nuevo.id);
  const saldoDeBeto = calculateBalancesByCurrency(trasladados, [], nuevo.memberIds)
    .find(b => b.userId === 'beto')!.balances;

  expect(saldoDeBeto).toEqual([{ currency: 'ARS', amount: -15_000 }]);
});
