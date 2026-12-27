/**
 * T-309 · el motor avisa cuando termina una lectura completa (arranque o
 * vuelta de poll / primer plano) y si salió bien. Mismos mocks que
 * `relayEngineSesion.test.ts`: el motor corre de verdad, sólo la red es falsa.
 */
jest.mock('@/src/sync/sesion/relaySession', () => ({
  ensureRelaySession: jest.fn(async () => 'anonymous'),
  bindAuthRefreshToAppState: jest.fn(() => jest.fn()),
  haySesionEnCurso: jest.fn(() => false),
  reabrirSesionAnonima: jest.fn(),
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  isRelayConfigured: () => true,
  subscribeTopic: jest.fn(() => () => {}),
  sendEnvelope: jest.fn(async () => ({ ok: true, seq: 1 })),
  fetchSince: jest.fn(async () => ({ ok: true, envelopes: [], cursor: 0, more: false })),
  deleteMyEnvelopes: jest.fn(async () => ({ ok: true, deleted: 0 })),
  getRelayClient: () => null,
  esFuncionAusente: () => false,
}));
jest.mock('@/src/sync/invitaciones/inviteEngine', () => ({
  activeInvites: () => [],
  processInvite: jest.fn(async () => [] as string[]),
  processAllInvites: jest.fn(async () => [] as string[]),
}));
jest.mock('@/src/sync/contactos/contactChannel', () => ({
  ensureContactSecret: () => null,
  deriveContactTopic: jest.fn(async () => 'topic-contactos'),
  drainContacts: jest.fn(async () => ({ cursor: 0, added: 0, joinedGroups: [], conflictedGroups: [] })),
  sendGroupKey: jest.fn(async () => true),
  sendGroupKeyResultado: jest.fn(async () => ({ ok: true, seq: 1 })),
  announceContact: jest.fn(async () => true),
  listPeers: () => ({}),
  myContactCard: () => null,
  cardFingerprint: () => '',
  cardYaEnviada: () => false,
  marcarCardEnviada: () => {},
}));
jest.mock('@/src/sync/contactos/contactInviteEngine', () => ({ processAllContactInvites: jest.fn(async () => false) }));

import { startRelay, stopRelay, POLL_CAIDO_MS, reiniciarSyncPorCambioDeCuenta } from '../relayEngine';
import { alTerminarLectura, avisarLectura, pedirRelectura, ultimaLectura } from '../lecturaTerminada';
import { useNovedadesEnCamino } from '@/src/store/novedadesEnCamino';
import { useAuthStore } from '@/src/store/authStore';
import type { User } from '@/src/types/models';

const mockEnsure = jest.requireMock('@/src/sync/sesion/relaySession').ensureRelaySession as jest.Mock;

let resultados: boolean[];
let baja: () => void;

beforeEach(() => {
  jest.useFakeTimers();
  useAuthStore.setState({ currentUser: { id: 'u1' } as User });
  mockEnsure.mockReset().mockResolvedValue('anonymous');
  resultados = [];
  baja = alTerminarLectura(ok => resultados.push(ok));
});

afterEach(() => {
  baja();
  stopRelay();
  jest.useRealTimers();
});

describe('fin de lectura del motor', () => {
  it('la cadena de arranque que termina bien avisa ok', async () => {
    await startRelay();
    expect(resultados).toEqual([true]);
  });

  it('sin sesión del buzón (con usuario) la lectura cuenta como fallida', async () => {
    mockEnsure.mockResolvedValue('none');
    await startRelay();
    expect(resultados).toEqual([false]);
  });

  it('si la sesión revienta, la lectura cuenta como fallida', async () => {
    mockEnsure.mockRejectedValue(new Error('boom'));
    await startRelay();
    expect(resultados).toEqual([false]);
  });

  it('una vuelta de poll exitosa avisa ok', async () => {
    await startRelay();
    resultados.length = 0;
    await jest.advanceTimersByTimeAsync(POLL_CAIDO_MS + 50);
    expect(resultados).toEqual([true]);
  });

  it('una vuelta de poll sin sesión avisa fallo', async () => {
    await startRelay();
    resultados.length = 0;
    mockEnsure.mockResolvedValue('none');
    await jest.advanceTimersByTimeAsync(POLL_CAIDO_MS + 50);
    expect(resultados).toContain(false);
  });

  it('pedirRelectura relee todo y avisa el resultado', async () => {
    await startRelay();
    resultados.length = 0;
    pedirRelectura();
    await jest.advanceTimersByTimeAsync(50);
    expect(resultados).toEqual([true]);
  });
});

describe('qué cuenta como lectura (T-309 ronda 2)', () => {
  it('el aviso sale ANTES de los ganchos posteriores', async () => {
    let avisadoAntes: boolean | null = null;
    jest.spyOn(require('../ganchoPostSync'), 'ejecutarGanchoPostSync').mockImplementation(async () => {
      avisadoAntes = resultados.length > 0;
    });
    await startRelay();
    expect(avisadoAntes).toBe(true);
  });

  it('un rechazo del gancho posterior NO es una lectura fallida', async () => {
    jest.spyOn(require('../ganchoPostSync'), 'ejecutarGanchoPostSync').mockRejectedValue(new Error('gancho'));
    await startRelay().catch(() => {});
    expect(resultados).toEqual([true]);
  });

  it('en la vuelta de poll tampoco cuenta un rechazo del gancho', async () => {
    await startRelay();
    resultados.length = 0;
    jest.spyOn(require('../ganchoPostSync'), 'ejecutarGanchoPostSync').mockRejectedValue(new Error('gancho'));
    await jest.advanceTimersByTimeAsync(POLL_CAIDO_MS + 50);
    expect(resultados).toEqual([true]);
  });
});

it('un cambio de cuenta apaga la búsqueda de la cuenta anterior', () => {
  useNovedadesEnCamino.setState({ estado: 'buscando', animando: true });
  reiniciarSyncPorCambioDeCuenta();
  expect(useNovedadesEnCamino.getState().estado).toBe('idle');
  expect(useNovedadesEnCamino.getState().animando).toBe(false);
});

it('T-387: al cambiar de cuenta, la lectura de la anterior no vale', () => {
  avisarLectura(true);
  reiniciarSyncPorCambioDeCuenta();
  expect(ultimaLectura()).toBeNull();
});
