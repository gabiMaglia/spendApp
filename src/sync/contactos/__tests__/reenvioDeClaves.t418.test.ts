/**
 * T-418: la clave de cada grupo se reenvía a los contactos en cada arranque. El
 * reenvío nuevo tiene que reemplazar al anterior en el buzón, sin llevarse nada
 * que el otro todavía no leyó.
 */
import { sendGroupKey, announceContact, deriveContactTopic, savePeer, getPeer } from '@/src/sync/contactos/contactChannel';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useGroupStore } from '@/src/store/groupStore';
import {
  ANA, CLAVE, GOOGLE, INVITADO, anaReenvia, asentarMarcas, betoAbreLaApp, entrar, losDosAdentro, quedanDeContactos,
  anaLoSumaAUnGrupo, reiniciarTelefonos, tieneElGrupo, tomar,
} from '@/src/test-utils/dosTelefonosDeContacto';

/** Compacta como `compact_envelopes` (010): mismo buzón, mismo teléfono, misma ckey. */
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzon = {
    red: true, seq: 0, caidos: new Set<string>(), pedidos: [] as string[],
    sobres: new Map<string, {
      seq: number; payload: string; sender: string; compactable: boolean; ckey: string | null;
    }[]>(),
  };
  return {
    __buzon: buzon,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    getRelayClient: () => null,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string, sender: string, compactable = false, ckey?: string) => {
      if (!buzon.red) return { ok: false, reason: 'network' };
      const seq = ++buzon.seq;
      const quedan = (buzon.sobres.get(topic) ?? []).filter(f =>
        !(compactable && f.compactable && f.sender === sender && f.ckey === (ckey ?? null)));
      buzon.sobres.set(topic, [...quedan, { seq, payload, sender, compactable, ckey: ckey ?? null }]);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number, excluir?: string) => {
      buzon.pedidos.push(topic);
      const envelopes = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde && s.sender !== excluir);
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
  publishNow: (id: string) => jest.requireActual<typeof import('@/src/sync/motor/agendaDePublicacion')>('@/src/sync/motor/agendaDePublicacion').publishNow(id),
}));

type Fila = { payload: string; sender: string; ckey: string | null };
const { sobres } = (jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __buzon: { sobres: Map<string, Fila[]> };
}).__buzon;

beforeEach(reiniciarTelefonos);

/** Lo que Ana dejó en el buzón de contacto de Beto. */
async function deAna(): Promise<Fila[]> {
  tomar('ana');
  return (sobres.get(await deriveContactTopic(getPeer(INVITADO.id)!.secret)) ?? []).filter(s => s.sender === 'd-ana');
}

const otroGrupo = { id: 'grupo-3', name: 'Viaje' };
async function anaTieneOtroGrupo(): Promise<void> {
  tomar('ana');
  useGroupKeyStore.getState().adoptKeys([{ groupId: otroGrupo.id, key: 'cd'.repeat(32), epoch: 1 }]);
  await asentarMarcas();
}

describe('T-418 · reenviar la clave de un grupo no acumula copias', () => {
  it('diez reenvíos dejan un solo sobre, y Beto entra igual', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    for (let i = 0; i < 10; i++) await anaReenvia();

    expect(await deAna()).toHaveLength(1);
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
  });

  it('la clave de un grupo no se lleva la de otro', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    await anaTieneOtroGrupo();
    expect(await sendGroupKey(INVITADO.id, otroGrupo, 'd-ana')).toBe(true);
    await anaReenvia();

    expect(await deAna()).toHaveLength(2);
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
    expect(useGroupKeyStore.getState().getKey(otroGrupo.id)?.key).toBe('cd'.repeat(32));
  });

  it('no se lleva la tarjeta que Beto todavía no leyó', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    expect(await announceContact(getPeer(INVITADO.id)!.secret, 'd-ana')).toBe(true);
    await anaReenvia();
    await anaReenvia();

    expect(await deAna()).toHaveLength(2);
  });

  it('dos cuentas en el mismo teléfono no se pisan', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    const beto = getPeer(INVITADO.id)!;
    entrar({ ...GOOGLE, id: '100000000000000000008', name: 'Otra cuenta' });
    savePeer(INVITADO.id, beto);
    useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
    expect(await sendGroupKey(INVITADO.id, { id: 'grupo-2', name: 'Asado' }, 'd-ana')).toBe(true);
    entrar(ANA);

    expect(await deAna()).toHaveLength(2);
  });

  it('dos identidades de Beto en el mismo buzón: una entrega para cada una', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    savePeer(GOOGLE.id, getPeer(INVITADO.id)!);
    expect(await sendGroupKey(GOOGLE.id, { id: 'grupo-2', name: 'Asado' }, 'd-ana')).toBe(true);

    expect(await deAna()).toHaveLength(2);
  });

  it('el que ya lo tenía lee el reenvío y no cambia nada', async () => {
    await losDosAdentro();
    await anaReenvia();
    await betoAbreLaApp();
    const antes = useGroupStore.getState().getById('grupo-2');
    tomar('ana');
    await anaReenvia();
    await betoAbreLaApp();

    expect(tieneElGrupo()).toBe(true);
    expect(useGroupStore.getState().getById('grupo-2')).toEqual(antes);
  });

  it('T-419: si cambia el teléfono guardado de Beto, la entrega al anterior sigue en el buzón', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    tomar('ana');
    savePeer(INVITADO.id, { ...getPeer(INVITADO.id)!, wrapPublicKey: 'cd'.repeat(32) });
    await anaReenvia();

    expect(await deAna()).toHaveLength(2);
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
  });

  it('la marca no le dice al servidor de qué grupo ni de quién es', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    const [sobre] = await deAna();
    savePeer(INVITADO.id, { ...getPeer(INVITADO.id)!, secret: 'ab'.repeat(32) });
    expect(await sendGroupKey(INVITADO.id, { id: 'grupo-2', name: 'Asado' }, 'd-ana')).toBe(true);
    const [conOtroSecreto] = await deAna();

    expect(sobre!.ckey).toMatch(/^[0-9a-f]{64}$/);
    // Mismo grupo y mismas personas: sólo cambió el secreto que comparten.
    expect(conOtroSecreto!.ckey).not.toBe(sobre!.ckey);
  });
});
