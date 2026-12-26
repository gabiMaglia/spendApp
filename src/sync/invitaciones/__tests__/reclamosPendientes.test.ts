import { publishClaim } from '../inviteEngine';
import { publishContactClaim } from '@/src/sync/contactos/contactInviteEngine';
import { reintentarReclamos } from '../reclamosPendientes';
import { createInvite, generateIdentity, generateWrapKeypair } from '../groupInvite';
import * as grupoLink from '../groupInvite';
import { createContactInvite } from '@/src/sync/contactos/contactInvite';
import * as contactoLink from '@/src/sync/contactos/contactInvite';
import { savePeer } from '@/src/sync/contactos/contactChannel';
import { olvidarPausaPorRitmo } from '../enviarUnaVez';
import {
  listPendingJoins, listPendingContactClaims, savePendingJoin,
} from '@/src/store/identityStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useNoticeInboxStore } from '@/src/store/noticeInboxStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { textFor } from '@/src/services/textoAvisos';
import i18n from '@/src/i18n';
import type { User } from '@/src/types/models';

jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => {},
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  scheduleNotificationAsync: async () => 'id',
}));

jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const estado = {
    modo: 'ok' as 'ok' | 'network' | 'too_large' | 'rate_limited' | 'colgado',
    enviados: [] as string[],
    intentos: 0,
    antesDeResponder: null as null | (() => void),
  };
  return {
    __estado: estado,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string) => {
      estado.intentos++;
      estado.antesDeResponder?.();
      if (estado.modo === 'colgado') return new Promise(() => {});
      if (estado.modo !== 'ok') return { ok: false, reason: estado.modo };
      estado.enviados.push(topic);
      return { ok: true, seq: estado.enviados.length };
    },
    fetchSince: async () => ({ ok: true, envelopes: [], cursor: 0 }),
  };
});

const relay = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __estado: { modo: string; enviados: string[]; intentos: number; antesDeResponder: null | (() => void) };
}).__estado;

const usuario = (id: string): User => ({
  id, name: id, email: `${id}@t.com`, authProvider: 'google', createdAt: 0, updatedAt: 0, isDeleted: false,
});
const ANA = usuario('u-ana');
const BETO = usuario('u-beto');

const entrar = (u: User | null) => useAuthStore.setState({ currentUser: u });
const invitacion = (now = Date.now()) => createInvite('g1', 'Viaje', generateIdentity().publicKey, now);
const contacto = () =>
  createContactInvite('Caro', generateIdentity().publicKey, generateWrapKeypair().publicKey);
const avisos = () => useNoticeInboxStore.getState().items.map(i => i.notice);
const HORA = 60 * 60 * 1000;

beforeEach(() => {
  createSecureStorage('groupkeys').clearAll();
  createSecureStorage('users').clearAll();
  useNoticeInboxStore.setState({ items: [] });
  useGroupKeyStore.setState({ keys: [] });
  relay.modo = 'ok';
  relay.enviados = [];
  relay.intentos = 0;
  olvidarPausaPorRitmo();
  jest.restoreAllMocks();
  jest.useRealTimers();
  relay.antesDeResponder = null;
  entrar(ANA);
});

describe('pedido de ingreso sin red (T-316)', () => {
  it('queda guardado y sale solo cuando vuelve la red, una sola vez', async () => {
    const inv = invitacion();
    relay.modo = 'network';
    expect(await publishClaim(inv, 'd1')).toBe(false);
    expect(await reintentarReclamos('d1')).toBe(0);
    expect(listPendingJoins()).toHaveLength(1);

    relay.modo = 'ok';
    expect(await reintentarReclamos('d1')).toBe(1);
    expect(await reintentarReclamos('d1')).toBe(0);
    expect(relay.enviados).toHaveLength(1);
  });

  it('varios toques no mandan pedidos duplicados', async () => {
    const inv = invitacion();
    const r = await Promise.all([publishClaim(inv, 'd1'), publishClaim(inv, 'd1'), reintentarReclamos('d1')]);
    expect(await publishClaim(inv, 'd1')).toBe(true);
    expect(r[0]).toBe(true);
    expect(relay.enviados).toHaveLength(1);
  });

  it('un error definitivo no se reintenta', async () => {
    relay.modo = 'too_large';
    expect(await publishClaim(invitacion(), 'd1')).toBe(false);
    expect(listPendingJoins()).toHaveLength(0);
    relay.modo = 'ok';
    expect(await reintentarReclamos('d1')).toBe(0);
    expect(relay.enviados).toHaveLength(0);
  });

  it('si vence sin haber salido, deja de reintentar y avisa una vez', async () => {
    relay.modo = 'network';
    const inv = invitacion(Date.now() - 47 * HORA);
    await publishClaim(inv, 'd1');
    jest.spyOn(Date, 'now').mockReturnValue(inv.expiresAt + 1);
    relay.modo = 'ok';
    // Guardar otra invitación no puede tragarse el aviso de la vencida.
    savePendingJoin({ ...invitacion(), groupId: 'g2' });
    await reintentarReclamos('d1');
    await reintentarReclamos('d1');
    jest.restoreAllMocks();

    const vencidos = avisos().filter(n => n.kind === 'join_claim_stalled');
    expect(vencidos).toEqual([expect.objectContaining({ sinEnviar: 'grupo', groupName: 'Viaje' })]);
    expect(relay.enviados).toHaveLength(1); // sólo el de g2
  });

  it('un pedido que sí salió vence en silencio', async () => {
    const inv = invitacion();
    await publishClaim(inv, 'd1');
    jest.spyOn(Date, 'now').mockReturnValue(inv.expiresAt + 1);
    await reintentarReclamos('d1');
    jest.restoreAllMocks();
    expect(avisos()).toEqual([]);
  });

  it('no manda el pedido de una cuenta con otra', async () => {
    relay.modo = 'network';
    await publishClaim(invitacion(), 'd1');
    relay.modo = 'ok';
    entrar(BETO);
    expect(await reintentarReclamos('d1')).toBe(0);
    entrar(null);
    expect(await reintentarReclamos('d1')).toBe(0);
    expect(relay.enviados).toHaveLength(0);
    entrar(ANA);
    expect(await reintentarReclamos('d1')).toBe(1);
  });

  it('si la cuenta cambia antes de mandar, no sale nada', async () => {
    const original = grupoLink.deriveInviteTopic;
    jest.spyOn(grupoLink, 'deriveInviteTopic').mockImplementation(t => { entrar(BETO); return original(t); });
    expect(await publishClaim(invitacion(), 'd1')).toBe(false);
    expect(relay.intentos).toBe(0);
  });

  it.each(['ok', 'too_large'])('si la cuenta cambia con el envío en vuelo (%s), no toca el pendiente de la otra', async modo => {
    const inv = invitacion();
    entrar(BETO);
    relay.modo = 'network';
    await publishClaim(inv, 'd1');
    entrar(ANA);
    relay.modo = modo;
    relay.antesDeResponder = () => entrar(BETO);
    await publishClaim(inv, 'd1');
    expect(listPendingJoins()).toEqual([expect.objectContaining({ token: inv.token, claimUnsent: true })]);
    expect(listPendingJoins()[0]!.claimSentBy).toBeUndefined();
  });

  it('si la cuenta cambia en medio del reintento, no sigue con los pedidos de la anterior', async () => {
    relay.modo = 'network';
    await publishClaim(invitacion(), 'd1');
    await publishClaim({ ...invitacion(), groupId: 'g2' }, 'd1');
    relay.modo = 'ok';
    relay.antesDeResponder = () => entrar(BETO);
    await reintentarReclamos('d1');
    expect(relay.enviados).toHaveLength(1);
  });

  it('si ya tengo la clave del grupo no reintenta ni avisa', async () => {
    relay.modo = 'network';
    const inv = invitacion();
    await publishClaim(inv, 'd1');
    useGroupKeyStore.setState({ keys: [{ groupId: 'g1', key: 'ab'.repeat(32), epoch: 1 }] });
    relay.modo = 'ok';
    expect(await reintentarReclamos('d1')).toBe(0);
    jest.spyOn(Date, 'now').mockReturnValue(inv.expiresAt + 1);
    await reintentarReclamos('d1');
    expect(avisos()).toEqual([]);
  });

  it('guardar de nuevo un pedido ya enviado no lo hace salir otra vez', async () => {
    const inv = invitacion();
    await publishClaim(inv, 'd1');
    savePendingJoin(inv);
    expect(await reintentarReclamos('d1')).toBe(0);
    expect(relay.intentos).toBe(1);
  });

  it('un envío colgado se da por no salido a los 8 s', async () => {
    jest.useFakeTimers();
    relay.modo = 'colgado';
    const p = publishClaim(invitacion(), 'd1');
    await jest.advanceTimersByTimeAsync(8_000);
    expect(await p).toBe(false);
  });

  it('un pendiente de una versión anterior que vuelve a fallar avisa al vencer', async () => {
    const inv = invitacion();
    createSecureStorage('groupkeys').set(`pending_joins_v1::u:${ANA.id}`, JSON.stringify([inv]));
    relay.modo = 'network';
    await reintentarReclamos('d1');
    jest.spyOn(Date, 'now').mockReturnValue(inv.expiresAt + 1);
    await reintentarReclamos('d1');
    expect(avisos()).toEqual([expect.objectContaining({ sinEnviar: 'grupo' })]);
  });

  it('tras el freno por ritmo el reintento saltea vueltas, y vuelve después', async () => {
    relay.modo = 'rate_limited';
    await publishClaim(invitacion(), 'd1');
    relay.modo = 'ok';
    expect(await reintentarReclamos('d1')).toBe(0);
    expect(relay.intentos).toBe(1);
    const luego = Date.now() + 3 * 60_000;
    jest.spyOn(Date, 'now').mockReturnValue(luego);
    expect(await reintentarReclamos('d1')).toBe(1);
  });
});

describe('reclamo de contacto sin red (T-316)', () => {
  it('sale al volver la red, una sola vez', async () => {
    relay.modo = 'network';
    expect(await publishContactClaim(contacto(), 'd1')).toBe(false);
    relay.modo = 'ok';
    expect(await reintentarReclamos('d1')).toBe(1);
    expect(await reintentarReclamos('d1')).toBe(0);
    expect(relay.enviados).toHaveLength(1);
  });

  it('si vence sin salir avisa con el nombre de la persona', async () => {
    relay.modo = 'network';
    const inv = contacto();
    await publishContactClaim(inv, 'd1');
    jest.spyOn(Date, 'now').mockReturnValue(inv.expiresAt + 1);
    await reintentarReclamos('d1');
    jest.restoreAllMocks();
    expect(avisos()).toEqual([expect.objectContaining({ sinEnviar: 'contacto', groupName: 'Caro' })]);
    expect(textFor(avisos()[0]!)).toEqual({
      title: i18n.t('notifications.claim_unsent_title'),
      body: i18n.t('notifications.claim_unsent_contact_body', { name: 'Caro' }),
    });
    expect(listPendingContactClaims()).toHaveLength(0);
  });

  it('si la cuenta cambia antes de mandar, no sale nada', async () => {
    const original = contactoLink.deriveContactInviteTopic;
    jest.spyOn(contactoLink, 'deriveContactInviteTopic').mockImplementation(t => { entrar(BETO); return original(t); });
    expect(await publishContactClaim(contacto(), 'd1')).toBe(false);
    expect(relay.intentos).toBe(0);
  });

  it.each(['wrapPublicKey', 'identityPublicKey'])('si ya es mi contacto (%s) no reintenta ni avisa', async campo => {
    const identidad = generateIdentity().publicKey;
    const wrap = generateWrapKeypair().publicKey;
    const inv = createContactInvite('Caro', identidad, wrap);
    relay.modo = 'network';
    await publishContactClaim(inv, 'd1');
    savePeer('u-caro', { secret: 'ab'.repeat(32), [campo]: campo === 'wrapPublicKey' ? wrap : identidad });
    relay.modo = 'ok';
    expect(await reintentarReclamos('d1')).toBe(0);
    jest.spyOn(Date, 'now').mockReturnValue(inv.expiresAt + 1);
    await reintentarReclamos('d1');
    expect(avisos()).toEqual([]);
  });
});
