import { atenderRespuestaDeArranque, onNotificationTap, olvidarRespuestasAtendidas } from '@/src/services/notificacionTap';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';
import { __resetLecturaTerminada, registrarRelectura } from '@/src/sync/motor/lecturaTerminada';

let mockUltima: unknown = null;
let mockListener: ((r: unknown) => void) | null = null;

jest.mock('expo-notifications', () => ({
  getLastNotificationResponse: () => mockUltima,
  addNotificationResponseReceivedListener: (fn: (r: unknown) => void) => {
    mockListener = fn;
    return { remove: jest.fn() };
  },
}));

const respuesta = (id: string, trigger: unknown, data: Record<string, unknown> = {}) => ({
  notification: { request: { identifier: id, trigger, content: { data } } },
});
const PUSH = { type: 'push' };

beforeEach(() => {
  jest.useFakeTimers();
  mockUltima = null;
  mockListener = null;
  olvidarRespuestasAtendidas();
  __resetLecturaTerminada();
  registrarRelectura(jest.fn());
  useNovedadesEnCamino.getState().reiniciar();
});
afterEach(() => { useNovedadesEnCamino.getState().reiniciar(); jest.useRealTimers(); });

const estado = () => useNovedadesEnCamino.getState().estado;

describe('tap en la push remota enciende la búsqueda (T-309)', () => {
  it('app en background: el listener pasa a buscando', () => {
    onNotificationTap(jest.fn());
    mockListener!(respuesta('p1', PUSH));
    expect(estado()).toBe('buscando');
  });

  it('app cerrada: la respuesta de arranque pasa a buscando', () => {
    mockUltima = respuesta('p1', PUSH);
    atenderRespuestaDeArranque(jest.fn());
    expect(estado()).toBe('buscando');
  });

  it('una respuesta se atiende una sola vez', () => {
    onNotificationTap(jest.fn());
    const r = respuesta('p1', PUSH);
    mockListener!(r);
    useNovedadesEnCamino.getState().reiniciar();
    mockUltima = r;
    atenderRespuestaDeArranque(jest.fn());
    expect(estado()).toBe('idle');
  });

  it('un aviso local no cambia nada', () => {
    onNotificationTap(jest.fn());
    mockListener!(respuesta('l1', null));
    expect(estado()).toBe('idle');
  });

  it('el resumen (con destino) navega y no anima', () => {
    const ir = jest.fn();
    onNotificationTap(ir);
    mockListener!(respuesta('r1', null, { destino: '/(tabs)/activity' }));
    expect(ir).toHaveBeenCalledWith('/(tabs)/activity');
    expect(estado()).toBe('idle');
  });

  it('una respuesta de arranque local tampoco anima', () => {
    mockUltima = respuesta('l1', null);
    atenderRespuestaDeArranque(jest.fn());
    expect(estado()).toBe('idle');
  });
});
