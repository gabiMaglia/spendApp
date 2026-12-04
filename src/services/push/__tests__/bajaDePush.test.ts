/** T-299 · la baja del push en el logout va en la cola de sesión, acotada en el tiempo. */
const mockOrden: string[] = [];
const mockBaja = jest.fn();
jest.mock('../iniciarPush', () => ({ darDeBajaPush: () => mockBaja() }));
jest.mock('@/src/sync/sesion/relaySessionStorage', () => ({
  encolarOperacionDeSesion: <T,>(fn: () => Promise<T>) => { mockOrden.push('encolada'); return fn(); },
}));

import { bajarPushEnLaColaDeSesion, TOPE_BAJA_MS } from '../bajaDePush';

beforeEach(() => { jest.useFakeTimers(); mockOrden.length = 0; mockBaja.mockReset(); });
afterEach(() => jest.useRealTimers());

it('se encola en la cola de la sesión del buzón (para correr antes de que se cierre)', async () => {
  mockBaja.mockResolvedValue(undefined);
  await bajarPushEnLaColaDeSesion();
  expect(mockOrden).toEqual(['encolada']);
  expect(mockBaja).toHaveBeenCalledTimes(1);
});

it('se encola de forma SÍNCRONA: el llamador sigue con el signOut en el mismo tick', () => {
  mockBaja.mockResolvedValue(undefined);
  void bajarPushEnLaColaDeSesion();
  expect(mockOrden).toEqual(['encolada']);
});

it('una baja colgada se corta al tope y libera la cola', async () => {
  mockBaja.mockReturnValue(new Promise(() => {}));
  const p = bajarPushEnLaColaDeSesion();
  await jest.advanceTimersByTimeAsync(TOPE_BAJA_MS + 1);
  await expect(p).resolves.toBeUndefined();
});

it('no lanza si la baja rechaza', async () => {
  mockBaja.mockRejectedValue(new Error('x'));
  await expect(bajarPushEnLaColaDeSesion()).resolves.toBeUndefined();
});
