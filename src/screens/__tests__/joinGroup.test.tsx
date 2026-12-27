import React from 'react';
import { act, render } from '@testing-library/react-native';
import JoinGroupScreen from '@/app/groups/join';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import type { Group, User } from '@/src/types/models';
import { marcarJoinUsado } from '@/src/store/identityStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(),
}));

const ANA = { id: 'ana', name: 'Ana' } as User;

beforeEach(() => {
  const { useLocalSearchParams } = jest.requireMock('expo-router');
  useLocalSearchParams.mockReturnValue({
    g: '550e8400-e29b-41d4-a716-446655440000', // valid UUID
    n: 'TestGroup',
    t: 'aa11bb22cc33dd44ee55ff6600112233aa11bb22cc33dd44ee55ff6600112233', // 64 hex chars
    f: 'aa11bb22cc33dd44ee55ff6600112233', // 32 hex chars
    e: String(Date.now() + 48 * 60 * 60 * 1000),
  });
  useAuthStore.setState({ currentUser: ANA });
  useGroupStore.setState({ groups: [] });
});

describe('JoinGroupScreen - inviterFingerprint display', () => {
  it('muestra la huella del invitador antes de aceptar', () => {
    const { getByText } = render(<JoinGroupScreen />);
    // shortFingerprint corta a los primeros 16 chars en bloques de 4:
    // 'aa11 bb22 cc33 dd44'
    expect(getByText(/aa11 bb22 cc33 dd44/)).toBeTruthy();
  });

  it('no muestra la huella cuando no hay (formato largo viejo sin ese parámetro)', () => {
    const { useLocalSearchParams } = jest.requireMock('expo-router');
    useLocalSearchParams.mockReturnValue({
      g: '550e8400-e29b-41d4-a716-446655440000', // valid UUID
      n: 'TestGroup',
      t: 'aa11bb22cc33dd44ee55ff6600112233aa11bb22cc33dd44ee55ff6600112233', // 64 hex chars
      f: '', // empty fingerprint
      e: String(Date.now() + 48 * 60 * 60 * 1000),
    });

    const { queryByText } = render(<JoinGroupScreen />);
    // M3 (revisión final de T-096): no alcanza con que renderice sin tirar — hay
    // que confirmar que el texto de la huella (mocks de i18next devuelven la
    // clave) no aparece cuando `inviterFingerprint` viene vacío.
    expect(queryByText(/join.inviter_fingerprint/)).toBeNull();
  });
});

it('el botón de cerrar (sólo ícono) tiene nombre', () => {
  const { getByRole } = render(<JoinGroupScreen />);
  expect(getByRole('button', { name: 'common.close' })).toBeTruthy();
});

describe('T-354 · link ya canjeado por quien ya no está en el grupo', () => {
  const G = '550e8400-e29b-41d4-a716-446655440000';
  const usado = (bajaPrevia = 0) => marcarJoinUsado({
    token: 'aa11bb22cc33dd44ee55ff6600112233aa11bb22cc33dd44ee55ff6600112233',
    groupId: G, groupName: 'TestGroup', inviterFingerprint: '', expiresAt: Date.now() + 60_000,
  }, bajaPrevia);

  beforeEach(() => useGroupKeyStore.setState({ keys: [] }));

  const copiaConBaja = (at: number) => useGroupStore.setState({ groups: [{
    id: G, memberIds: [], miembros: { ana: { estado: 'out', at } }, isDeleted: false,
  } as unknown as Group] });

  it('volvió con un link nuevo y la copia todavía muestra la baja anterior: no dice que ya no sirve', () => {
    usado(1); // al canjear este link la copia ya mostraba esa baja
    useGroupKeyStore.setState({ keys: [{ groupId: G, key: 'a'.repeat(64), epoch: 1 }] });
    copiaConBaja(1);
    const { queryByText } = render(<JoinGroupScreen />);
    expect(queryByText('join.used_title')).toBeNull();
  });

  it('salió (sin copia ni clave): pide un link nuevo y no ofrece unirse', () => {
    usado();
    const { getByText, queryByText } = render(<JoinGroupScreen />);
    expect(getByText('join.used_title')).toBeTruthy();
    expect(queryByText('join.accept')).toBeNull();
  });

  it('con el reloj del que invitó muy adelantado, igual dice que ya no sirve', () => {
    const { useLocalSearchParams } = jest.requireMock('expo-router');
    useLocalSearchParams.mockReturnValue({
      g: G, n: 'TestGroup', f: '',
      t: 'aa11bb22cc33dd44ee55ff6600112233aa11bb22cc33dd44ee55ff6600112233',
      e: String(Date.now() + 10 * 24 * 60 * 60_000),
    });
    usado();
    copiaConBaja(Date.now());
    const { getByText } = render(<JoinGroupScreen />);
    expect(getByText('join.used_title')).toBeTruthy();
  });

  it('expulsado (conserva la copia y figura afuera): igual', () => {
    usado();
    useGroupKeyStore.setState({ keys: [{ groupId: G, key: 'a'.repeat(64), epoch: 1 }] });
    copiaConBaja(Date.now() + 1_000);
    const { getByText } = render(<JoinGroupScreen />);
    expect(getByText('join.used_title')).toBeTruthy();
  });

  it('recién canjeado y con el grupo sin bajar todavía: no dice que ya no sirve', () => {
    usado();
    useGroupKeyStore.setState({ keys: [{ groupId: G, key: 'a'.repeat(64), epoch: 1 }] });
    const { queryByText } = render(<JoinGroupScreen />);
    expect(queryByText('join.used_title')).toBeNull();
  });
});

it('T-364: el grupo llega con la pantalla abierta y deja de ofrecer unirse', () => {
  useGroupKeyStore.setState({ keys: [] });
  // Otro token: el de arriba ya quedó anotado como canjeado.
  const { useLocalSearchParams } = jest.requireMock('expo-router');
  useLocalSearchParams.mockReturnValue({
    ...useLocalSearchParams(), t: 'bb'.repeat(32),
  });
  const r = render(<JoinGroupScreen />);
  expect(r.getByText('join.accept')).toBeTruthy();
  act(() => {
    useGroupStore.setState({
      groups: [{ id: '550e8400-e29b-41d4-a716-446655440000', memberIds: ['ana'], isDeleted: false } as unknown as Group],
    });
  });
  expect(r.queryByText('join.accept') === null).toBe(true);
});
