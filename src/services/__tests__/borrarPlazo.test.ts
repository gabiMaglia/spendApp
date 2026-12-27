/**
 * T-397 (B-1): la cuota no es una falla y el plazo sólo lo gastan los fallos con
 * red. Con muchos grupos el borrado termina en varias pasadas sin perder nada.
 */
import {
  M, ID, en, abrir, parar, esperarCola, grupoConGastoSinLeer, contactos,
} from '@/src/test-utils/tresTelefonos';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { marcarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { publishNow, cancelPendingPublishes } from '@/src/sync/motor/relayEngine';
import { deleteAccount, resumePendingDeletion } from '@/src/services/deleteAccount';
import { hayEstadoPorReponer } from '@/src/store/estadoPorReponer';
import { readJournal, writeJournal } from '@/src/store/deleteJournal';
import { anotarPurga, purgadoEn } from '@/src/store/topicsPurgados';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { listPeers, deriveContactTopic } from '@/src/sync/contactos/contactChannel';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/adaptadores/supabase/relayClient', () => ({
  ...jest.requireActual('@/src/sync/adaptadores/supabase/relayClient'),
  isRelayConfigured: () => true, getRelayClient: () => null,
}));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => require('@/src/test-utils/buzonFalso').relayFalso);
jest.mock('@/src/sync/sesion/directoryAuth', () => ({
  ...jest.requireActual('@/src/sync/sesion/directoryAuth'), signOutOfDirectory: jest.fn(async () => {}),
}));
jest.mock('@/src/services/push/iniciarPush', () => ({
  ...jest.requireActual('@/src/services/push/iniciarPush'), darDeBajaPush: jest.fn(async () => {}),
}));
jest.mock('@/src/sync/sesion/relaySession', () => ({
  ensureRelaySession: jest.fn(async () => 'identity'), haySesionEnCurso: () => false,
  reabrirSesionAnonima: jest.fn(), bindAuthRefreshToAppState: () => () => {}, haySesionAnonimaValida: async () => true,
}));
jest.mock('@/src/services/notifications', () =>
  new Proxy({ __esModule: true }, { get: (t: Record<string | symbol, unknown>, k) => (k in t ? t[k] : jest.fn(async () => {})) }));
jest.mock('@/src/sync/motor/relayQueue', () => ({
  encolar: (t: { ejecutar: () => Promise<unknown> }) => { require('@/src/test-utils/tresTelefonos').trabajos.push(t.ejecutar()); },
  vaciarCola: () => {},
}));

const DIA = 86_400_000;
const ahoraReal = Date.now;
let adelanto = 0;
let topic = '';

beforeEach(async () => {
  adelanto = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => ahoraReal() + adelanto);
  ({ topic } = await grupoConGastoSinLeer('Ana Secreta'));
});
afterEach(() => { parar(); jest.restoreAllMocks(); });

const borrar = () => { en('A'); return deleteAccount({ nombreAnonimo: 'Borrada', timeoutMs: 20_000 }); };

async function reanudar() {
  const r = await resumePendingDeletion();
  await esperarCola();
  return r;
}

const idDe = (i: number) => `${String(i).padStart(8, '0')}-3333-4111-8111-111111111111`;

/** `total` grupos de A con B, cada uno con un gasto que B todavía no leyó. */
async function sumarGrupos(total: number, miembro: 'B' | 'D') {
  en('A');
  const ids = Array.from({ length: total }, (_, i) => idDe(i));
  for (const id of ids) {
    useGroupStore.getState().addGroup({
      id, name: id, currency: 'USD', memberIds: [ID.A, ID[miembro]],
      miembros: { [ID.A]: { estado: 'in', at: Date.now() }, [ID[miembro]]: { estado: 'in', at: Date.now() } },
      createdById: ID.A, createdAt: 1, updatedAt: 1, isDeleted: false,
    });
    useGroupKeyStore.getState().ensureKey(id);
    useExpenseStore.getState().addExpense({
      id: id.replace('-3333-', '-4444-'), groupId: id, description: 'x', amount: 100, currency: 'USD', paidById: ID.A,
      splitMode: 'equal', splits: [{ userId: ID.A, amount: 100, isPaid: false }], category: 'other', date: 1,
      createdAt: 1, createdById: ID.A, updatedAt: 1, isDeleted: false,
    });
    await publishNow(id);
  }
  cancelPendingPublishes();
  flushScopedWrites();
  return { ids, claves: useGroupKeyStore.getState().keys.filter(k => ids.includes(k.groupId)) };
}

/** Una pasada por minuto, con la cuota real, hasta que el diario se suelta. */
async function reanudarPorPasadas() {
  const avisos: unknown[] = [];
  let pasadas = 0;
  while (readJournal() && pasadas < 12) {
    const antes = M.cuentasBorradas;
    M.cupo = 20;
    adelanto += 60_000;
    avisos.push((await reanudar())?.aviso);
    pasadas++;
    // Mientras la cuota frene algo, la cuenta no se toca.
    if (readJournal()) expect(M.cuentasBorradas).toBe(antes);
  }
  M.cupo = Infinity;
  return { pasadas, avisos: avisos.filter(Boolean) };
}

const conGasto = (ids: string[]) =>
  ids.filter(id => useExpenseStore.getState().expenses.some(e => e.groupId === id)).length;

it.each([12, 25])('%i grupos, borrado sin red y 8 días sin abrir: no se pierde ninguno', async total => {
  const { ids, claves } = await sumarGrupos(total, 'B');
  M.falla = 'network';
  await borrar();
  M.falla = null;
  adelanto += 8 * DIA;

  const { pasadas, avisos } = await reanudarPorPasadas();

  expect(pasadas).toBeGreaterThan(1);
  expect(avisos).toEqual([]);
  expect(readJournal()).toBeNull();
  expect(M.cuentasBorradas).toBe(1);
  expect(hayEstadoPorReponer()).toBe(false);

  en('B');
  useGroupKeyStore.getState().adoptKeys(claves);
  ids.forEach(id => marcarPendienteDeDrenaje(id));
  await abrir();
  expect(conGasto(ids)).toBe(total);
}, 120_000);

it('a quien se sumó a muchos grupos y no abrió le llegan todas las claves, en varias pasadas', async () => {
  contactos('A', 'D');
  const { ids } = await sumarGrupos(24, 'D');
  M.cupo = 20;
  await borrar();

  const { avisos } = await reanudarPorPasadas();

  expect(avisos).toEqual([]);
  expect(readJournal()).toBeNull();
  en('D'); await abrir(); await abrir();
  expect(conGasto(ids)).toBe(24);
}, 120_000);

describe('qué gasta el plazo', () => {
  const delGrupo = () => M.box.filter(e => e.topic === topic && e.sender === 'dev_' + ID.A).length;

  async function diasDistintos(n: number) {
    for (let i = 0; i < n; i++) { adelanto += DIA; await reanudar(); }
  }

  it.each(['network', 'rate_limited'] as const)('%s en diez días distintos no purga ni borra la cuenta', async falla => {
    const antes = delGrupo();
    M.falla = falla;
    await borrar();
    const borradas = M.cuentasBorradas;
    await diasDistintos(10);
    expect(delGrupo()).toBeGreaterThanOrEqual(antes);
    expect(M.cuentasBorradas).toBe(borradas);
    expect(readJournal()?.pendientes).toContain(topic);
  });

  it('no abrir la app no lo gasta: un solo fallo tras un mes no purga', async () => {
    const antes = delGrupo();
    M.falla = 'network';
    await borrar();
    M.falla = 'rechazo';
    adelanto += 30 * DIA;
    await reanudar();
    expect(delGrupo()).toBe(antes);
    expect(readJournal()?.pendientes).toContain(topic);
  });

  it('seis días fallando con red no alcanzan', async () => {
    const antes = delGrupo();
    M.falla = 'rechazo';
    await borrar();
    await diasDistintos(5);
    expect(delGrupo()).toBe(antes);
  });

  it('siete días fallando con red: se purga y se borra la cuenta', async () => {
    M.falla = 'rechazo';
    await borrar();
    await diasDistintos(6);
    expect(delGrupo()).toBe(0);
    expect(readJournal()).toBeNull();
  });

  it('con el plazo cumplido, la cuota agotada sigue frenando la baja de la cuenta', async () => {
    const antes = delGrupo();
    M.falla = 'rechazo';
    await borrar();
    const borradas = M.cuentasBorradas;
    // Siete días de fallas ya contados; lo que falta ahora es sólo la cuota.
    const hoy = Math.floor(Date.now() / DIA);
    writeJournal({ ...readJournal()!, diasConFalla: Array.from({ length: 7 }, (_, i) => hoy - i) });
    M.falla = 'rate_limited';
    await diasDistintos(1);
    expect(delGrupo()).toBe(antes);
    expect(M.cuentasBorradas).toBe(borradas);
    expect(readJournal()?.pendientes).toContain(topic);
  });
});

it('la marca de una purga se borra del disco a los 30 días', () => {
  anotarPurga('t1');
  adelanto += 29 * DIA;
  expect(purgadoEn('t1')).toBeGreaterThan(0);
  adelanto += 2 * DIA;
  expect(purgadoEn('t1')).toBe(0);
  expect(createSecureStorage('auth').getString('acct::purgados')).toBeUndefined();
});

it.each([[29, 1], [31, 0]])('la clave de quien se sumó hace %i días: %i entregas guardadas', async (dias, esperadas) => {
  contactos('A', 'D');
  await sumarGrupos(1, 'D');
  const buzonDeD = await deriveContactTopic(listPeers()[ID.D]!.secret);
  adelanto += dias * DIA;
  M.falla = 'network';
  await borrar();
  expect(readJournal()!.finales?.[buzonDeD] ?? []).toHaveLength(esperadas);
});
