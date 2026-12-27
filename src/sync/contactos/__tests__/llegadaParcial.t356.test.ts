/**
 * T-356: una lectura a medias no alcanza para descartar la copia (T-360): el
 * alta nueva puede estar en la página que no llegó.
 */
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import {
  CLAVE, INVITADO, reiniciarTelefonos, betoAbreLaApp, losDosAdentro, betoSale, anaLoVuelveASumar,
  tieneElGrupo, grupo,
} from '@/src/test-utils/dosTelefonosDeContacto';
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
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzon = {
    red: true, sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0,
    caidos: new Set<string>(), pedidos: [] as string[],
    corte: undefined as number | undefined, cortado: undefined as string | undefined,
  };
  return {
    __buzon: buzon,
    MAX_PAYLOAD_BYTES: 1_048_576,
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string) => {
      if (!buzon.red) return { ok: false, reason: 'network' };
      const seq = ++buzon.seq;
      buzon.sobres.set(topic, [...(buzon.sobres.get(topic) ?? []), { seq, payload }]);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, desde: number) => {
      buzon.pedidos.push(topic);
      if (buzon.caidos.has(topic)) return { ok: false, reason: 'network' };
      // Con `corte`, el buzón del grupo sale en dos páginas y la segunda falla.
      const corte = topic === buzon.cortado ? buzon.corte : undefined;
      if (corte !== undefined && desde >= corte) return { ok: false, reason: 'network' };
      const envelopes = (buzon.sobres.get(topic) ?? [])
        .filter(s => s.seq > desde && (corte === undefined || s.seq <= corte));
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde, more: corte !== undefined };
    },
  };
});

const corte = jest.requireMock('@/src/sync/adaptadores/supabase/relay').__buzon as {
  seq: number; corte?: number; cortado?: string;
};

beforeEach(() => {
  reiniciarTelefonos();
  corte.corte = undefined;
});

it('me volvieron a sumar y ese alta está en la página que falló: la copia no se borra', async () => {
  await losDosAdentro();
  await betoSale();
  const antesDelAlta = corte.seq;
  await anaLoVuelveASumar();
  corte.cortado = await deriveTopic(fromHex(CLAVE), 1);
  corte.corte = antesDelAlta;

  await betoAbreLaApp();

  expect(tieneElGrupo()).toBe(true);

  corte.corte = undefined;
  await betoAbreLaApp();
  expect(grupo().memberIds).toContain(INVITADO.id);
});
