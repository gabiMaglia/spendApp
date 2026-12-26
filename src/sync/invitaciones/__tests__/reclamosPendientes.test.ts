import { publishClaim } from '../inviteEngine';
import { publishContactClaim } from '@/src/sync/contactos/contactInviteEngine';
import { reintentarReclamos } from '../reclamosPendientes';
import { createInvite, generateIdentity, generateWrapKeypair } from '../groupInvite';
import { createContactInvite } from '@/src/sync/contactos/contactInvite';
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
    modo: 'ok' as 'ok' | 'network' | 'too_large',
    enviados: [] as string[],
    antesDeResponder: null as null | (() => void),
  };
  return {
    __estado: estado,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string) => {
      estado.antesDeResponder?.();
      if (estado.modo !== 'ok') return { ok: false, reason: estado.modo };
      estado.enviados.push(topic);
      return { ok: true, seq: estado.enviados.length };
    },
    fetchSince: async () => ({ ok: true, envelopes: [], cursor: 0 }),
  };
});

const relay = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __estado: { modo: string; enviados: string[]; antesDeResponder: null | (() => void) };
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

  it('si la cuenta cambia con el envío en vuelo, no anota nada en la nueva', async () => {
    relay.antesDeResponder = () => entrar(BETO);
    await publishClaim(invitacion(), 'd1');
    expect(listPendingJoins()).toHaveLength(0);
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
});
