/**
 * T-360: una clave que llega y cuya primera bajada no trae el grupo no se queda
 * trabada: se reintenta, se espacia y avisa cuando por fin llega.
 */
import { useGroupStore } from '@/src/store/groupStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { publishToGroup } from '@/src/sync/motor/relaySync';
import { drainNow } from '@/src/sync/motor/agendaDeDrenaje';
import { drainContactsNow } from '@/src/sync/contactos/motorDeContactos';
import { sendGroupKey } from '@/src/sync/contactos/contactChannel';
import { olvidarOfertas } from '@/src/sync/invitaciones/groupKeyOffers';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { conBaja } from '@/src/algorithms/roster';
import { syncedNow } from '@/src/utils/syncedClock';
import { applyBackup, buildBackup } from '@/src/services/backup';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { announce } from '@/src/services/notifications';
import {
  ANA, INVITADO, GOOGLE, CLAVE, buzon, reiniciarTelefonos, tomar, enlazar, quedanDeContactos,
  anaLoSumaAUnGrupo, betoAbreLaApp, losDosAdentro, anaReenvia, betoSale, anaLoVuelveASumar,
  asentarMarcas, tieneElGrupo, grupo, teSumaron,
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
  anunciarMiTarjeta: async () => {},
  publishNow: (id: string) => jest.requireActual<typeof import('@/src/sync/motor/agendaDePublicacion')>('@/src/sync/motor/agendaDePublicacion').publishNow(id),
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzon = {
    red: true, sobres: new Map<string, { seq: number; payload: string }[]>(), seq: 0,
    caidos: new Set<string>(), pedidos: [] as string[],
    enVuelo: undefined as { topic: string; hacer: () => void } | undefined,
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
      if (buzon.enVuelo?.topic === topic) {
        const { hacer } = buzon.enVuelo;
        buzon.enVuelo = undefined;
        hacer();
      }
      if (buzon.caidos.has(topic)) return { ok: false, reason: 'network' };
      const envelopes = (buzon.sobres.get(topic) ?? []).filter(s => s.seq > desde);
      return { ok: true, envelopes, cursor: envelopes.at(-1)?.seq ?? desde };
    },
  };
});

const DIA = 24 * 60 * 60 * 1000;
let salto = 0;
const ahoraReal = Date.now.bind(Date);
let topic = '';

beforeEach(async () => {
  salto = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + salto);
  topic = await deriveTopic(fromHex(CLAVE), 1);
  reiniciarTelefonos();
});

async function abreCadaSemana(semanas: number): Promise<void> {
  for (let i = 0; i <= semanas; i++) {
    salto = i * 7 * DIA;
    await betoAbreLaApp();
  }
}

const gastoMio = () => ({
  id: 'mio', groupId: 'grupo-2', description: 'Pan', amount: 100, currency: 'ARS',
  paidById: INVITADO.id, splits: [{ userId: INVITADO.id, amount: 100 }],
  splitMode: 'equal', category: 'food', date: 1, createdAt: 1, createdById: INVITADO.id,
  updatedAt: 1, isDeleted: false,
}) as never;

const pedidosDelGrupo = () => buzon.pedidos.filter(t => t === topic).length;

async function sinBajada(): Promise<void> {
  buzon.caidos.add(topic);
  await betoAbreLaApp();
  buzon.caidos.clear();
}

/** Ana crea el grupo y manda la clave, pero el estado todavía no salió. */
async function anaMandaSinPublicar(): Promise<void> {
  await quedanDeContactos();
  tomar('ana');
  useGroupStore.getState().addGroup({
    id: 'grupo-2', name: 'Asado', memberIds: [ANA.id, INVITADO.id],
    miembros: { [ANA.id]: { estado: 'in', at: 1 }, [INVITADO.id]: { estado: 'in', at: 1 } },
    currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
  await asentarMarcas();
  await anaReenvia();
}

async function anaPublica(): Promise<void> {
  tomar('ana');
  await drainNow('grupo-2');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
}

function llego(avisos = 1): void {
  expect(tieneElGrupo()).toBe(true);
  expect(grupo().memberIds).toContain(INVITADO.id);
  expect(teSumaron()).toBe(avisos);
}

describe('la primera bajada falla', () => {
  it('el grupo llega en la lectura siguiente y avisa una sola vez', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    await sinBajada();
    expect(grupo()).toBeUndefined();
    expect(teSumaron()).toBe(0);
    await betoAbreLaApp();
    llego();
    await betoAbreLaApp();
    llego();
  });

  it('salió, una clave vieja llega sin red y después lo suman de verdad', async () => {
    await losDosAdentro();
    await betoSale();
    await anaReenvia();
    await sinBajada();
    await anaLoVuelveASumar();
    await betoAbreLaApp();
    expect(grupo().memberIds).toContain(INVITADO.id);
    expect(tieneElGrupo()).toBe(true);
  });

  it('quien ya estaba trabado al actualizar se recupera solo', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    await sinBajada();
    // Lo que dejaba la versión anterior: la clave y su oferta, sin anotación.
    createSecureStorage('groupkeys').getAllKeys()
      .filter(k => k.startsWith('group_arrivals_v1'))
      .forEach(k => createSecureStorage('groupkeys').delete(k));
    await betoAbreLaApp();
    llego();
  });

  it('sin red no se espacia ni corre el plazo', async () => {
    await quedanDeContactos();
    await anaLoSumaAUnGrupo();
    await sinBajada();
    salto = 40 * DIA;
    await sinBajada();
    expect(tieneElGrupo()).toBe(true);
    await betoAbreLaApp();
    llego();
  });
});

it('tres lecturas de contactos a la vez avisan una sola vez', async () => {
  await quedanDeContactos();
  await anaLoSumaAUnGrupo();
  tomar('inv');
  await Promise.all([1, 2, 3].map(() => drainContactsNow(async () => {})));
  expect(teSumaron()).toBe(1);
});

describe('el buzón del grupo está vacío', () => {
  it('espacia los reintentos', async () => {
    await anaMandaSinPublicar();
    await betoAbreLaApp();
    await betoAbreLaApp();
    await betoAbreLaApp();
    expect(pedidosDelGrupo()).toBe(1);
    salto = 2 * 60_000;
    await betoAbreLaApp();
    expect(pedidosDelGrupo()).toBe(2);
  });

  it('un alta que tarda días en publicarse llega igual', async () => {
    await anaMandaSinPublicar();
    for (const dia of [0, 1, 3, 5]) {
      salto = dia * DIA;
      await betoAbreLaApp();
    }
    await anaPublica();
    salto = 6 * DIA;
    await betoAbreLaApp();
    llego();
  });

  it('pasado el plazo suelta la clave, y un reenvío posterior la trae', async () => {
    await anaMandaSinPublicar();
    await abreCadaSemana(4);
    expect(useGroupKeyStore.getState().getKey('grupo-2')).toBeDefined();
    await abreCadaSemana(5);
    expect(useGroupKeyStore.getState().getKey('grupo-2')).toBeUndefined();
    await betoAbreLaApp();
    await anaPublica();
    await anaReenvia();
    await betoAbreLaApp();
    llego();
  });
});

it('a una copia que ya estaba no la borra aunque el buzón lo dé por afuera', async () => {
  await losDosAdentro();
  useExpenseStore.getState().addExpense({
    id: 'mio', groupId: 'grupo-2', description: 'Pan', amount: 100, currency: 'ARS',
    paidById: INVITADO.id, splits: [{ userId: INVITADO.id, amount: 100 }],
    splitMode: 'equal', category: 'food', date: 1, createdAt: 1, createdById: INVITADO.id,
    updatedAt: 1, isDeleted: false,
  } as never);
  useGroupStore.getState().updateGroup('grupo-2', { miembros: conBaja(grupo(), INVITADO.id, syncedNow() + 1).miembros });
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  await anaReenvia();
  // Copia sin clave: un respaldo sin claves o un blob de claves roto.
  tomar('inv');
  useGroupKeyStore.getState().forgetKey('grupo-2');
  olvidarOfertas('grupo-2');
  await betoAbreLaApp();
  expect(grupo()).toBeDefined();
  expect(useExpenseStore.getState().expenses.map(e => e.id)).toContain('mio');
});

it('afuera como invitado pero adentro con la cuenta, el grupo se queda', async () => {
  await quedanDeContactos();
  enlazar(GOOGLE);
  tomar('ana');
  useGroupStore.getState().addGroup({
    id: 'grupo-2', name: 'Asado', memberIds: [ANA.id, GOOGLE.id],
    miembros: {
      [ANA.id]: { estado: 'in', at: 1 }, [INVITADO.id]: { estado: 'out', at: 2 },
      [GOOGLE.id]: { estado: 'in', at: 2 },
    },
    currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
  } as never);
  useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
  await asentarMarcas();
  await drainNow('grupo-2');
  await publishToGroup('grupo-2', ANA.id, 'd-ana');
  expect(await sendGroupKey(INVITADO.id, grupo(), 'd-ana')).toBe(true);
  jest.mocked(announce).mockClear();
  await betoAbreLaApp();
  expect(grupo().memberIds).toContain(GOOGLE.id);
  expect(teSumaron()).toBe(1);
});

describe('el reloj adelantado y después corregido', () => {
  it('no deja el reintento para dentro de un año', async () => {
    await anaMandaSinPublicar();
    salto = 365 * DIA;
    await betoAbreLaApp();
    await anaPublica();
    salto = 0;
    await betoAbreLaApp();
    llego();
  });

  it('un salto del reloj no suelta la clave antes de tiempo', async () => {
    await anaMandaSinPublicar();
    await betoAbreLaApp();
    salto = 365 * DIA;
    await betoAbreLaApp();
    expect(tieneElGrupo()).toBe(true);
  });
});

describe('restaurar un respaldo con una llegada pendiente', () => {
  it('no borra el grupo restaurado ni sus gastos', async () => {
    await losDosAdentro();
    tomar('inv');
    useExpenseStore.getState().addExpense(gastoMio());
    const respaldo = buildBackup();
    await betoSale();
    await anaReenvia();
    await sinBajada();
    applyBackup(respaldo);
    await asentarMarcas();
    await betoAbreLaApp();
    expect(grupo()).toBeDefined();
    expect(useExpenseStore.getState().expenses.map(e => e.id)).toContain('mio');
  });

  it('tampoco si se restaura mientras la bajada está en vuelo', async () => {
    await losDosAdentro();
    tomar('inv');
    useExpenseStore.getState().addExpense(gastoMio());
    const respaldo = buildBackup();
    await betoSale();
    await anaReenvia();
    await sinBajada();
    buzon.enVuelo = { topic, hacer: () => { applyBackup(respaldo); } };
    salto = DIA;
    await betoAbreLaApp();
    expect(buzon.enVuelo).toBeUndefined();
    expect(grupo()).toBeDefined();
    expect(useExpenseStore.getState().expenses.map(e => e.id)).toContain('mio');
  });

  it('el que estaba por llegar y no viene en el respaldo llega igual', async () => {
    await quedanDeContactos();
    tomar('inv');
    const respaldo = buildBackup();
    await anaLoSumaAUnGrupo();
    await sinBajada();
    applyBackup(respaldo);
    await asentarMarcas();
    await betoAbreLaApp();
    llego();
  });
});

describe('una clave que llegó por link', () => {
  /** La clave está en el teléfono sin ninguna entrega de contacto detrás. */
  async function claveDeLink(): Promise<void> {
    tomar('inv');
    useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
    await asentarMarcas();
  }

  it('no se suelta aunque el buzón siga vacío pasado el plazo, y se deja de pedir', async () => {
    await quedanDeContactos();
    await claveDeLink();
    await abreCadaSemana(5);
    expect(tieneElGrupo()).toBe(true);
    const pedidos = pedidosDelGrupo();
    salto = 60 * DIA;
    await betoAbreLaApp();
    expect(pedidosDelGrupo()).toBe(pedidos);
  });

  it('no se borra la copia aunque el grupo lo dé por afuera', async () => {
    await quedanDeContactos();
    tomar('ana');
    useGroupStore.getState().addGroup({
      id: 'grupo-2', name: 'Asado', memberIds: [ANA.id],
      miembros: { [ANA.id]: { estado: 'in', at: 1 }, [INVITADO.id]: { estado: 'out', at: 2 } },
      currency: 'ARS', createdById: ANA.id, createdAt: 1, updatedAt: 1, isDeleted: false,
    } as never);
    useGroupKeyStore.getState().adoptKeys([{ groupId: 'grupo-2', key: CLAVE, epoch: 1 }]);
    await asentarMarcas();
    await anaPublica();
    await claveDeLink();
    await betoAbreLaApp();
    expect(grupo()).toBeDefined();
    expect(tieneElGrupo()).toBe(true);
  });
});
