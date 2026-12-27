/**
 * T-383: el traspaso se hizo en la 1.0.9, que no publicaba el grupo viejo, y el
 * respaldo se restaura en un teléfono nuevo. Motor de sync real contra un buzón
 * en memoria.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzones = new Map<string, { seq: number; payload: string; sender: string; ckey?: string }[]>();
  let seq = 0;
  return {
    __reset: () => { buzones.clear(); seq = 0; },
    isRelayConfigured: () => true,
    getRelayClient: () => null,
    subscribeTopic: () => () => {},
    sendEnvelope: async (topic: string, payload: string, sender: string, _c?: boolean, ckey?: string) => {
      const lista = buzones.get(topic) ?? [];
      lista.push({ seq: ++seq, payload, sender, ckey });
      buzones.set(topic, lista);
      return { ok: true, seq };
    },
    fetchSince: async (topic: string, since: number) => {
      const lista = (buzones.get(topic) ?? []).filter(e => e.seq > since);
      return { ok: true, envelopes: lista, cursor: lista.length ? lista[lista.length - 1].seq : since };
    },
    deleteMyEnvelopes: async () => ({ ok: true }),
  };
});
jest.mock('@/src/sync/confianza/authorHealth', () => ({
  ...jest.requireActual('@/src/sync/confianza/authorHealth'),
  observeAuthor: jest.fn(async () => 'ok'),
}));
jest.mock('@/src/sync/confianza/authorKeys', () => ({
  ...jest.requireActual('@/src/sync/confianza/authorKeys'), refreshPendingAuthors: jest.fn(async () => {}),
}));
// Sin arrancar el canal en vivo: publicar y drenar son los de verdad.
jest.mock('@/src/sync/motor/relayEngine', () => ({
  ...jest.requireActual('@/src/sync/motor/relayEngine'), startRelay: jest.fn(async () => {}),
}));

import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { rehydrateForActiveUser } from '@/src/store/session';
import { flushScopedWrites } from '@/src/store/userScope';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { applyBackup, buildBackup } from '@/src/services/backup';
import { publishToGroup, drainGroup } from '@/src/sync/motor/relaySync';
import { drainNow, cancelPendingPublishes, PUBLISH_DEBOUNCE_MS } from '@/src/sync/motor/relayEngine';
import {
  grupo, gasto, foto, usar, telefono, casilleros, type Telefono,
} from '@/src/test-utils/dosTelefonos';
import type { User } from '@/src/types/models';

const relay = jest.requireMock('@/src/sync/adaptadores/supabase/relay') as {
  __reset: () => void; fetchSince: (t: string, s: number) => Promise<{ envelopes: unknown[] }>; sendEnvelope: unknown;
};

const CREADO = new Date(2026, 5, 1).getTime();
const carry109 = () => gasto({
  id: '5b0b6c4e-0000-4000-8000-000000000001', groupId: 'g-nuevo', description: 'Saldo anterior',
  amount: 50000, paidById: 'a', payers: [{ userId: 'a', amount: 50000 }],
  splits: [{ userId: 'b', amount: 50000, isPaid: false }], splitMode: 'custom', category: 'other',
  date: CREADO + 1, createdAt: CREADO + 1, updatedAt: CREADO + 1,
});
const sucesor = () => grupo({ id: 'g-nuevo', name: 'Viaje (2)', createdAt: CREADO, updatedAt: CREADO });
const soy = (id: string) => useAuthStore.setState({ currentUser: { id, name: id } as User });
const vaciarDisco = () => {
  flushScopedWrites();
  (['groups', 'expenses', 'payments', 'recurring'] as const).forEach(x => createSecureStorage(x).clearAll());
};
/** Reloj real: el drenaje cede el hilo con temporizadores propios. */
const pasaElTiempo = () => new Promise(r => setTimeout(r, PUBLISH_DEBOUNCE_MS + 500));

/** B tiene los dos grupos y el viejo sin la marca: ve la deuda dos veces. */
const telefonoDeB = (): Telefono => ({
  ...telefono('b'), groups: [grupo(), sucesor()], expenses: [gasto(), carry109()],
});

/** El respaldo de A, que traspasó en la 1.0.9. */
function respaldoDeA() {
  usar(telefono('a'));
  soy('a');
  useGroupStore.setState({ groups: [grupo({ supersededByGroupId: 'g-nuevo' }), sucesor()] });
  useExpenseStore.setState({ expenses: [gasto(), carry109()] });
  useGroupKeyStore.getState().ensureKey('g-viejo');
  useGroupKeyStore.getState().ensureKey('g-nuevo');
  useArchiveStore.getState().setArchived('g-viejo', true, 'limit');
  return buildBackup();
}

async function telefonoNuevoDeA() {
  vaciarDisco();
  usar({ ...telefono('a'), groups: [], expenses: [] });
  soy('a');
  useGroupKeyStore.setState({ keys: [] });
  rehydrateForActiveUser();
  await pasaElTiempo();
}

async function deudaDeB(): Promise<number> {
  usar(telefonoDeB());
  await drainGroup('g-viejo', 'b', 'devB', 0);
  return casilleros(foto()).debe;
}

beforeEach(() => {
  relay.__reset();
  vaciarDisco();
});
afterEach(() => { cancelPendingPublishes(); });

it('tras restaurar, la marca sale recién cuando se leyó el buzón, y B deja de ver la deuda doble', async () => {
  expect(casilleros(telefonoDeB()).debe).toBe(100000);
  const respaldo = respaldoDeA();
  await telefonoNuevoDeA();
  // Lo que ya había en el buzón: el viejo sin marca.
  usar(telefonoDeB()); await publishToGroup('g-viejo', 'b', 'devB');
  usar({ ...telefono('a'), groups: [], expenses: [] }); soy('a');

  applyBackup(respaldo);
  await pasaElTiempo();
  const deA = foto();
  expect(await deudaDeB()).toBe(100000); // retenida: el buzón sigue sin leer

  usar(deA);
  await drainNow('g-viejo');
  await pasaElTiempo();

  expect(await deudaDeB()).toBe(50000);
});

it('restaurar dos veces no la vuelve a publicar', async () => {
  const respaldo = respaldoDeA();
  await telefonoNuevoDeA();
  applyBackup(respaldo);
  await pasaElTiempo();
  await drainNow('g-viejo');
  await pasaElTiempo();
  expect(await deudaDeB()).toBe(50000);
  usar({ ...telefono('a'), groups: [], expenses: [] }); soy('a');
  applyBackup(respaldo); // el primero, de nuevo sobre los datos de A
  await pasaElTiempo();
  await drainNow('g-viejo');
  await pasaElTiempo();
  const envio = jest.spyOn(jest.requireMock('@/src/sync/adaptadores/supabase/relay'), 'sendEnvelope');

  applyBackup(respaldo);
  await drainNow('g-viejo');
  await pasaElTiempo();

  expect(envio).not.toHaveBeenCalled();
  envio.mockRestore();
});
