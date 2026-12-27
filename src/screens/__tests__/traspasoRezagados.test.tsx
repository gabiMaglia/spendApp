/** T-396: leer el buzón antes de traspasar, y ofrecer lo que igual llegó tarde. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { HojaDeTraspaso } from '@/src/screens/groupDetail/components/HojaDeTraspaso';
import { RecurrentesRezagados } from '@/src/screens/groupDetail/components/RecurrentesRezagados';
import { TOPE_LECTURA_PREVIA_MS } from '@/src/services/leerAntesDeTraspasar';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { telefono, usar } from '@/src/test-utils/dosTelefonos';
import type { RecurringExpense, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), deviceId: () => 'dev',
}));
let mockHayBuzon = true;
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  ...jest.requireActual('@/src/sync/adaptadores/supabase/relay'),
  isRelayConfigured: () => mockHayBuzon,
}));
const mockDrain = jest.fn();
jest.mock('@/src/sync/motor/agendaDeDrenaje', () => ({
  drainNow: (...a: unknown[]) => mockDrain(...a),
}));

type AlLeer = (ok: boolean, alFondo?: boolean) => void;
const lee = (ok: boolean, alBajar?: () => void) => async (_g: string, alLeer: AlLeer) => {
  alBajar?.();
  alLeer(ok, ok);
  return 0;
};

const YO = { id: 'a', name: 'Ana' } as User;
const plantilla: RecurringExpense = {
  id: 'r-b', groupId: 'g-viejo', description: 'Gimnasio', amount: 1000, currency: 'ARS', paidById: 'b',
  splitMode: 'equal', memberIds: ['a', 'b'], category: 'other',
  rule: { frequency: 'monthly', startDate: Date.now() }, lastMaterializedAt: Date.now(), isActive: true,
  createdAt: 1, createdById: 'b', updatedAt: 1, isDeleted: false,
};
const bajaLaPlantilla = () => useRecurringStore.setState({ recurring: [plantilla] });
const nuevos = () => useGroupStore.getState().groups.filter(g => g.id !== 'g-viejo');
const vivas = () => useRecurringStore.getState().recurring.filter(r => !r.isDeleted);

beforeEach(() => {
  jest.useFakeTimers();
  mockHayBuzon = true;
  mockDrain.mockReset();
  flushScopedWrites();
  createSecureStorage('groups').clearAll();
  useGroupKeyStore.setState({ keys: [] });
  usar({ ...telefono('a'), user: YO });
  useGroupKeyStore.getState().ensureKey('g-viejo');
});
afterEach(() => jest.useRealTimers());

const hoja = (onClose = jest.fn()) => {
  const props = { group: useGroupStore.getState().getById('g-viejo')!, currentUser: YO, cantidadGastos: 1, onClose };
  const r = render(<HojaDeTraspaso visible {...props} />);
  return { ...r, cerrar: () => r.rerender(<HojaDeTraspaso visible={false} {...props} />) };
};
const confirmar = (r: ReturnType<typeof hoja>) =>
  act(async () => { fireEvent.press(r.getByTestId('traspaso-confirmar-btn')); });

it('lee el grupo antes de traspasar: el recurrente que baja ahí se traspasa', async () => {
  mockDrain.mockImplementation(lee(true, bajaLaPlantilla));
  await confirmar(hoja());
  expect(vivas().map(r => r.groupId)).toEqual([nuevos()[0]!.id]);
});

it('sin red no bloquea: traspasa con lo que hay', async () => {
  mockDrain.mockImplementation(lee(false));
  await confirmar(hoja());
  expect(nuevos()).toHaveLength(1);
});

it('si el buzón no contesta, traspasa al vencer el tope', async () => {
  mockDrain.mockImplementation(() => new Promise(() => {}));
  await confirmar(hoja());
  expect(nuevos()).toHaveLength(0);
  await act(async () => { jest.advanceTimersByTime(TOPE_LECTURA_PREVIA_MS); });
  expect(nuevos()).toHaveLength(1);
});

it('lee hasta el final aunque venga en páginas', async () => {
  mockDrain
    .mockImplementationOnce(async (_g: string, alLeer: AlLeer) => { alLeer(true, false); return 1; })
    .mockImplementation(lee(true, bajaLaPlantilla));
  await confirmar(hoja());
  expect(vivas().map(r => r.groupId)).toEqual([nuevos()[0]!.id]);
});

it('doble toque mientras lee: un solo grupo', async () => {
  mockDrain.mockImplementation(lee(true));
  const r = hoja();
  await act(async () => {
    fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));
    fireEvent.press(r.getByTestId('traspaso-confirmar-btn'));
  });
  expect(nuevos()).toHaveLength(1);
});

it('si cierra la hoja mientras lee, no traspasa', async () => {
  let terminar = () => {};
  mockDrain.mockImplementation((_g: string, alLeer: AlLeer) =>
    new Promise<number>(ok => { terminar = () => { alLeer(true, true); ok(0); }; }));
  const r = hoja();
  await confirmar(r);
  r.cerrar();
  await act(async () => { terminar(); });
  expect(nuevos()).toHaveLength(0);
});

it('si el traspaso de otro baja en esa lectura, no traspasa otra vez', async () => {
  mockDrain.mockImplementation(lee(true, () =>
    useGroupStore.getState().updateGroup('g-viejo', { supersededByGroupId: 'de-otro' })));
  await confirmar(hoja());
  expect(nuevos()).toHaveLength(0);
});

it('lo que llegó tarde se muestra con descripción, monto y autor, y se pasa con un toque', async () => {
  mockHayBuzon = false;
  await confirmar(hoja());
  const nuevo = nuevos()[0]!;
  act(bajaLaPlantilla);
  const nombre = jest.fn((id: string) => (id === 'b' ? 'Beto' : 'Ana'));
  const r = render(<RecurrentesRezagados group={nuevo} getUserName={nombre} />);
  expect(r.getByText(/Gimnasio · .*10.*stranded_recurring_by/)).toBeTruthy();
  expect(nombre).toHaveBeenCalledWith('b');

  await act(async () => { fireEvent.press(r.getByTestId('rezagado-pasar-r-b')); });

  expect(vivas().map(x => [x.groupId, x.createdById])).toEqual([[nuevo.id, 'a']]);
  expect(r.queryByTestId('rezagado-pasar-r-b')).toBeNull();
});
