/**
 * T-311: dos teléfonos en un proceso. Cada uno es una foto de los stores; se
 * cargan de a uno y los datos pasan por `applyDelta`, la puerta real.
 * Los `jest.mock` del motor quedan en cada test.
 */
import { renderHook } from '@testing-library/react-native';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useGroupsTotalBalance } from '@/src/store/selectoresDeDeuda';
import { applyDelta } from '@/src/sync/adaptadores/hushsplit/applyDelta';
import { armarComoDelta } from '@/src/test-utils/armarComoDelta';
import type { Expense, Group, Payment, User } from '@/src/types/models';

export const MES_VIEJO = new Date(2026, 4, 10).getTime();

export const grupo = (over: Partial<Group> = {}): Group => ({
  id: 'g-viejo', name: 'Viaje', memberIds: ['a', 'b'], currency: 'ARS',
  miembros: { a: { estado: 'in', at: 1 }, b: { estado: 'in', at: 1 } },
  createdAt: 1, createdById: 'a', updatedAt: 1, isDeleted: false, ...over,
});

export const gasto = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g-viejo', description: 'Cena', amount: 100000, currency: 'ARS', paidById: 'a',
  splits: [{ userId: 'a', amount: 50000, isPaid: true }, { userId: 'b', amount: 50000, isPaid: false }],
  splitMode: 'equal', category: 'food', date: MES_VIEJO, createdAt: MES_VIEJO, createdById: 'a',
  updatedAt: MES_VIEJO, isDeleted: false, ...over,
});

/** Un gasto a medias entre A y B. */
export const aMedias = (
  id: string, groupId: string, amount: number, paidById: 'a' | 'b', over: Partial<Expense> = {},
): Expense => gasto({
  id, groupId, amount, paidById, createdById: paidById,
  splits: ['a', 'b'].map(userId => ({ userId, amount: amount / 2, isPaid: userId === paidById })),
  ...over,
});

export const pago = (
  id: string, groupId: string, fromUserId: string, toUserId: string, amount: number,
): Payment => ({
  id, groupId, fromUserId, toUserId, amount, currency: 'ARS', date: MES_VIEJO, createdAt: MES_VIEJO,
  createdById: fromUserId, updatedAt: MES_VIEJO, isDeleted: false,
});

export type Telefono = ReturnType<typeof foto>;

export function foto() {
  return {
    user: useAuthStore.getState().currentUser,
    groups: useGroupStore.getState().groups,
    expenses: useExpenseStore.getState().expenses,
    payments: usePaymentStore.getState().payments,
    users: useUserStore.getState().users,
    recurring: useRecurringStore.getState().recurring,
    comments: useCommentStore.getState().comments,
    archivedIds: useArchiveStore.getState().archivedIds,
    reasons: useArchiveStore.getState().reasons,
    personal: usePersonalStore.getState().entries,
  };
}

export function usar(t: Telefono) {
  useAuthStore.setState({ currentUser: t.user });
  useGroupStore.setState({ groups: t.groups });
  useExpenseStore.setState({ expenses: t.expenses });
  usePaymentStore.setState({ payments: t.payments });
  useUserStore.setState({ users: t.users });
  useRecurringStore.setState({ recurring: t.recurring });
  useCommentStore.setState({ comments: t.comments });
  useArchiveStore.setState({ archivedIds: t.archivedIds, reasons: t.reasons });
  usePersonalStore.setState({ entries: t.personal });
}

export const telefono = (id: string): Telefono => ({
  user: { id } as User, groups: [grupo()], expenses: [gasto()], payments: [], users: [],
  recurring: [], comments: [], archivedIds: [], reasons: {}, personal: [],
});

export const con = (t: Telefono, extra: { expenses?: Expense[]; payments?: Payment[] }): Telefono => ({
  ...t,
  expenses: [...t.expenses, ...(extra.expenses ?? [])],
  payments: [...t.payments, ...(extra.payments ?? [])],
});

/** Lo que `de` tiene de esos grupos llega a `a`. */
export function enviar(de: Telefono, a: Telefono, ids?: string[]): Telefono {
  usar(de);
  const me = de.user!.id;
  const deltas = (ids ?? de.groups.map(g => g.id))
    .filter(id => de.groups.some(g => g.id === id))
    .map(id => armarComoDelta(id, me));
  usar(a);
  deltas.forEach(d => applyDelta(d, a.user!.id));
  return foto();
}

/** Todo de los dos lados, ida y vuelta. */
export function sincronizar(a: Telefono, b: Telefono): [Telefono, Telefono] {
  const b2 = enviar(a, b);
  const a2 = enviar(b2, a);
  return [a2, enviar(a2, b2)];
}

/** Lo que dicen los casilleros «debés» y «te deben». */
export function casilleros(t: Telefono): { debe: number; leDeben: number } {
  usar(t);
  const me = t.user!.id;
  const r = renderHook(() => useGroupsTotalBalance(me)).result.current;
  return {
    debe: r.reduce((n, d) => n + d.youOwe, 0),
    leDeben: r.reduce((n, d) => n + d.owedToYou, 0),
  };
}
