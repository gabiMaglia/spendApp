/** T-299 · el puente a expo-notifications: nunca lanza, degrada a «sin push». */
const mockNotif = {
  getPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  addPushTokenListener: jest.fn(),
  getPresentedNotificationsAsync: jest.fn(),
  dismissNotificationAsync: jest.fn(),
};
let mockModulo: typeof mockNotif | null = mockNotif;
jest.mock('@/src/services/nativoNotificaciones', () => ({ cargarNotificaciones: () => mockModulo }));
const mockCanal = jest.fn();
jest.mock('../canalAndroid', () => ({ asegurarCanalAndroid: () => mockCanal() }));

import { permisoConcedido, tokenExpo, alCambiarToken, limpiarPushMostradas } from '../pushNativo';

beforeEach(() => {
  Object.values(mockNotif).forEach(f => f.mockReset());
  mockModulo = mockNotif;
  mockCanal.mockReset().mockResolvedValue(undefined);
});

describe('permisoConcedido', () => {
  it('lee el permiso SIN pedirlo', async () => {
    mockNotif.getPermissionsAsync.mockResolvedValue({ granted: true });
    expect(await permisoConcedido()).toBe(true);
    mockNotif.getPermissionsAsync.mockResolvedValue({ granted: false });
    expect(await permisoConcedido()).toBe(false);
  });
  it('sin módulo nativo o si lanza: false', async () => {
    mockNotif.getPermissionsAsync.mockRejectedValue(new Error('x'));
    expect(await permisoConcedido()).toBe(false);
    mockModulo = null;
    expect(await permisoConcedido()).toBe(false);
  });
});

describe('tokenExpo', () => {
  it('devuelve el token de Expo', async () => {
    mockNotif.getExpoPushTokenAsync.mockResolvedValue({ type: 'expo', data: 'ExponentPushToken[abcdefghijklmnopqrstuv]' });
    expect(await tokenExpo()).toBe('ExponentPushToken[abcdefghijklmnopqrstuv]');
  });
  it('Android sin google-services (o sin red): null en silencio', async () => {
    mockNotif.getExpoPushTokenAsync.mockRejectedValue(new Error('Default FirebaseApp is not initialized'));
    expect(await tokenExpo()).toBeNull();
  });
  it('un valor que no es token de Expo se descarta', async () => {
    mockNotif.getExpoPushTokenAsync.mockResolvedValue({ type: 'expo', data: 'otra-cosa' });
    expect(await tokenExpo()).toBeNull();
  });
});

describe('tokenExpo y el canal de Android', () => {
  it('crea el canal ANTES de pedir el token', async () => {
    const orden: string[] = [];
    mockCanal.mockImplementation(async () => { orden.push('canal'); });
    mockNotif.getExpoPushTokenAsync.mockImplementation(async () => { orden.push('token'); return { data: 'ExponentPushToken[abcdefghijklmnopqrstuv]' }; });
    await tokenExpo();
    expect(orden).toEqual(['canal', 'token']);
  });
});

describe('alCambiarToken', () => {
  it('suscribe y devuelve la baja', () => {
    const remove = jest.fn();
    mockNotif.addPushTokenListener.mockReturnValue({ remove });
    const cb = jest.fn();
    const baja = alCambiarToken(cb);
    expect(mockNotif.addPushTokenListener).toHaveBeenCalledWith(cb);
    baja();
    expect(remove).toHaveBeenCalled();
  });
  it('sin módulo: baja vacía', () => {
    mockModulo = null;
    expect(() => alCambiarToken(jest.fn())()).not.toThrow();
  });
});

describe('limpiarPushMostradas', () => {
  it('descarta sólo las que llegaron por push, no los avisos locales', async () => {
    mockNotif.getPresentedNotificationsAsync.mockResolvedValue([
      { request: { identifier: 'a', trigger: { type: 'push' } } },
      { request: { identifier: 'b', trigger: null } },
      { request: { identifier: 'c', trigger: { type: 'push' } } },
    ]);
    await limpiarPushMostradas();
    expect(mockNotif.dismissNotificationAsync.mock.calls.map(c => c[0])).toEqual(['a', 'c']);
  });
  it('no lanza si el módulo falla', async () => {
    mockNotif.getPresentedNotificationsAsync.mockRejectedValue(new Error('x'));
    await expect(limpiarPushMostradas()).resolves.toBeUndefined();
  });
});
