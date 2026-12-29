import { processAllContactInvites, publishContactClaim } from '../contactInviteEngine';
import { deriveContactInviteTopic, type ContactInvite } from '../contactInvite';
import { getPeer } from '../contactChannel';
import { ensureWrapKeypair } from '@/src/store/identityStore';
import { recordGuestAccount } from '@/src/store/authStore';
import { olvidarPausaPorRitmo } from '@/src/sync/invitaciones/enviarUnaVez';
import {
  ANA, GOOGLE, INVITADO, anaInvitaContacto, buzon, enlazar, entrar, pedir, reiniciarTelefonos, tomar, vuelta,
} from '@/src/test-utils/dosTelefonosDeContacto';
import { createSecureStorage } from '@/src/utils/secureStorage';

/**
 * T-416: quien comparte su contacto por link relee el buzón en cada vuelta y
 * encuentra siempre el mismo pedido. La tarjeta sale una vez por teléfono, y
 * de nuevo sólo si no salió o si cambió lo que el otro guarda de mí.
 */
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const estado = {
    red: true, seq: 0, sobres: new Map<string, { seq: number; payload: string; sender: string }[]>(),
    caidos: new Set<string>(), pedidos: [] as string[],
    demora: undefined as Promise<void> | undefined,
  };
  return {
    __buzon: estado,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    getRelayClient: () => null,
    esFuncionAusente: () => false,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string, sender: string) => {
      if (!estado.red) return { ok: false, reason: 'network' };
      const seq = ++estado.seq;
      estado.sobres.set(topic, [...(estado.sobres.get(topic) ?? []), { seq, payload, sender }]);
      await estado.demora;
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number, excluir?: string) => {
      const envelopes = (estado.sobres.get(topic) ?? [])
        .filter(s => s.seq > desde && s.sender !== excluir);
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  scheduleNotificationAsync: async () => 'id',
}));
jest.mock('@/src/screens/auth/directorio', () => ({ probarOtroProveedor: async () => false }));
jest.mock('@/src/sync/sesion/directoryAuth', () => ({ signOutOfDirectory: async () => {} }));
jest.mock('@/src/services/push/bajaDePush', () => ({ bajarPushEnLaColaDeSesion: () => {} }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  startRelay: async () => {},
  reiniciarSyncPorCambioDeCuenta: () => {},
  schedulePublish: () => {},
}));

const red = buzon as unknown as { demora?: Promise<void> };

beforeEach(() => {
  reiniciarTelefonos();
  red.demora = undefined;
  olvidarPausaPorRitmo();
});

async function entregas(invite: ContactInvite): Promise<number> {
  const sobres = buzon.sobres.get(await deriveContactInviteTopic(invite.token)) ?? [];
  return (sobres as unknown as { sender: string }[]).filter(s => s.sender === 'd-ana').length;
}

async function betoPide(): Promise<ContactInvite> {
  const invite = anaInvitaContacto();
  await pedir(() => publishContactClaim(invite, 'd-inv'));
  tomar('ana');
  return invite;
}

describe('T-416 · la tarjeta por link sale una sola vez', () => {
  it('diez vueltas dejan una sola entrega, y al otro le llega', async () => {
    const invite = await betoPide();

    for (let i = 0; i < 10; i++) await vuelta();

    expect(await entregas(invite)).toBe(1);
    expect(getPeer(INVITADO.id)).toBeDefined();
    tomar('inv');
    await vuelta();
    expect(getPeer(ANA.id)).toBeDefined();
  });

  it('sólo la primera vuelta es novedad', async () => {
    await betoPide();

    expect(await processAllContactInvites('d-ana')).toBe(true);
    expect(await processAllContactInvites('d-ana')).toBe(false);
  });

  it('si no salió, la vuelta siguiente la manda', async () => {
    const invite = await betoPide();
    // Se corta sólo el envío: el pedido ya está leído.
    buzon.red = false;
    await vuelta();
    expect(await entregas(invite)).toBe(0);

    buzon.red = true;
    await vuelta();
    await vuelta();

    expect(await entregas(invite)).toBe(1);
    tomar('inv');
    await vuelta();
    expect(getPeer(ANA.id)).toBeDefined();
  });

  it('dos vueltas a la vez comparten el envío', async () => {
    const invite = await betoPide();
    let soltar = () => {};
    red.demora = new Promise<void>(r => { soltar = r; });

    const vueltas = [processAllContactInvites('d-ana'), processAllContactInvites('d-ana')];
    await new Promise(r => setTimeout(r, 50));
    soltar();
    await Promise.all(vueltas);

    expect(await entregas(invite)).toBe(1);
  });

  it('la misma persona desde dos teléfonos: una para cada uno', async () => {
    const invite = await betoPide();
    // El segundo teléfono de Beto: misma cuenta, claves de aparato nuevas.
    tomar('inv');
    const primera = ensureWrapKeypair().publicKey;
    createSecureStorage('groupkeys').clearAll();
    entrar(INVITADO);
    expect(ensureWrapKeypair().publicKey).not.toBe(primera);
    await publishContactClaim(invite, 'd-inv2');
    tomar('ana');

    for (let i = 0; i < 3; i++) await vuelta();

    expect(await entregas(invite)).toBe(2);
  });

  it('si quien comparte enlaza su cuenta, sale una vez más con la nueva', async () => {
    tomar('ana');
    const anaInvitada = { ...INVITADO, id: '0b7d3c55-1f2e-4a66-9c1d-7e8f9a0b1c2d', name: 'Ana' };
    entrar(anaInvitada);
    recordGuestAccount(anaInvitada.id);
    const invite = await betoPide();
    await vuelta();
    expect(await entregas(invite)).toBe(1);

    enlazar({ ...GOOGLE, id: '100000000000000000009', name: 'Ana' });
    for (let i = 0; i < 3; i++) await vuelta();

    expect(await entregas(invite)).toBe(2);
    tomar('inv');
    await vuelta();
    expect(getPeer('100000000000000000009')).toBeDefined();
  });
});
