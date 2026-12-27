/**
 * T-382, segunda vuelta: un test por fila de `engram/qa/T-382-versiones.md`, más
 * los casos que QA devolvió. «A vieja» es quien invita sin dar de alta ni mandar
 * nada: es lo que se ve cuando su versión no responde.
 */
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { marcarConTopic, estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import * as compuerta from '@/src/sync/motor/pendingDrain';
import { salidasPendientes } from '@/src/sync/motor/publicacionPendiente';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import { publishClaim, processInvite, reintentarEntregas } from '@/src/sync/invitaciones/inviteEngine';
import { salirDelGrupo } from '@/src/services/salirDelGrupo';
import { listPendingJoins, joinYaUsado } from '@/src/store/identityStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { ANA, INVITADO, buzon, tomar, entrar, grupo } from '@/src/test-utils/dosTelefonosDeContacto';
import {
  correrReloj,
  G, HORA, reloj, cortes, empezarReingreso, topicDelGrupo, tiene, abrirApp, anaCreaLink, pideYLoAdmiten, canjea,
  entraPorPrimeraVez, anaLoSacaYCarga, veElGrupoCompleto, lecturasDelGrupo, sigueAfuera,
} from '@/src/test-utils/reingreso';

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
jest.mock('@/src/sync/adaptadores/supabase/relay', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('@/src/test-utils/buzonDeContacto').buzonDeContacto());

beforeEach(empezarReingreso);
afterEach(() => jest.restoreAllMocks());

const olvidarPendientes = () => {
  const s = createSecureStorage('groupkeys');
  s.getAllKeys().filter(k => k.startsWith('pending_joins')).forEach(k => s.set(k, '[]'));
};

/** A da de alta a B y B no lo lee nunca: así quedó quien se trabó con la 1.0.9. */
async function trabado() {
  await entraPorPrimeraVez();
  await anaLoSacaYCarga();
  await abrirApp('inv');
  reloj.salto += 1000;
  const reingreso = anaCreaLink();
  await pideYLoAdmiten(reingreso);
  // La 1.0.9 canjeaba sin releer: el pendiente se va y la copia sigue igual.
  olvidarPendientes();
  reloj.salto += 1000;
  return reingreso;
}

describe('link posterior a la baja', () => {
  it('fila 2 · con clave, sin usar, A no manda nada: B relee y entra', async () => {
    await trabado();
    const otro = anaCreaLink();
    tomar('inv');
    expect(await publishClaim(otro, 'd-inv')).toBe(true);
    veElGrupoCompleto();
    expect(listPendingJoins()).toHaveLength(0);
    expect(joinYaUsado(otro.token)).toBe(true);
  });

  it('fila 2 · A nueva lo rechaza por miembro sin prueba, B igual entra', async () => {
    await trabado();
    const otro = anaCreaLink();
    tomar('inv');
    await publishClaim(otro, 'd-inv');
    tomar('ana');
    await processInvite(otro, 'd-ana');
    tomar('inv');
    veElGrupoCompleto();
  });

  it('fila 2 · sin red al tocar: entra al volver la red y el pedido no queda colgado', async () => {
    await trabado();
    const otro = anaCreaLink();
    tomar('inv');
    buzon.red = false;
    await publishClaim(otro, 'd-inv');
    buzon.red = true;
    reloj.salto += 7 * HORA;
    await abrirApp('inv');
    await abrirApp('inv');
    veElGrupoCompleto();
    expect(listPendingJoins()).toHaveLength(0);
  });

  it.each([['se cuelga sólo la lectura', false, true], ['se cuelgan lectura y envío', true, false]])(
    'fila 2 · más de 8 s: %s, el pedido queda guardado', async (_caso, sinEnvio, sale) => {
      await trabado();
      const otro = anaCreaLink();
      tomar('inv');
      const topic = await topicDelGrupo();
      const relay = jest.requireMock('@/src/sync/adaptadores/supabase/relay') as Record<
        'fetchSince' | 'sendEnvelope', (...a: unknown[]) => Promise<unknown>>;
      const nunca = () => new Promise<never>(() => {});
      const leer = relay.fetchSince;
      jest.spyOn(relay, 'fetchSince').mockImplementation((...a) => (a[0] === topic ? nunca() : leer(...a)));
      if (sinEnvio) jest.spyOn(relay, 'sendEnvelope').mockImplementation(nunca);
      // Relojes falsos para los plazos; la hora sigue siendo la del test.
      jest.useFakeTimers({ doNotFake: ['Date'] });
      try {
        let salio: boolean | undefined;
        void publishClaim(otro, 'd-inv').then(r => { salio = r; });
        await jest.advanceTimersByTimeAsync(20_000);
        expect(salio).toBe(sale);
        // Con el pendiente guardado la pantalla nunca dice «link inválido».
        expect(listPendingJoins().map(i => i.token)).toContain(otro.token);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('fila 3 · con clave, ya usado y sin verse todavía: tocarlo de nuevo relee', async () => {
    await entraPorPrimeraVez();
    await anaLoSacaYCarga();
    await abrirApp('inv');
    reloj.salto += 1000;
    const nuevo = anaCreaLink();
    await pideYLoAdmiten(nuevo);
    buzon.caidos.add(await topicDelGrupo());
    await canjea(nuevo);
    expect(joinYaUsado(nuevo.token)).toBe(true);
    buzon.caidos.clear();
    await publishClaim(nuevo, 'd-inv');
    veElGrupoCompleto();
  });

  it('fila 2 · el desfase del reloj de B no cambia qué link es posterior', async () => {
    await trabado();
    const otro = anaCreaLink();
    correrReloj('inv', -48 * HORA);
    await publishClaim(otro, 'd-inv');
    veElGrupoCompleto();
  });

  it('fila 6 · sin clave (salió), sin usar: entra por la entrega, como un alta nueva', async () => {
    await entraPorPrimeraVez();
    tomar('inv');
    reloj.salto += 1000;
    await salirDelGrupo(G, INVITADO.id);
    expect(useGroupKeyStore.getState().getKey(G)).toBeUndefined();
    reloj.salto += 1000;
    tomar('ana');
    await drainNow(G);
    const nuevo = anaCreaLink();
    await pideYLoAdmiten(nuevo);
    await canjea(nuevo);
    expect(grupo().memberIds).toContain(INVITADO.id);
  });
});

const MINUTO = 60_000;

describe('link anterior a la baja', () => {
  it('fila 5 · usado y creado dentro del margen de 5 min: tampoco relee', async () => {
    // La fecha no lo descarta: sólo que B ya entró con él.
    const usado = await entraPorPrimeraVez();
    reloj.salto += 1000;
    await anaLoSacaYCarga();
    await abrirApp('inv');
    const antes = await lecturasDelGrupo();
    await publishClaim(usado, 'd-inv');
    expect(await lecturasDelGrupo()).toBe(antes);
    sigueAfuera();
  });

  it.each([0, -48 * HORA, 48 * HORA])(
    'fila 4 · con clave, sin usar (desfase de B %i): no lee ni recibe', async desfase => {
      await entraPorPrimeraVez();
      await anaLoSacaYCarga();
      await abrirApp('inv');
      reloj.salto += 1000;
      // Dos links pedidos y admitidos antes de la segunda baja; se canjea uno.
      const uno = anaCreaLink();
      const otro = anaCreaLink();
      // Los dos pedidos antes de las altas: el segundo link queda sin canjear.
      tomar('inv');
      entrar(INVITADO);
      await publishClaim(uno, 'd-inv');
      await publishClaim(otro, 'd-inv');
      tomar('ana');
      await processInvite(uno, 'd-ana');
      await processInvite(otro, 'd-ana');
      tomar('inv');
      await canjea(uno);
      olvidarPendientes(); // el otro link no se vuelve a mirar: queda sin usar
      await abrirApp('inv');
      reloj.salto += 10 * MINUTO;
      await anaLoSacaYCarga();
      await abrirApp('inv');
      sigueAfuera();
      correrReloj('inv', -desfase);
      expect(joinYaUsado(otro.token)).toBe(false);
      const antes = await lecturasDelGrupo();
      await publishClaim(otro, 'd-inv');
      expect(await processInvite(otro, 'd-inv')).toEqual([]);
      expect(await lecturasDelGrupo()).toBe(antes);
      sigueAfuera();
    },
  );

  it('fila 5 · con clave, ya usado: nada', async () => {
    await entraPorPrimeraVez();
    const usado = anaCreaLink();
    await pideYLoAdmiten(usado);
    await canjea(usado);
    reloj.salto += 10 * MINUTO;
    await anaLoSacaYCarga();
    await abrirApp('inv');
    const antes = await lecturasDelGrupo();
    await publishClaim(usado, 'd-inv');
    expect(await processInvite(usado, 'd-inv')).toEqual([]);
    expect(await lecturasDelGrupo()).toBe(antes);
    sigueAfuera();
  });

  it('fila 7 · sin clave (salió), sin usar: A no lo readmite', async () => {
    await entraPorPrimeraVez();
    const viejo = anaCreaLink();
    tomar('inv');
    reloj.salto += 10 * MINUTO;
    await salirDelGrupo(G, INVITADO.id);
    reloj.salto += 1000;
    entrar(INVITADO);
    await publishClaim(viejo, 'd-inv');
    tomar('ana');
    await processInvite(viejo, 'd-ana');
    expect(grupo().memberIds).not.toContain(INVITADO.id);
    tomar('inv');
    expect(await processInvite(viejo, 'd-inv')).toEqual([]);
    expect(useGroupKeyStore.getState().getKey(G)).toBeUndefined();
  });
});

describe('B3 · salida sin publicar', () => {
  /** El motor lo reintenta en cada vuelta; unas pocas alcanzan. */
  async function pideHastaQueSale(invite: Parameters<typeof publishClaim>[0]): Promise<boolean> {
    for (let i = 0; i < 6; i++) {
      reloj.salto += 1000;
      if (await publishClaim(invite, 'd-inv')) return true;
    }
    return false;
  }

  async function salioSinRedYTrabado() {
    await entraPorPrimeraVez();
    tomar('inv');
    reloj.salto += 1000;
    buzon.red = false;
    await marcarConTopic([G]);
    await salirDelGrupo(G, INVITADO.id);
    buzon.red = true;
    reloj.salto += 1000;
    return anaCreaLink();
  }

  it('pendiente de leer: lee, publica la salida y después pide', async () => {
    const nuevo = await salioSinRedYTrabado();
    tomar('inv');
    expect(await pideHastaQueSale(nuevo)).toBe(true);
    expect(salidasPendientes()).toEqual([]);
    tomar('ana');
    await processInvite(nuevo, 'd-ana');
    tomar('inv');
    await canjea(nuevo);
    expect(grupo().memberIds).toContain(INVITADO.id);
  });

  it('la salida no entra en un sobre: se deshace y B vuelve a ver el grupo', async () => {
    const nuevo = await salioSinRedYTrabado();
    tomar('inv');
    (buzon as typeof buzon & { grandes: Set<string> }).grandes.add(await topicDelGrupo());
    expect(await pideHastaQueSale(nuevo)).toBe(true);
    expect(salidasPendientes()).toEqual([]);
    expect(grupo().memberIds).toContain(INVITADO.id);
    expect(listPendingJoins()).toHaveLength(0);
  });
});

describe('O-1 · A no pudo leer hasta el final al admitir', () => {
  it.each(['caída', 'a medias'])('lectura %s: no gasta el link y admite después', async caso => {
    await entraPorPrimeraVez();
    tomar('inv');
    reloj.salto += 1000;
    await salirDelGrupo(G, INVITADO.id);
    reloj.salto += 1000;
    const nuevo = anaCreaLink();
    tomar('inv');
    entrar(INVITADO);
    await publishClaim(nuevo, 'd-inv');
    tomar('ana');
    await publishToGroup(G, ANA.id, 'd-ana');
    const topic = await topicDelGrupo();
    if (caso === 'caída') buzon.caidos.add(topic);
    else cortes.corte = { topic, seq: 0 };
    await processInvite(nuevo, 'd-ana');
    buzon.caidos.clear();
    cortes.corte = undefined;
    reloj.salto += 1000;
    await reintentarEntregas('d-ana');
    expect(grupo().memberIds).toContain(INVITADO.id);
    tomar('inv');
    await canjea(nuevo);
    expect(grupo().memberIds).toContain(INVITADO.id);
  });
});

describe('O-3 · el reingreso se relee desde cero', () => {
  async function expulsadoAdmitido() {
    await entraPorPrimeraVez();
    await anaLoSacaYCarga();
    await abrirApp('inv');
    reloj.salto += 1000;
    const nuevo = anaCreaLink();
    tomar('inv');
    entrar(INVITADO);
    return nuevo;
  }

  it('queda pendiente de leer apenas canjea, antes de cualquier reintento', async () => {
    const nuevo = await expulsadoAdmitido();
    // El pedido todavía no relee: se prueba el canje solo.
    jest.spyOn(compuerta, 'marcarConTopic').mockResolvedValueOnce(undefined);
    await pideYLoAdmiten(nuevo);
    await processInvite(nuevo, 'd-inv');
    expect(estaPendienteDeDrenaje(G)).toBe(true);
  });

  it('la app muere antes de marcar: el reintento igual relee desde cero', async () => {
    const nuevo = await expulsadoAdmitido();
    const marcar = jest.spyOn(compuerta, 'marcarConTopic').mockResolvedValue(undefined);
    await pideYLoAdmiten(nuevo);
    await processInvite(nuevo, 'd-inv');
    marcar.mockRestore();
    buzon.caidos.add(await topicDelGrupo());
    await drainContactsNow(async () => {});
    expect(estaPendienteDeDrenaje(G)).toBe(true);
    expect(useGroupStore.getState().getById(G)).toBeDefined();
    expect(tiene('mientras-afuera')).toBe(true);
  });
});
