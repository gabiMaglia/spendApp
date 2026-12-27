import { act, renderHook } from '@testing-library/react-native';
import { useConflictoForzado, useRemitentesConOferta } from '@/src/hooks/useOfertasDeClave';
import { marcarConflictoForzado, olvidarOfertas, registrarOferta } from '@/src/sync/invitaciones/groupKeyOffers';
import { useAuthStore } from '@/src/store/authStore';
import type { User } from '@/src/types/models';

/** T-375: con la hoja de conflicto abierta, lo que llega se ve. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const oferta = (fromUserId: string, key: string) =>
  ({ groupId: 'g1', fromUserId, key: key.repeat(32), epoch: 1, origen: 'contact' as const, receivedAt: 0, adoptada: false });

beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: 'yo' } as User });
  olvidarOfertas('g1');
});

it('una oferta que llega se suma a los remitentes', () => {
  const { result } = renderHook(() => useRemitentesConOferta('g1'));
  act(() => { registrarOferta(oferta('beto', 'cd')); });
  expect(result.current).toEqual(['beto']);
  act(() => { registrarOferta(oferta('mallory', 'ab')); });
  expect(result.current).toEqual(['beto', 'mallory']);
  act(() => { olvidarOfertas('g1'); });
  expect(result.current.length).toBe(0);
});

it('sin grupo no hay remitentes', () => {
  const { result } = renderHook(() => useRemitentesConOferta(null));
  expect(result.current.length).toBe(0);
});

it('un conflicto que se vuelve forzado se ve', () => {
  const { result } = renderHook(() => useConflictoForzado('g1'));
  expect(result.current).toBe(false);
  act(() => { marcarConflictoForzado('g1'); });
  expect(result.current).toBe(true);
});
