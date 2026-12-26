/**
 * T-337: A entró al grupo como `a` y después enlazó la cuenta `a2`. El roster
 * sigue diciendo `a` y B no tiene ningún alias de A: todo lo que A escriba como
 * plata tiene que salir con `a`. Dos teléfonos, pantallas y sync reales.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import NewExpenseScreen from '@/app/expense/new';
import SettleNewScreen from '@/app/settle/new';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useGroupStore } from '@/src/store/groupStore';
import { restaurarAlias } from '@/src/store/identityAlias';
import { ensureIdentity } from '@/src/store/identityStore';
import { rememberAuthorKey } from '@/src/sync/confianza/authorKeys';
import { checkRecord } from '@/src/sync/confianza/trustCheck';
import { acotar, aplicar } from '@/src/sync/adaptadores/hushsplit/adaptadorHushSplit';
import { useSaldoConAmigo } from '@/src/screens/settle/hooks/useSaldoConAmigo';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { expulsar } from '@/src/services/expulsarDelGrupo';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { expensePayers } from '@/src/algorithms/payers';
import { armarComoDelta } from '@/src/test-utils/armarComoDelta';
import { aMedias, foto, grupo, usar, type Telefono } from '@/src/test-utils/dosTelefonos';
import type { Group, User } from '@/src/types/models';

let mockParams: Record<string, string> = {};
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  publishNow: jest.fn(async () => ({ ok: false })), deviceId: () => 'dev',
  reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

const vacio = (id: string, groups: Group[]): Telefono => ({
  user: { id } as User, groups, expenses: [], payments: [], users: [],
  recurring: [], comments: [], archivedIds: [], reasons: {}, personal: [],
});

/** El teléfono de A: usuario nuevo `a2`, alias del viejo `a`. */
function telefonoA(extra: Partial<Telefono> = {}, groups: Group[] = [grupo()]): Telefono {
  const t = { ...vacio('a2', groups), ...extra };
  usar(t);
  restaurarAlias(['a']);
  return t;
}

/** Lo que A tiene llega a B por la puerta real (acotar + aplicar). */
function aB(b: Telefono, ids: string[] = ['g-viejo']): Telefono {
  const deltas = ids.map(id => armarComoDelta(id, 'a2'));
  usar(b);
  deltas.forEach((d, i) => aplicar(acotar(d, ids[i]!).delta, 'b'));
  return foto();
}

const B = () => vacio('b', [grupo()]);

function deudas(groupId = 'g-viejo') {
  const g = useGroupStore.getState().groups.find(x => x.id === groupId)!;
  const libro = libroDeDeudas(g, {
    groups: useGroupStore.getState().groups,
    expenses: useExpenseStore.getState().expenses,
    payments: usePaymentStore.getState().payments,
  });
  return deudasDelGrupo(libro.expenses, libro.payments, g.memberIds)
    .map(d => [d.deudor, d.acreedor, d.monto]);
}

function cargarGasto(monto = '1000') {
  const r = render(<NewExpenseScreen />);
  fireEvent.changeText(r.getByPlaceholderText('expense.description_placeholder'), 'Cena');
  fireEvent.changeText(r.getByPlaceholderText('0'), monto);
  return r;
}
const guardar = (r: ReturnType<typeof render>) => fireEvent.press(r.getByText('expense.save'));
const elGasto = () => useExpenseStore.getState().expenses[0]!;

beforeEach(() => {
  mockParams = { groupId: 'g-viejo' };
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => { jest.restoreAllMocks(); });

describe('cargar un gasto', () => {
  it('pagado por A (el default): B ve que le debe a A', () => {
    telefonoA();
    guardar(cargarGasto());
    expect(elGasto().paidById).toBe('a');
    aB(B());
    expect(deudas()).toEqual([['b', 'a', 50000]]);
  });

  it('al cambiar de grupo el pagador sigue siendo A, no la otra persona', () => {
    mockParams = {};
    telefonoA({}, [grupo({ memberIds: ['b', 'a'] })]);
    const r = cargarGasto();
    fireEvent.press(r.getByTestId('con-quien'));
    fireEvent.press(r.getByText('Viaje'));
    guardar(r);
    expect(elGasto().paidById).toBe('a');
  });

  it('pagado por B con A en el reparto: ya andaba (el reparto sale del roster)', () => {
    telefonoA({ expenses: [aMedias('e1', 'g-viejo', 1000, 'b')] });
    aB(B());
    expect(deudas()).toEqual([['a', 'b', 500]]);
  });

  it('varios pagadores: el id propio es el del roster', () => {
    telefonoA();
    useExpenseStore.getState().addExpense(aMedias('e1', 'g-viejo', 1000, 'b', {
      createdById: 'a2', paidById: 'a2',
      payers: [{ userId: 'a2', amount: 800 }, { userId: 'b', amount: 200 }],
    }));
    expect(expensePayers(elGasto()).map(p => p.userId)).toEqual(['a', 'b']);
    expect(elGasto().paidById).toBe('a');
  });

  it('B acepta el registro firmado y A lo puede editar después', () => {
    telefonoA();
    guardar(cargarGasto());
    const clave = ensureIdentity().publicKey;
    const a = foto();
    const b = aB(B());
    usar(b);
    rememberAuthorKey('a2', clave);
    expect(checkRecord('expense', elGasto())).toBe('valida');

    usar(a);
    restaurarAlias(['a']);
    expect(useExpenseStore.getState().updateExpense(elGasto().id, { description: 'Asado' })).toBe(true);
    expect(elGasto().editedById).toBeUndefined();
    aB(b);
    expect(elGasto().description).toBe('Asado');
    expect(checkRecord('expense', elGasto())).toBe('valida');
  });
});

describe('lo que no se toca', () => {
  it('lo que llega por sync no se traduce', () => {
    telefonoA();
    useExpenseStore.getState().mergeExpenses([
      aMedias('e9', 'g-viejo', 1000, 'b', { paidById: 'a2', createdById: 'a2' }),
    ]);
    expect(elGasto().paidById).toBe('a2');
  });

  it('editar sin tocar la plata no reescribe un registro mal cargado', () => {
    telefonoA({ expenses: [aMedias('e9', 'g-viejo', 1000, 'b', { paidById: 'a2', createdById: 'a2' })] });
    useExpenseStore.getState().updateExpense('e9', { description: 'Otra' });
    expect(elGasto().paidById).toBe('a2');
  });

  it('las partes que quedan a nombre de la misma persona se suman', () => {
    telefonoA();
    useExpenseStore.getState().addExpense(aMedias('e1', 'g-viejo', 1000, 'b', {
      splits: [{ userId: 'a', amount: 300, isPaid: false }, { userId: 'a2', amount: 700, isPaid: true }],
    }));
    expect(elGasto().splits).toEqual([{ userId: 'a', amount: 1000, isPaid: true }]);
  });
});

describe('recurrentes', () => {
  it('la plantilla nace con los ids del roster', () => {
    telefonoA();
    useRecurringStore.getState().addRecurring({
      id: 'r1', groupId: 'g-viejo', description: 'Luz', amount: 1000, currency: 'ARS',
      paidById: 'a2', payers: undefined, splitMode: 'equal', memberIds: ['a', 'b'],
      category: 'utilities', rule: { frequency: 'monthly', startDate: 1 }, lastMaterializedAt: 1,
      isActive: true, createdAt: 1, createdById: 'a2', updatedAt: 1, isDeleted: false,
    });
    expect(useRecurringStore.getState().recurring[0]!.paidById).toBe('a');
  });
});

describe('saldar', () => {
  const tocarSaldar = () => {
    const r = render(<SettleNewScreen />);
    act(() => { fireEvent.press(r.getByTestId('settle-save')); });
  };
  const elPago = () => usePaymentStore.getState().payments[0]!;

  it('A salda con B: el pago sale de `a` y B deja de reclamar', () => {
    telefonoA({ expenses: [aMedias('e1', 'g-viejo', 1000, 'b')] }, [grupo({ memberIds: ['b', 'a'] })]);
    tocarSaldar();
    expect([elPago().fromUserId, elPago().toUserId]).toEqual(['a', 'b']);
    aB(B());
    expect(deudas()).toEqual([]);
  });

  it('B salda con A: ya andaba', () => {
    telefonoA({ expenses: [aMedias('e1', 'g-viejo', 1000, 'a')] });
    const b = aB(B());
    usar(b);
    usePaymentStore.getState().addPayment({
      id: 'p1', groupId: 'g-viejo', fromUserId: 'b', toUserId: 'a', amount: 500, currency: 'ARS',
      date: 1, createdAt: 1, createdById: 'b', updatedAt: 1, isDeleted: false,
    });
    expect(deudas()).toEqual([]);
  });

  it('saldar con un amigo por todos los grupos', () => {
    const otro = grupo({ id: 'g2', name: 'Casa' });
    telefonoA(
      { expenses: [aMedias('e1', 'g-viejo', 1000, 'b'), aMedias('e2', 'g2', 600, 'b')] },
      [grupo(), otro],
    );
    const { result } = renderHook(() => useSaldoConAmigo('b'));
    act(() => { result.current.confirmar(); });
    const botones = (Alert.alert as jest.Mock).mock.calls[0]![2];
    act(() => { botones[1].onPress(); });
    expect(usePaymentStore.getState().payments.map(p => p.fromUserId)).toEqual(['a', 'a']);
    aB(vacio('b', [grupo(), otro]), ['g-viejo', 'g2']);
    expect(deudas()).toEqual([]);
    expect(deudas('g2')).toEqual([]);
  });
});

describe('el grupo', () => {
  it('salir: la baja le llega a B', async () => {
    telefonoA();
    await salirDelGrupo('g-viejo', 'a2');
    expect(useGroupStore.getState().groups[0]!.memberIds).toEqual(['b']);
    aB(B());
    expect(useGroupStore.getState().groups[0]!.memberIds).toEqual(['b']);
  });

  it('expulsar a A desde B: ya andaba', () => {
    usar(vacio('b', [grupo({ createdById: 'b' })]));
    expect(expulsar('g-viejo', 'a')).toBe('ok');
    expect(useGroupStore.getState().groups[0]!.memberIds).toEqual(['b']);
  });

  it('traspasar: el saldo pasa al grupo nuevo a nombre de `a`', () => {
    telefonoA({ expenses: [aMedias('e1', 'g-viejo', 1000, 'a')] });
    const nuevo = traspasarGrupo(useGroupStore.getState().groups[0]!, 'Traspaso', 'a2');
    const traslado = useExpenseStore.getState().expenses.find(e => e.groupId === nuevo.id)!;
    expect(expensePayers(traslado).map(p => p.userId)).toEqual(['a']);
    aB(B(), ['g-viejo', nuevo.id]);
    expect(deudas(nuevo.id)).toEqual([['b', 'a', 500]]);
  });
});

describe('las dos identidades en el roster', () => {
  it('gana la cuenta activa', () => {
    telefonoA({}, [grupo({ memberIds: ['a', 'a2', 'b'] })]);
    guardar(cargarGasto());
    expect(elGasto().paidById).toBe('a2');
  });
});
