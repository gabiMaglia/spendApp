/**
 * T-386: se traslada lo que la gente VE (pares entre miembros vigentes), aunque
 * alguien que ya salió haya quedado con saldo por una edición posterior.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));
jest.mock('@/src/store/publicarGrupo', () => ({ schedulePublish: jest.fn() }));

import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { deudasDelGrupo, type DeudaPar } from '@/src/algorithms/deudasDelGrupo';
import { buildCarryOverExpenses } from '@/src/algorithms/groupCarryOver';
import { libroDeDeudas, saldoPendiente } from '@/src/algorithms/libroDeDeudas';
import { conBaja } from '@/src/algorithms/roster';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { gasto, grupo, pago, telefono, usar } from '@/src/test-utils/dosTelefonos';
import type { Expense, Group, Payment } from '@/src/types/models';

const limpiar = () => {
  useGroupKeyStore.setState({ keys: [] });
  flushScopedWrites();
  createSecureStorage('groups').clearAll();
  usar(telefono('a'));
};
beforeEach(limpiar);

const datos = () => ({
  groups: useGroupStore.getState().groups,
  expenses: useExpenseStore.getState().expenses,
  payments: usePaymentStore.getState().payments,
});
const delGrupo = (id: string): Group => useGroupStore.getState().groups.find(g => g.id === id)!;
function pares(id: string): DeudaPar[] {
  const libro = libroDeDeudas(delGrupo(id), datos());
  return deudasDelGrupo(libro.expenses, libro.payments, delGrupo(id).memberIds);
}
/** Lo que cada uno ve: lo que le deben menos lo que debe, por moneda. */
function visto(deudas: DeudaPar[]): Record<string, number> {
  const netos: Record<string, number> = {};
  for (const d of deudas) {
    netos[`${d.acreedor} ${d.currency}`] = (netos[`${d.acreedor} ${d.currency}`] ?? 0) + d.monto;
    netos[`${d.deudor} ${d.currency}`] = (netos[`${d.deudor} ${d.currency}`] ?? 0) - d.monto;
  }
  return Object.fromEntries(Object.entries(netos).filter(([, v]) => v !== 0).sort());
}
const tra = () => useExpenseStore.getState().expenses.filter(e => e.id.startsWith('tra_'));
const cierra = (e: Expense) => {
  expect(e.payers!.reduce((s, p) => s + p.amount, 0)).toBe(e.amount);
  expect(e.splits.reduce((s, p) => s + p.amount, 0)).toBe(e.amount);
};
const enPartes = (amount: number, ids: string[]) => ids.map((userId, i) => ({
  userId, amount: Math.floor(amount / ids.length) + (i < amount % ids.length ? 1 : 0), isPaid: false,
}));
const salir = (groupId: string, userId: string) => {
  const g = delGrupo(groupId);
  useGroupStore.getState().updateGroup(groupId, {
    miembros: conBaja(g, userId, Date.now() - 1000).miembros,
  });
};

it.each([['baja', 60000], ['sube', 120000]])(
  'editar (%s) un gasto con alguien que ya salió y traspasar no cambia lo que se deben', (_t, monto) => {
    const id = `g-${monto}`;
    useGroupStore.setState({ groups: [grupo({
      id, memberIds: ['a', 'b', 'c'],
      miembros: { a: { estado: 'in', at: 1 }, b: { estado: 'in', at: 1 }, c: { estado: 'in', at: 1 } },
    })] });
    useExpenseStore.setState({ expenses: [gasto({ id: 'n1_e', groupId: id, amount: 90000, splits: enPartes(90000, ['a', 'b', 'c']) })] });
    usePaymentStore.setState({ payments: [pago('pb', id, 'b', 'a', 30000), pago('pc', id, 'c', 'a', 30000)] });
    salir(id, 'c');
    useExpenseStore.getState().updateExpense('n1_e', { amount: monto, splits: enPartes(monto, ['a', 'b', 'c']) });
    const antes = pares(id);

    const nuevo = traspasarGrupo(delGrupo(id), 'Saldo', 'a');

    tra().forEach(cierra);
    expect(pares(nuevo.id)).toEqual(antes);
    expect(saldoPendiente(delGrupo(nuevo.id), datos())).toBeNull();
  });

it('un gasto de traspaso que no cierra no se crea', () => {
  expect(buildCarryOverExpenses(
    [{ userId: 'a', balances: [{ currency: 'ARS', amount: 100 }] },
      { userId: 'b', balances: [{ currency: 'ARS', amount: -200 }] }], 'n', 'x', 'a',
  )).toEqual([]);
});

// Generador con semilla: los fallos se reproducen.
const azar = (semilla: number) => {
  let x = (semilla * 2654435761) % 2147483647 || 1;
  return () => {
    x = (x * 48271) % 2147483647;
    return x / 2147483647;
  };
};

function historia(semilla: number) {
  const r = azar(semilla);
  const n = (max: number) => Math.floor(r() * max);
  const todos = ['a', 'b', 'c', 'd'].slice(0, 2 + n(3));
  const id = `g-${semilla}`;
  useGroupStore.setState({ groups: [grupo({
    id, memberIds: [...todos], miembros: Object.fromEntries(todos.map(u => [u, { estado: 'in' as const, at: 1 }])),
  })] });
  const elegir = () => {
    const s = todos.filter(() => r() < 0.6);
    return s.length ? s : [todos[n(todos.length)]!];
  };
  const gastoAlAzar = (i: string): Expense => {
    const amount = 100 + n(100000);
    return gasto({
      id: `${r() < 0.5 ? 'n1_' : ''}${semilla}-${i}`, groupId: id, amount, currency: r() < 0.8 ? 'ARS' : 'USD',
      paidById: todos[n(todos.length)]!, splits: enPartes(amount, elegir()),
    });
  };
  useExpenseStore.setState({ expenses: Array.from({ length: 1 + n(6) }, (_, i) => gastoAlAzar(String(i))) });

  // Pagos de una parte de lo que se debe.
  const pagos: Payment[] = pares(id).filter(() => r() < 0.6).map((d, i) => ({
    ...pago(`p-${i}`, id, d.deudor, d.acreedor, r() < 0.7 ? d.monto : 1 + n(d.monto)), currency: d.currency,
  }));
  usePaymentStore.setState({ payments: pagos });

  // Salidas, y después ediciones y borrados que las descuadran.
  for (const u of todos.slice(1)) if (delGrupo(id).memberIds.length > 2 && r() < 0.4) salir(id, u);
  const editar = () => {
    const lista = useExpenseStore.getState().expenses.filter(e => e.groupId === id);
    const e = lista[n(lista.length)]!;
    if (r() < 0.3) useExpenseStore.getState().updateExpense(e.id, { isDeleted: !e.isDeleted });
    else {
      const amount = 100 + n(100000);
      useExpenseStore.getState().updateExpense(e.id, { amount, splits: enPartes(amount, e.splits.map(s => s.userId)) });
    }
  };
  for (let i = n(4); i > 0; i--) editar();
  return { id, r, n };
}

it('propiedad: al traspasar, lo que cada uno ve no cambia', () => {
  let conExmiembro = 0;
  for (let semilla = 1; semilla <= 200; semilla++) {
    limpiar();
    const { id } = historia(semilla);
    const miembros = delGrupo(id).memberIds;
    const libro = libroDeDeudas(delGrupo(id), datos());
    const antes = pares(id);
    const saldos = calculateBalancesByCurrency(libro.expenses, libro.payments, miembros);
    // Sin descuadres, igual que el neto de siempre.
    const sumas = saldos.flatMap(s => s.balances).reduce<Record<string, number>>(
      (acc, b) => ({ ...acc, [b.currency]: (acc[b.currency] ?? 0) + b.amount }), {});
    const sano = Object.values(sumas).every(v => v === 0);
    const deHoy = sano ? buildCarryOverExpenses(saldos, 'x', 'Saldo', 'a') : [];

    const nuevo = traspasarGrupo(delGrupo(id), 'Saldo', 'a');
    const creados = tra().filter(e => e.groupId === nuevo.id);

    creados.forEach(cierra);
    expect([semilla, visto(pares(nuevo.id))]).toEqual([semilla, visto(antes)]);
    // Con dos personas «lo que ve cada una» es el par.
    if (miembros.length === 2) expect([semilla, visto(pares(nuevo.id))]).toEqual([semilla, visto(antes)]);
    expect([semilla, saldoPendiente(delGrupo(nuevo.id), datos())]).toEqual([semilla, null]);
    if (sano && calculatedEsVisible(saldos, antes)) {
      const forma = (l: Expense[]) => l.map(e => [e.currency, e.amount, e.payers, e.splits.map(s => [s.userId, s.amount])]);
      expect([semilla, forma(creados)]).toEqual([semilla, forma(deHoy)]);
      expect(creados.map(e => e.id)).toEqual(deHoy.map(e => e.id.replace('tra_x', `tra_${nuevo.id}`)));
    }
    if (!sano) conExmiembro++;
  }
  expect(conExmiembro).toBeGreaterThan(20);
});

function calculatedEsVisible(saldos: ReturnType<typeof calculateBalancesByCurrency>, deudas: DeudaPar[]) {
  const netos = Object.fromEntries(saldos.flatMap(s => s.balances.map(b => [`${s.userId} ${b.currency}`, b.amount])).sort());
  return JSON.stringify(netos) === JSON.stringify(visto(deudas));
}

it('propiedad: lo que llega tarde al grupo viejo mueve el nuevo igual que lo que se ve en el viejo', () => {
  for (let semilla = 1000; semilla < 1100; semilla++) {
    limpiar();
    const { id, r, n } = historia(semilla);
    const miembros = [...delGrupo(id).memberIds];
    const nuevo = traspasarGrupo(delGrupo(id), 'Saldo', 'a');

    const amount = 100 + n(100000);
    const tarde = gasto({
      id: `tarde-${semilla}`, groupId: id, amount, paidById: miembros[n(miembros.length)]!,
      splits: enPartes(amount, miembros.filter(() => r() < 0.8).concat(miembros[0]!).filter((u, i, l) => l.indexOf(u) === i)),
    });
    useExpenseStore.setState({ expenses: [...useExpenseStore.getState().expenses, tarde] });
    const libroViejo = {
      expenses: useExpenseStore.getState().expenses.filter(e => e.groupId === id),
      payments: usePaymentStore.getState().payments.filter(p => p.groupId === id),
    };
    const esperado = visto(deudasDelGrupo(libroViejo.expenses, libroViejo.payments, miembros));

    expect([semilla, visto(pares(nuevo.id))]).toEqual([semilla, esperado]);
  }
});

// Un `tra_` como lo armaba la 1.0.9: el neto de los vigentes, sin cerrar.
it.each([
  ['las partes suman de más', 60000, -10000],
  ['las partes suman de menos', 120000, 10000],
])('con un tra_ de la 1.0.9 (%s) lo que llega tarde al viejo se sigue viendo', (_t, monto, netoDeA) => {
  const id = `g109-${monto}`;
  useGroupStore.setState({ groups: [grupo({
    id, memberIds: ['a', 'b', 'c'],
    miembros: { a: { estado: 'in', at: 1 }, b: { estado: 'in', at: 1 }, c: { estado: 'in', at: 1 } },
  })] });
  useExpenseStore.setState({ expenses: [gasto({ id: 'n1_e', groupId: id, amount: 90000, splits: enPartes(90000, ['a', 'b', 'c']) })] });
  usePaymentStore.setState({ payments: [pago('pb', id, 'b', 'a', 30000), pago('pc', id, 'c', 'a', 30000)] });
  salir(id, 'c');
  useExpenseStore.getState().updateExpense('n1_e', { amount: monto, splits: enPartes(monto, ['a', 'b', 'c']) });

  const nuevo = traspasarGrupo(delGrupo(id), 'Saldo', 'a');
  const libroViejo = () => ({
    expenses: useExpenseStore.getState().expenses.filter(e => e.groupId === id),
    payments: usePaymentStore.getState().payments.filter(p => p.groupId === id),
  });
  const neto = calculateBalancesByCurrency(libroViejo().expenses, libroViejo().payments, ['a', 'b']);
  const partes = (signo: 1 | -1) => neto.flatMap(u => u.balances
    .filter(b => Math.sign(b.amount) === signo).map(b => ({ userId: u.userId, amount: Math.abs(b.amount) })));
  const payers = partes(1);
  useExpenseStore.setState({ expenses: useExpenseStore.getState().expenses.map(e => (e.groupId === nuevo.id
    ? { ...e, payers, paidById: payers[0]!.userId, amount: payers.reduce((s, p) => s + p.amount, 0),
      splits: partes(-1).map(s => ({ ...s, isPaid: false })) }
    : e)) });

  const delViejo = () => visto(deudasDelGrupo(libroViejo().expenses, libroViejo().payments, ['a', 'b']));
  expect(delViejo()['a ARS']).toBe(netoDeA);
  expect(visto(pares(nuevo.id))).toEqual(delViejo());

  useExpenseStore.setState({ expenses: [...useExpenseStore.getState().expenses,
    gasto({ id: 'tarde', groupId: id, amount: 1_000_000, splits: enPartes(1_000_000, ['a', 'b']) })] });

  expect(delViejo()['a ARS']).toBe(netoDeA + 500_000);
  expect(visto(pares(nuevo.id))).toEqual(delViejo());
});

it('quien salió sin que quien traspasó lo supiera sigue en lo trasladado', () => {
  usar(telefono('a'));
  const id = 'g-viejo';
  const nuevo = traspasarGrupo(delGrupo(id), 'Saldo', 'a');
  const antes = pares(nuevo.id);
  // La baja de B llega después, con fecha anterior al traspaso.
  const g = delGrupo(id);
  useGroupStore.getState().updateGroup(id, { miembros: conBaja(g, 'b', nuevo.createdAt - 1000).miembros });
  expect(pares(nuevo.id)).toEqual(antes);
  expect(saldoPendiente(delGrupo(nuevo.id), datos())).toBeNull();
});
