/**
 * T-344: con `a` y `a2` (la misma persona) en el roster, los demás los ven como
 * dos. Saldar en el teléfono de A tiene que escribir el pago a nombre de la
 * identidad que debe o cobra: B y C no conocen el enlace. Pantallas reales.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import SettleNewScreen from '@/app/settle/new';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import { restaurarAlias } from '@/src/store/identityAlias';
import { useSaldoConAmigo } from '@/src/screens/settle/hooks/useSaldoConAmigo';
import { registrarPago } from '@/src/services/registrarPago';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { aMedias, foto, grupo, pago, usar, type Telefono } from '@/src/test-utils/dosTelefonos';
import type { Expense, User } from '@/src/types/models';

let mockParams: Record<string, string> = {};
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  publishNow: jest.fn(async () => ({ ok: false })), deviceId: () => 'dev',
  reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

const DOS = ['a', 'a2', 'b', 'c'];
const elGrupo = () => grupo({
  memberIds: DOS, miembros: Object.fromEntries(DOS.map((id, i) => [id, { estado: 'in' as const, at: i + 1 }])),
});

/** El teléfono de A: usuario `a2`, alias del viejo `a`. */
function telefonoA(expenses: Expense[]) {
  usar({
    user: { id: 'a2' } as User, groups: [elGrupo()], expenses, payments: [], users: [],
    recurring: [], comments: [], archivedIds: [], reasons: {}, personal: [],
  });
  restaurarAlias(['a']);
  useUserStore.setState({ users: DOS.map(id => ({ id, name: `nombre-${id}` }) as User) });
}

/** Lo que ve un teléfono sin alias (B o C) con los registros de A. */
function loQueVe(id: 'b' | 'c') {
  const a: Telefono = foto();
  usar({ ...a, user: { id } as User });
  const g = useGroupStore.getState().groups[0]!;
  const libro = libroDeDeudas(g, {
    groups: [g], expenses: useExpenseStore.getState().expenses, payments: usePaymentStore.getState().payments,
  });
  const out = deudasDelGrupo(libro.expenses, libro.payments, g.memberIds)
    .map(d => `${d.deudor}>${d.acreedor} ${d.monto}`);
  usar(a);
  return out;
}
const nadieVeDeuda = () => { expect(loQueVe('b')).toEqual([]); expect(loQueVe('c')).toEqual([]); };
const pagos = () => usePaymentStore.getState().payments.map(p => `${p.fromUserId}>${p.toUserId} ${p.amount}`);

/** `b` pagó: a la identidad `quien` le toca `monto`. */
const debe = (id: string, quien: string, monto: number) => aMedias(id, 'g-viejo', monto * 2, 'b', {
  splits: [{ userId: quien, amount: monto, isPaid: false }, { userId: 'b', amount: monto, isPaid: true }],
});

function pantalla(monto?: string) {
  const r = render(<SettleNewScreen />);
  if (monto) fireEvent.changeText(r.getByDisplayValue(/\d/), monto);
  return r;
}
const guardar = (r: ReturnType<typeof render>) => act(() => { fireEvent.press(r.getByTestId('settle-save')); });

beforeEach(() => {
  mockParams = { groupId: 'g-viejo' };
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => { jest.restoreAllMocks(); });

it('1: toda la deuda bajo `a`, saldada desde `a2`; y después A sale', async () => {
  telefonoA([debe('e1', 'a', 50000)]);
  guardar(pantalla());
  expect(pagos()).toEqual(['a>b 50000']);
  nadieVeDeuda();
  await salirDelGrupo('g-viejo', 'a2');
  nadieVeDeuda();
});

it('1b: deuda en las dos identidades, un pago por cada una', () => {
  telefonoA([debe('e1', 'a', 50000), debe('e2', 'a2', 30000)]);
  guardar(pantalla());
  expect(pagos()).toEqual(['a2>b 30000', 'a>b 50000']);
  nadieVeDeuda();
});

it('pago parcial: primero lo de la identidad activa', () => {
  telefonoA([debe('e1', 'a', 50000), debe('e2', 'a2', 30000)]);
  guardar(pantalla('600'));
  expect(pagos()).toEqual(['a2>b 30000', 'a>b 30000']);
  expect(loQueVe('b')).toEqual(['a>b 20000']);
});

it('gasto n1_ (neteado dentro del gasto) con las dos identidades', () => {
  const neteado = aMedias('n1_e3', 'g-viejo', 100000, 'b', {
    payers: [{ userId: 'a2', amount: 20000 }, { userId: 'b', amount: 80000 }],
    splits: [{ userId: 'a', amount: 50000, isPaid: false }, { userId: 'b', amount: 50000, isPaid: true }],
  });
  telefonoA([neteado, debe('e2', 'a2', 10000)]);
  guardar(pantalla());
  // `a` le debe 30000 a b (los otros 20000 son con `a2`); `a2` le debe 10000.
  expect(pagos()).toEqual(['a2>b 10000', 'a>b 30000']);
  expect(loQueVe('b').filter(d => d.includes('b'))).toEqual([]);
});

it('pago de más: el excedente es el mismo para A y para B', () => {
  telefonoA([debe('e1', 'a', 50000), debe('e2', 'a2', 30000)]);
  act(() => { registrarPago(pago('p', 'g-viejo', 'a2', 'b', 90000)); });
  expect(pagos()).toEqual(['a2>b 40000', 'a>b 50000']);
  expect(loQueVe('b')).toEqual(['b>a2 10000']);
});

it('1c: A cobra; el pago va a quien tiene el crédito aunque se elija la otra', () => {
  mockParams = {};
  telefonoA([aMedias('e1', 'g-viejo', 100000, 'a')]);
  const r = pantalla();
  act(() => { fireEvent.press(r.getByText('settle.from_label')); });
  act(() => { fireEvent.press(r.getAllByText('nombre-b').at(-1)!); });
  act(() => { fireEvent.press(r.getByText('settle.to_label')); });
  act(() => { fireEvent.press(r.getAllByText('nombre-a2').at(-1)!); });
  fireEvent.changeText(r.getByDisplayValue(/\d/), '500');
  guardar(r);
  expect(pagos()).toEqual(['b>a 50000']);
  nadieVeDeuda();
});

it('saldar con un amigo también reparte', () => {
  telefonoA([debe('e1', 'a', 50000), debe('e2', 'a2', 30000)]);
  const { result } = renderHook(() => useSaldoConAmigo('b'));
  act(() => { result.current.confirmar(); });
  act(() => { (Alert.alert as jest.Mock).mock.calls[0]![2][1].onPress(); });
  expect(pagos()).toEqual(['a2>b 30000', 'a>b 50000']);
  nadieVeDeuda();
});
