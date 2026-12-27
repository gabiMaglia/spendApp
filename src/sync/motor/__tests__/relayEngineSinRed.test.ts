/** T-316: el motor reintenta los pedidos pendientes, y una lectura sin red termina en error (SYN-6). */
import { startRelay, stopRelay } from '../relayEngine';
import { ultimaLectura, pedirRelectura, alTerminarLectura } from '../lecturaTerminada';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { reintentarReclamos } from '@/src/sync/invitaciones/reclamosPendientes';
import { drainGroup } from '../relaySync';
import type { Group, User } from '@/src/types/models';

jest.mock('@/src/sync/adaptadores/supabase/relay', () => ({
  isRelayConfigured: () => true,
  subscribeTopic: () => () => {},
}));
jest.mock('@/src/sync/sesion/relaySession', () => ({
  ensureRelaySession: jest.fn(async () => 'anonymous'),
  haySesionEnCurso: () => false,
  reabrirSesionAnonima: jest.fn(),
  bindAuthRefreshToAppState: () => () => {},
}));
jest.mock('../relaySync', () => ({
  drainGroup: jest.fn(),
  sigueSiendoLaClave: () => true,
  publishToGroup: jest.fn(async () => ({ ok: true })),
}));
jest.mock('@/src/sync/invitaciones/inviteEngine', () => ({
  activeInvites: () => [],
  processInvite: jest.fn(async () => []),
  processAllInvites: jest.fn(async () => []),
}));
jest.mock('@/src/sync/invitaciones/reclamosPendientes', () => ({
  reintentarReclamos: jest.fn(async () => 0),
}));
jest.mock('@/src/sync/contactos/contactInviteEngine', () => ({ processAllContactInvites: jest.fn(async () => false) }));
jest.mock('@/src/sync/contactos/motorDeContactos', () => ({
  anunciarMiTarjeta: jest.fn(async () => {}),
  reenviarClavesDeGrupo: jest.fn(async () => {}),
  drainContactsNow: jest.fn(async () => {}),
  entregarAnunciosPendientes: jest.fn(async () => {}),
  announceGroupToContacts: jest.fn(),
  __resetReenvioClaves: jest.fn(),
}));
jest.mock('@/src/sync/confianza/deviceKeys', () => ({ verifyMyKeyRegistered: jest.fn() }));

const drain = drainGroup as jest.Mock;
const reintentar = reintentarReclamos as jest.Mock;
const ME = 'ua';
const grupo = (id: string) => ({
  id, name: id, memberIds: [ME], currency: 'ARS', createdAt: 0, createdById: ME, updatedAt: 1, isDeleted: false,
} as unknown as Group);
const sinRed = { ok: false, reason: 'network' };
const leido = { ok: true, applied: 0, skipped: 0, cursor: 0, completo: true, alFondo: true };

function releer(): Promise<boolean> {
  return new Promise(resolve => {
    const soltar = alTerminarLectura(ok => { soltar(); resolve(ok); });
    pedirRelectura();
  });
}

beforeEach(() => {
  createSecureStorage('groupkeys').clearAll();
  useAuthStore.setState({ currentUser: { id: ME, name: 'A' } as User });
  useGroupStore.setState({ groups: [grupo('g1'), grupo('g2')] });
  useGroupKeyStore.setState({ keys: ['g1', 'g2'].map(groupId => ({ groupId, key: 'ab'.repeat(32), epoch: 1 })) });
  drain.mockReset().mockResolvedValue(leido);
  reintentar.mockClear();
});
afterEach(() => stopRelay());

describe('lectura sin red (SYN-6)', () => {
  it('si no se pudo leer ningún grupo termina en error, y la siguiente buena lo limpia', async () => {
    drain.mockResolvedValue(sinRed);
    await startRelay();
    expect(ultimaLectura()?.ok).toBe(false);
    expect(await releer()).toBe(false);
    drain.mockResolvedValue(leido);
    expect(await releer()).toBe(true);
  });

  it('un solo grupo roto no marca error', async () => {
    drain.mockResolvedValueOnce(sinRed).mockResolvedValue(leido);
    await startRelay();
    expect(ultimaLectura()?.ok).toBe(true);
  });

  it.each(['key_changed', 'no_key'])('%s no cuenta como lectura fallida', async reason => {
    drain.mockResolvedValue({ ok: false, reason });
    await startRelay();
    expect(ultimaLectura()?.ok).toBe(true);
  });

  it('sin grupos la lectura es buena', async () => {
    useGroupStore.setState({ groups: [] });
    await startRelay();
    expect(ultimaLectura()?.ok).toBe(true);
  });
});

describe('reintento de pedidos pendientes (T-316)', () => {
  it('corre al abrir la app y en cada vuelta del poll', async () => {
    await startRelay();
    expect(reintentar).toHaveBeenCalledTimes(1);
    await releer();
    await new Promise(r => setTimeout(r, 0));
    expect(reintentar).toHaveBeenCalledTimes(2);
  });

  it('un reintento colgado no retiene el arranque', async () => {
    reintentar.mockReturnValueOnce(new Promise(() => {}));
    await startRelay();
    expect(drain).toHaveBeenCalled();
    expect(ultimaLectura()?.ok).toBe(true);
  }, 2_000);

  it('si en el poll salió un pedido, reinicia el motor para escuchar la respuesta', async () => {
    await startRelay();
    reintentar.mockResolvedValueOnce(1);
    await releer();
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
    expect(reintentar).toHaveBeenCalledTimes(3);
  });
});
