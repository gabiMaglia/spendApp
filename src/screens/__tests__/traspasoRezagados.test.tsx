/** T-396: leer el buzón antes de traspasar, y avisar de lo que igual llegó tarde. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { HojaDeTraspaso } from '@/src/screens/groupDetail/components/HojaDeTraspaso';
import { RecurrentesRezagados } from '@/src/screens/groupDetail/components/RecurrentesRezagados';
import { router } from 'expo-router';
import { useAuthStore } from '@/src/store/authStore';
import { TOPE_LECTURA_PREVIA_MS } from '@/src/services/leerAntesDeTraspasar';
import { marcarRezagadosVistos, rezagadosVistos } from '@/src/services/recurrentesDelTraspaso';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { telefono, usar } from '@/src/test-utils/dosTelefonos';
import type { RecurringExpense, User } from '@/src/types/models';

import { schedulePublish } from '@/src/sync/motor/relayEngine';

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
  return {
    ...r,
    cerrar: () => r.rerender(<HojaDeTraspaso visible={false} {...props} />),
    abrir: () => r.rerender(<HojaDeTraspaso visible {...props} />),
  };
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

/** Una lectura que termina cuando el test quiere. */
function lecturaPendiente() {
  const fin: (() => void)[] = [];
  mockDrain.mockImplementation((_g: string, alLeer: AlLeer) =>
    new Promise<number>(ok => { fin.push(() => { alLeer(true, true); ok(0); }); }));
  return () => act(async () => { fin.shift()!(); });
}

it('cerrar y reabrir mientras lee: la lectura vieja no traspasa; hay que confirmar de nuevo', async () => {
  const terminar = lecturaPendiente();
  const r = hoja();
  await confirmar(r);
  r.cerrar();
  r.abrir();
  await terminar();
  expect(nuevos()).toHaveLength(0);
  await confirmar(r);
  await terminar();
  expect(nuevos()).toHaveLength(1);
});

it('si la hoja se desmonta mientras lee, no traspasa', async () => {
  const terminar = lecturaPendiente();
  const r = hoja();
  await confirmar(r);
  r.unmount();
  await terminar();
  expect(nuevos()).toHaveLength(0);
});

it('si cambia la cuenta mientras lee, no traspasa', async () => {
  const terminar = lecturaPendiente();
  await confirmar(hoja());
  act(() => useAuthStore.setState({ currentUser: { id: 'b', name: 'Beto' } as User }));
  await terminar();
  expect(nuevos()).toHaveLength(0);
});

it('traspasa el grupo como quedó después de leer, y publica los dos', async () => {
  mockDrain.mockImplementation(lee(true, () =>
    useGroupStore.getState().updateGroup('g-viejo', { name: 'Renombrado' })));
  await confirmar(hoja());
  const nuevo = nuevos()[0]!;
  expect(nuevo.name).toMatch(/^Renombrado/);
  const publicados = jest.mocked(schedulePublish).mock.calls.map(c => c[0]);
  expect(publicados).toEqual(expect.arrayContaining(['g-viejo', nuevo.id]));
});

it('si el traspaso de otro baja en esa lectura, no traspasa otra vez', async () => {
  mockDrain.mockImplementation(lee(true, () =>
    useGroupStore.getState().updateGroup('g-viejo', { supersededByGroupId: 'de-otro' })));
  await confirmar(hoja());
  expect(nuevos()).toHaveLength(0);
});

/** Traspasa sin buzón y después «bajan» recurrentes en el grupo viejo. */
async function conRezagados(cuantos = 1) {
  mockHayBuzon = false;
  await confirmar(hoja());
  const nuevo = nuevos()[0]!;
  const llegan = (n: number) => act(() => useRecurringStore.setState({
    recurring: Array.from({ length: n }, (_, i) => ({ ...plantilla, id: `r-${i}` })),
  }));
  llegan(cuantos);
  const pintar = () => render(<RecurrentesRezagados group={nuevo} />);
  return { llegan, pintar, r: pintar() };
}
const titulo = (r: ReturnType<typeof render>) => r.queryByText(/^group_detail\.stranded_recurring_(title|many)/);
const tocar = (r: ReturnType<typeof render>, id: string) =>
  act(async () => { fireEvent.press(r.getByTestId(id)); });

it('un solo aviso con el número, sin nada escrito por otro, y no copia nada', async () => {
  const { r } = await conRezagados(3);
  expect(r.getByText('group_detail.stranded_recurring_title({"count":3})')).toBeTruthy();
  expect(r.queryByText(/Gimnasio|1000|Beto/)).toBeNull();
  expect(vivas().map(x => x.groupId)).toEqual(['g-viejo', 'g-viejo', 'g-viejo']);
});

it('«Ver» lleva a Recurrentes sin descartar', async () => {
  const { r } = await conRezagados();
  await tocar(r, 'rezagados-ver');
  expect(router.push).toHaveBeenCalledWith('/personal/recurrentes');
  expect(titulo(r)).toBeTruthy();
});

it('«Entendido» lo descarta; vuelve sólo si aparece uno nuevo', async () => {
  const { r, llegan, pintar } = await conRezagados(2);
  await tocar(r, 'rezagados-entendido');
  expect(titulo(r)).toBeNull();
  r.unmount();
  const otra = pintar();
  expect(titulo(otra)).toBeNull();
  llegan(1); // se canceló uno: no hay nada nuevo
  expect(titulo(otra)).toBeNull();
  llegan(3);
  expect(titulo(otra)).toBeTruthy();
});

it.each([
  [20, 'group_detail.stranded_recurring_title({"count":20})'],
  [500, 'group_detail.stranded_recurring_many({"max":20})'],
])('con %i sigue siendo un aviso, con tope en el número', async (cuantos, clave) => {
  const { r } = await conRezagados(cuantos);
  expect(r.getByText(clave)).toBeTruthy();
});

it('sin rezagados no hay aviso', async () => {
  const { r } = await conRezagados(0);
  expect(titulo(r)).toBeNull();
});

it('descartar en un grupo no olvida lo descartado en otro', () => {
  marcarRezagadosVistos('g1', ['r1']);
  marcarRezagadosVistos('g2', ['r2']);
  expect(rezagadosVistos('g1')).toEqual(['r1']);
});

it('si el grupo anterior se borra, el aviso se va', async () => {
  const { r } = await conRezagados(1);
  expect(titulo(r)).toBeTruthy();
  act(() => useGroupStore.getState().updateGroup('g-viejo', { isDeleted: true }));
  expect(titulo(r)).toBeNull();
});
