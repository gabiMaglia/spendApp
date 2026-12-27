/** T-399: lo que QA dejó sobre las confirmaciones (O-1 a O-5 de T-384/385). */
import React from 'react';
import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';

import NewGroupScreen from '@/app/groups/new';
import { useSaldoConAmigo } from '@/src/screens/settle/hooks/useSaldoConAmigo';
import { useFriendsContacts } from '@/src/screens/friends/hooks/useFriendsContacts';
import { ofrecerFusionPendiente } from '@/src/screens/auth/fusionDeInvitado';
import { recordGuestAccount, pendingGuestAccountId, useAuthStore } from '@/src/store/authStore';
import { writeJournal, clearJournal } from '@/src/store/deleteJournal';
import { mergeAccounts } from '@/src/store/accountLink';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { conAlta } from '@/src/algorithms/roster';
import es from '@/src/i18n/locales/es.json';
import en from '@/src/i18n/locales/en.json';
import pt from '@/src/i18n/locales/pt.json';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() } }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'd', startRelay: jest.fn(),
  announceGroupToContacts: jest.fn(),
}));
jest.mock('@/src/store/accountLink', () => ({
  ...jest.requireActual('@/src/store/accountLink'), mergeAccounts: jest.fn(),
}));
jest.mock('@/src/store/session', () => ({ rehidratarTrasFusion: jest.fn() }));

const usuario = (id: string, name: string) =>
  ({ id, name, email: `${id}@t.com`, authProvider: 'google', isDeleted: false, createdAt: 1, updatedAt: 1 }) as any;

let grupo: any = {
  id: 'g1', name: 'Asado', currency: 'ARS', miembros: {}, createdById: 'ana',
  createdAt: 1, updatedAt: 1, isDeleted: false,
};
for (const u of ['ana', 'beto', 'caro']) grupo.miembros = conAlta(grupo, u, 2).miembros;
grupo.memberIds = ['ana', 'beto', 'caro'];

/** `deudor` le debe 100 a Beto. */
const gasto = (deudor: string) => ({
  id: `n1_${deudor}`, groupId: 'g1', description: 'x', amount: 10000, currency: 'ARS', paidById: 'beto',
  splitMode: 'equal', splits: [{ userId: deudor, amount: 10000 }], category: 'food', date: 3,
  createdAt: 3, createdById: 'beto', updatedAt: 3, isDeleted: false,
}) as any;

let alerta: jest.SpyInstance;
const avisos = () => alerta.mock.calls as [string, string?, AlertButton[]?][];
const ultimo = () => avisos().at(-1)!;
const tocar = (aviso = ultimo()) => act(() => { aviso[2]!.at(-1)!.onPress!(); });
const nombres = () => useUserStore.getState().users.filter(u => !u.isDeleted).map(u => u.id);

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  clearJournal();
  useAuthStore.setState({ currentUser: usuario('ana', 'Ana') });
  useUserStore.setState({ users: [usuario('ana', 'Ana'), usuario('beto', 'Beto')] });
  useGroupStore.setState({ groups: [grupo] });
  useExpenseStore.setState({ expenses: [] });
  usePaymentStore.setState({ payments: [] });
});

it('O-1: si cambió quién paga, no se registra a nombre de la otra cuenta', () => {
  useExpenseStore.setState({ expenses: [gasto('ana'), gasto('caro')] });
  const h = renderHook(() => useSaldoConAmigo('beto'));
  act(() => h.result.current.confirmar());
  const viejo = ultimo();
  act(() => { useAuthStore.setState({ currentUser: usuario('caro', 'Caro') }); });
  tocar(viejo);
  expect(usePaymentStore.getState().payments).toEqual([]);
});

describe('O-2: la oferta de sumar los datos de invitado', () => {
  const t = ((k: string) => k) as never;
  const diario = () => writeJournal({ accountId: 'ana', pendientes: [] } as never);
  beforeEach(() => { recordGuestAccount('invitado-1'); });

  it('si la sesión se cerró detrás del aviso, aceptar no copia nada', () => {
    ofrecerFusionPendiente(t);
    useAuthStore.setState({ currentUser: null });
    tocar();
    expect(mergeAccounts).not.toHaveBeenCalled();
    expect(pendingGuestAccountId()).toBe('invitado-1');
  });

  it('con un borrado de esa cuenta pendiente no se ofrece', () => {
    diario();
    ofrecerFusionPendiente(t);
    expect(avisos()).toHaveLength(0);
  });

  it('si el borrado empezó con el aviso abierto, aceptar no copia nada', () => {
    ofrecerFusionPendiente(t);
    diario();
    tocar();
    expect(mergeAccounts).not.toHaveBeenCalled();
    expect(pendingGuestAccountId()).toBe('invitado-1');
  });
});

it.each([['es', es, /vencid/], ['en', en, /overdue/], ['pt', pt, /vencid/]])(
  'O-3 (%s): cancelar un recurrente avisa que antes se cargan las cuotas vencidas',
  (_l, textos, vencidas) => {
    expect(textos.recurrentes.cancel_body_personal).toMatch(vencidas);
    expect(textos.recurrentes.cancel_body_group).toMatch(vencidas);
  },
);

describe('O-4: quitar un contacto', () => {
  function abrir() {
    const h = renderHook(() => useFriendsContacts());
    act(() => h.result.current.handleRemove('beto', 'Beto'));
    return h;
  }

  it('si apareció saldo con el aviso abierto, no lo quita y vuelve a preguntar', () => {
    abrir();
    const viejo = ultimo();
    act(() => { useExpenseStore.setState({ expenses: [gasto('ana')] }); });
    tocar(viejo);
    expect(nombres()).toContain('beto');
    expect(avisos()).toHaveLength(2);
    expect(ultimo()[1]).toContain('friends.remove_changed');
    expect(ultimo()[1]).toContain('friends.remove_body_with_balance');
    tocar();
    expect(nombres()).not.toContain('beto');
  });

  it('sin cambios lo quita', () => {
    abrir();
    tocar();
    expect(nombres()).not.toContain('beto');
  });
});

it('O-5: un contacto elegido que se borra mientras tanto no entra al grupo', () => {
  useGroupStore.setState({ groups: [] });
  const s = render(<NewGroupScreen />);
  fireEvent.changeText(s.getByPlaceholderText('groups.name_placeholder'), 'Viaje');
  fireEvent.press(s.getByText('Beto'));
  act(() => { useUserStore.getState().removeUser('beto'); });
  fireEvent.press(s.getByText('common.create'));
  expect(useGroupStore.getState().groups[0]!.memberIds).toEqual(['ana']);
});
