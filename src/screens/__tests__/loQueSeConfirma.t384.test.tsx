/**
 * T-384: un aviso de confirmación escribe exactamente lo que mostró, o no
 * escribe. Mientras está abierto puede llegar algo por sync.
 */
import React from 'react';
import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';

import { useSaldoConAmigo } from '@/src/screens/settle/hooks/useSaldoConAmigo';
import { useAccionesDeGrupo } from '@/src/screens/groupDetail/hooks/useAccionesDeGrupo';
import { MenuDeGrupo } from '@/src/screens/groupDetail/components/MenuDeGrupo';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { conAlta } from '@/src/algorithms/roster';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() } }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'd', startRelay: jest.fn(),
}));
jest.mock('@/src/services/salirDelGrupo', () => ({ salirDelGrupo: jest.fn(async () => {}) }));

let grupo: any = {
  id: 'g1', name: 'Asado', currency: 'ARS', miembros: {}, createdById: 'ana',
  createdAt: 1, updatedAt: 1, isDeleted: false,
};
for (const u of ['ana', 'beto']) grupo.miembros = conAlta(grupo, u, 2).miembros;
grupo.memberIds = ['ana', 'beto'];

/** Ana le debe `amount` a Beto. */
const gasto = (id: string, amount: number) => ({
  id, groupId: 'g1', description: id, amount, currency: 'ARS', paidById: 'beto', splitMode: 'equal',
  splits: [{ userId: 'ana', amount }], category: 'food', date: 3, createdAt: 3, createdById: 'beto',
  updatedAt: 3, isDeleted: false,
}) as any;

const pago = (amount: number) => ({
  id: 'p-otro', groupId: 'g1', fromUserId: 'ana', toUserId: 'beto', amount, currency: 'ARS',
  date: 4, createdAt: 4, createdById: 'ana', updatedAt: 4, isDeleted: false,
}) as any;

let alerta: jest.SpyInstance;
const avisos = () => alerta.mock.calls as [string, string?, AlertButton[]?][];
const ultimo = () => avisos().at(-1)!;
const tocar = (aviso = ultimo()) => act(() => { aviso[2]!.at(-1)!.onPress!(); });
const montos = () => usePaymentStore.getState().payments.map(p => p.amount);
const llega = (...expenses: any[]) => act(() => { useExpenseStore.setState({ expenses }); });

beforeEach(() => {
  jest.restoreAllMocks();
  jest.mocked(salirDelGrupo).mockClear();
  alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  useAuthStore.setState({ currentUser: { id: 'ana', name: 'Ana' } as any });
  useGroupStore.setState({ groups: [grupo] });
  useExpenseStore.setState({ expenses: [gasto('n1_a', 10000)] });
  usePaymentStore.setState({ payments: [] });
});

describe('saldar con un amigo', () => {
  function confirmar() {
    const h = renderHook(() => useSaldoConAmigo('beto'));
    act(() => h.result.current.confirmar());
    return h;
  }

  it('sin cambios registra lo mostrado, y el doble toque una sola vez', () => {
    const h = confirmar();
    act(() => h.result.current.confirmar());
    const [primero, segundo] = avisos();
    tocar(primero);
    tocar(segundo);
    expect(montos()).toEqual([10000]);
    expect(h.result.current.momento).not.toBeNull();
  });

  it('si llegó un gasto no registra nada y vuelve a preguntar con el monto nuevo', () => {
    const h = confirmar();
    const viejo = ultimo();
    llega(gasto('n1_a', 10000), gasto('n1_b', 90000));
    tocar(viejo);
    expect(montos()).toEqual([]);
    expect(h.result.current.momento).toBeNull();
    expect(avisos()).toHaveLength(2);
    expect(ultimo()[1]).toContain('settle.friend_confirm_changed');
    expect(ultimo()[1]).toMatch(/1\.000/);
    tocar();
    expect(montos()).toEqual([100000]);
  });

  it('si ya se saldó desde otro teléfono avisa y no muestra el éxito', () => {
    const h = confirmar();
    const viejo = ultimo();
    act(() => { usePaymentStore.setState({ payments: [pago(10000)] }); });
    tocar(viejo);
    expect(montos()).toEqual([10000]);
    expect(ultimo()[0]).toBe('settle.friend_nothing');
    expect(h.result.current.momento).toBeNull();
  });
});

describe('salir del grupo', () => {
  function pedirSalir() {
    useAuthStore.setState({ currentUser: { id: 'ana', name: 'Ana' } as any });
    useExpenseStore.setState({ expenses: [] });
    const h = renderHook(() => useAccionesDeGrupo({
      group: grupo, currentUser: { id: 'ana' } as any, getUserName: id => id,
    }));
    act(() => h.result.current.handleLeave());
  }

  it('si mientras tanto aparece una deuda, no sale y lo dice', () => {
    pedirSalir();
    const confirmacion = ultimo();
    llega(gasto('n1_c', 5000));
    tocar(confirmacion);
    expect(salirDelGrupo).not.toHaveBeenCalled();
    expect(ultimo()[0]).toBe('group_detail.leave_blocked_title');
  });

  it('sin cambios, sale', () => {
    pedirSalir();
    tocar();
    expect(salirDelGrupo).toHaveBeenCalledWith('g1', 'ana');
  });
});

describe('expulsar', () => {
  const siguenAdentro = () => useGroupStore.getState().getById('g1')!.memberIds;
  function pedirExpulsion() {
    useExpenseStore.setState({ expenses: [] });
    const h = renderHook(() => useAccionesDeGrupo({
      group: grupo, currentUser: { id: 'ana' } as any, getUserName: id => id,
    }));
    act(() => h.result.current.handleExpel('beto'));
  }

  it('si mientras tanto aparece una deuda, no expulsa y lo dice', () => {
    pedirExpulsion();
    const confirmacion = ultimo();
    expect(confirmacion[0]).toContain('group_detail.expel_title');
    llega(gasto('n1_e', 5000));
    tocar(confirmacion);
    expect(siguenAdentro()).toContain('beto');
    expect(ultimo()[0]).toContain('group_detail.expel_blocked_title');
  });

  it('sin cambios, expulsa', () => {
    pedirExpulsion();
    tocar();
    expect(siguenAdentro()).not.toContain('beto');
  });
});

describe('borrar el grupo', () => {
  function pedirBorrado() {
    const s = render(
      <MenuDeGrupo
        visible onClose={() => {}} group={grupo} currentUser={{ id: 'ana' } as any}
        onAddPerson={() => {}} onShareInvite={() => {}} onLeave={() => {}}
      />,
    );
    fireEvent.press(s.getByText('group_detail.delete_group'));
  }
  const borrado = () => useGroupStore.getState().getById('g1')!.isDeleted;

  it('si las cuentas cambiaron, no borra y vuelve a mostrarlas', () => {
    pedirBorrado();
    const viejo = ultimo();
    expect(viejo[1]).toMatch(/100/);
    llega(gasto('n1_a', 10000), gasto('n1_b', 90000));
    tocar(viejo);
    expect(borrado()).toBe(false);
    expect(ultimo()[1]).toContain('group_detail.delete_changed');
    expect(ultimo()[1]).toMatch(/1\.000/);
    tocar();
    expect(borrado()).toBe(true);
  });
});
