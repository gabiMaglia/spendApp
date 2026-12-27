/**
 * T-346: restaurar un respaldo conserva los grupos creados (o a los que se
 * entró) después de exportarlo. Stores reales; el motor, mockeado.
 */
import { buildBackup, serializeBackup, parseBackup, applyBackup } from '../backup';
import { traspasarGrupo } from '../groupTraspaso';
import { libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { deudasDelGrupo } from '@/src/algorithms/deudasDelGrupo';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useAuthStore } from '@/src/store/authStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { recargarAlias, restaurarAlias, aliasPersistidos } from '@/src/store/identityAlias';
import { listPeers, savePeer } from '@/src/sync/contactos/contactPeers';
import { estaPendienteDeDrenaje, limpiarPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import {
  marcarPublicacionPendiente, marcarSalidaPendiente, anotarAnuncio,
  gruposConPublicacionPendiente, salidasPendientes, anunciosPendientes,
} from '@/src/sync/motor/publicacionPendiente';
import { readCursor, writeCursor } from '@/src/sync/motor/cursor';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { createSecureStorage, SECURE_IDS } from '@/src/utils/secureStorage';
import type { Expense, Group, User } from '@/src/types/models';

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
  announceGroupToContacts: jest.fn(async () => {}),
}));

const YO = 'yo';
const persona = (id: string, name = id, updatedAt = 1) =>
  ({ id, name, email: '', authProvider: 'google', createdAt: 1, updatedAt, isDeleted: false }) as User;

function grupo(id: string, miembros: string[] = [YO, 'ana'], over: Partial<Group> = {}): Group {
  return {
    id, name: id, currency: 'ARS', createdById: YO, createdAt: 1, updatedAt: 1, isDeleted: false,
    miembros: Object.fromEntries(miembros.map(m => [m, { estado: 'in', at: 1 }])),
    memberIds: miembros, ...over,
  } as Group;
}
const gasto = (id: string, groupId: string, over: Partial<Expense> = {}): Expense => ({
  id, groupId, description: id, amount: 1000, currency: 'ARS', paidById: YO,
  splits: [{ userId: 'ana', amount: 1000, isPaid: false }], splitMode: 'custom', category: 'other',
  date: 1, createdAt: 1, createdById: YO, updatedAt: 1, isDeleted: false, ...over,
} as Expense);
const pago = (id: string, groupId: string) => ({
  id, groupId, fromUserId: 'ana', toUserId: YO, amount: 100, currency: 'ARS', date: 1,
  createdAt: 1, createdById: YO, updatedAt: 1, isDeleted: false,
}) as never;
const plantilla = (id: string, groupId: string) => ({
  id, groupId, description: id, amount: 100, currency: 'ARS', paidById: YO, splitMode: 'equal',
  memberIds: [YO, 'ana'], category: 'other', rule: { frequency: 'monthly', interval: 1, startDate: Date.now() + 9e9 },
  lastMaterializedAt: null, isActive: true, createdAt: 1, createdById: YO, updatedAt: 1, isDeleted: false,
}) as never;
const comentario = (id: string, expenseId: string) =>
  ({ id, expenseId, authorId: 'ana', text: id, createdAt: 1, updatedAt: 1, isDeleted: false }) as never;

/** Un grupo completo, como lo dejaría la app. */
async function sembrar(id: string, miembros?: string[]): Promise<void> {
  useGroupStore.getState().mergeGroups([grupo(id, miembros)]);
  useExpenseStore.getState().mergeExpenses([gasto(`${id}-e`, id), gasto(`${id}-borrado`, id, { isDeleted: true })]);
  usePaymentStore.getState().mergePayments([pago(`${id}-p`, id)]);
  useRecurringStore.getState().mergeRecurring([plantilla(`${id}-r`, id)]);
  useCommentStore.getState().mergeComments([comentario(`${id}-c`, `${id}-e`)]);
  useGroupKeyStore.getState().adoptKeys([{ groupId: id, key: id.charCodeAt(0).toString(16).padStart(2, '0').repeat(32), epoch: 1 }]);
  await new Promise(r => setTimeout(r, 20)); // `adoptKeys` marca el drenaje sin esperar
  limpiarPendienteDeDrenaje(id);
}

/** Todo lo que el teléfono tiene de un grupo. */
function foto(id: string) {
  const gastos = useExpenseStore.getState().expenses.filter(e => e.groupId === id);
  return {
    grupo: useGroupStore.getState().getById(id),
    gastos,
    pagos: usePaymentStore.getState().payments.filter(p => p.groupId === id),
    recurrentes: useRecurringStore.getState().recurring.filter(r => r.groupId === id),
    comentarios: useCommentStore.getState().comments.filter(c => gastos.some(e => e.id === c.expenseId)),
    clave: useGroupKeyStore.getState().getKey(id),
    archivado: useArchiveStore.getState().archiveReason(id),
  };
}

const exportar = () => serializeBackup(buildBackup());
const restaurar = (archivo: string) => applyBackup(parseBackup(archivo));
const publicados = () => (schedulePublish as jest.Mock).mock.calls.map(c => c[0]);

beforeEach(() => {
  flushScopedWrites();
  for (const id of SECURE_IDS) createSecureStorage(id).clearAll();
  useAuthStore.setState({ currentUser: persona(YO) });
  for (const s of [useGroupStore, useExpenseStore, usePaymentStore, useUserStore, useRecurringStore, useCommentStore, useGroupKeyStore, useArchiveStore]) {
    (s.getState() as { hydrate: () => void }).hydrate();
  }
  usePersonalStore.setState({ entries: [] });
  recargarAlias();
  useUserStore.getState().mergeUsers([persona(YO), persona('ana', 'Ana')]);
  jest.clearAllMocks();
});

describe('un grupo que no está en el archivo', () => {
  it('queda entero: registros, tombstones, perfiles, clave y archivado', async () => {
    await sembrar('viejo');
    const archivo = exportar();
    await sembrar('nuevo', [YO, 'beto']);
    useUserStore.getState().mergeUsers([persona('beto', 'Beto')]);
    useArchiveStore.getState().setArchived('nuevo', true);
    const antes = foto('nuevo');

    restaurar(archivo);

    expect(foto('nuevo')).toEqual(antes);
    expect(useUserStore.getState().getUserById('beto')!.name).toBe('Beto');
    expect(foto('viejo').gastos).toHaveLength(2);
  });

  it('no se republica ni se rebobina; lo del archivo sí', async () => {
    await sembrar('viejo');
    // La clave del nuevo ya había llegado al exportar; el grupo, todavía no.
    useGroupKeyStore.getState().adoptKeys([{ groupId: 'nuevo', key: '6e'.repeat(32), epoch: 1 }]);
    await new Promise(r => setTimeout(r, 20));
    const archivo = exportar();
    await sembrar('nuevo');
    const topic = await deriveTopic(fromHex(foto('nuevo').clave!.key), 1);
    writeCursor(topic, 42);
    // Una clave que el teléfono había olvidado hace que se adopten las del archivo.
    useGroupKeyStore.getState().forgetKey('viejo');
    jest.clearAllMocks();

    restaurar(archivo);
    await new Promise(r => setTimeout(r, 20));

    expect(publicados()).not.toContain('nuevo');
    expect(estaPendienteDeDrenaje('nuevo')).toBe(false);
    expect(readCursor(topic)).toBe(42);
    expect(estaPendienteDeDrenaje('viejo')).toBe(true);
  });

  it('quien quedó afuera sigue afuera, y lo pendiente sigue pendiente', async () => {
    const archivo = exportar();
    await sembrar('nuevo');
    useGroupStore.getState().mergeGroups([grupo('nuevo', ['ana'], {
      miembros: { ana: { estado: 'in', at: 1 }, [YO]: { estado: 'out', at: 9 } }, updatedAt: 9,
    })]);
    marcarPublicacionPendiente('nuevo'); marcarSalidaPendiente('nuevo'); anotarAnuncio('nuevo');

    restaurar(archivo);

    expect(foto('nuevo').grupo!.memberIds).toEqual(['ana']);
    expect(gruposConPublicacionPendiente()).toContain('nuevo');
    expect(salidasPendientes()).toContain('nuevo');
    expect(anunciosPendientes()).toContain('nuevo');
  });

  it('su perfil no lo pisa el archivo; el mío sí vuelve al del archivo', async () => {
    useUserStore.getState().mergeUsers([persona(YO, 'Nombre del archivo', 2)]);
    const archivo = exportar();
    await sembrar('nuevo');
    useUserStore.getState().mergeUsers([persona('ana', 'Ana de ahora', 5), persona(YO, 'Nombre de ahora', 5)]);

    restaurar(archivo);

    expect(useUserStore.getState().getUserById('ana')!.name).toBe('Ana de ahora');
    expect(useUserStore.getState().getUserById(YO)!.name).toBe('Nombre del archivo');
  });

  it('conserva los contactos nuevos de sus miembros y mis identidades', async () => {
    savePeer('viejo-contacto', { secret: 's1' });
    const archivo = exportar();
    await sembrar('nuevo', [YO, 'beto']);
    savePeer('beto', { secret: 's2' }); savePeer('sin-grupo', { secret: 's3' });
    restaurarAlias(['mi-invitado']);

    restaurar(archivo);

    expect(Object.keys(listPeers()).sort()).toEqual(['beto', 'viejo-contacto']);
    expect(aliasPersistidos()).toContain('mi-invitado');
  });

  it('si la app se corta a mitad, lo conservado está entero en disco', async () => {
    const archivo = exportar();
    await sembrar('nuevo');
    useArchiveStore.getState().setArchived('nuevo', true);
    flushScopedWrites();
    const antes = foto('nuevo');
    const real = useCommentStore.getState().mergeComments;
    useCommentStore.setState({ mergeComments: () => { throw new Error('corte'); } });

    expect(() => restaurar(archivo)).toThrow('corte');
    flushScopedWrites();
    useCommentStore.setState({ mergeComments: real });
    for (const s of [useGroupStore, useExpenseStore, usePaymentStore, useUserStore, useRecurringStore, useCommentStore, useArchiveStore]) {
      (s.getState() as { hydrate: () => void }).hydrate();
    }

    expect(foto('nuevo')).toEqual(antes);
  });
});

describe('lo que sí está en el archivo sigue reemplazándose', () => {
  it('el grupo vuelve a como estaba, y lo personal y sus recurrentes personales también', async () => {
    await sembrar('viejo');
    const archivo = exportar();
    useExpenseStore.getState().mergeExpenses([gasto('posterior', 'viejo')]);
    useRecurringStore.getState().mergeRecurring([plantilla('personal', '')]);
    usePersonalStore.setState({ entries: [{ id: 'mov', updatedAt: 1, createdAt: 1, isDeleted: false } as never] });
    useArchiveStore.getState().setArchived('viejo', true);
    await sembrar('nuevo');

    restaurar(archivo);

    expect(foto('viejo').gastos.map(e => e.id).sort()).toEqual(['viejo-borrado', 'viejo-e']);
    expect(useRecurringStore.getState().recurring.map(r => r.id)).not.toContain('personal');
    expect(usePersonalStore.getState().entries).toEqual([]);
    expect(useArchiveStore.getState().isArchived('viejo')).toBe(false);
  });
});

describe('traspasos', () => {
  const deudas = (id: string) => {
    const g = useGroupStore.getState().getById(id)!;
    const libro = libroDeDeudas(g, {
      groups: useGroupStore.getState().groups,
      expenses: useExpenseStore.getState().expenses,
      payments: usePaymentStore.getState().payments,
    });
    return deudasDelGrupo(libro.expenses, libro.payments, g.memberIds).map(d => `${d.deudor}>${d.acreedor}:${d.monto}`);
  };
  const activas = () => useRecurringStore.getState().recurring.filter(r => !r.isDeleted).map(r => r.groupId);

  async function traspasar() {
    const nuevo = traspasarGrupo(useGroupStore.getState().getById('viejo')!, 'Saldo anterior', YO);
    await new Promise(r => setTimeout(r, 20));
    return nuevo.id;
  }

  it('el viejo en el archivo y el nuevo posterior: el viejo queda archivado y la deuda es una sola', async () => {
    await sembrar('viejo');
    const archivo = exportar();
    const nuevo = await traspasar();
    const antes = deudas(nuevo);
    expect(antes).toEqual(['ana>yo:900']);

    restaurar(archivo);

    expect(foto('viejo').grupo!.supersededByGroupId).toBe(nuevo);
    expect(foto('viejo').archivado).toBe('limit');
    expect(deudas(nuevo)).toEqual(antes);
    expect(deudas('viejo')).toEqual([]);
    expect(activas()).toEqual([nuevo]);
  });

  it('el nuevo en el archivo y el viejo posterior: lo mismo', async () => {
    await sembrar('viejo');
    const nuevo = await traspasar();
    const antes = deudas(nuevo);
    const archivo = buildBackup();
    // El viejo no está en el archivo: se entró a él después.
    const sinViejo = {
      ...archivo,
      groups: archivo.groups.filter(g => g.id !== 'viejo'),
      expenses: archivo.expenses.filter(e => e.groupId !== 'viejo'),
      payments: archivo.payments.filter(p => p.groupId !== 'viejo'),
      archived: { ids: [], reasons: {} },
    };

    applyBackup(sinViejo);

    expect(foto('viejo').archivado).toBe('limit');
    expect(deudas(nuevo)).toEqual(antes);
    expect(deudas('viejo')).toEqual([]);
    expect(activas()).toEqual([nuevo]);
  });
});

describe('un respaldo ajeno', () => {
  it('suma lo suyo sin borrar mis grupos ni escribir nada en ellos', async () => {
    await sembrar('mio');
    useArchiveStore.getState().setArchived('mio', true);
    const antes = foto('mio');
    const archivo = buildBackup();

    applyBackup({
      ...archivo, ownerId: 'otra-cuenta',
      groups: [grupo('ajeno', ['otra-cuenta', 'ana'])],
      expenses: [gasto('suyo', 'ajeno'), gasto('colado', 'mio'), gasto('mio-e', 'ajeno', { description: 'pisado', updatedAt: 99 })],
      payments: [pago('colado-p', 'mio')],
      recurring: [plantilla('colada-r', 'mio')],
      comments: [comentario('colado-c', 'mio-e')],
      users: [persona('ana', 'Ana según otra cuenta', 99)],
      archived: { ids: [], reasons: {} },
      aliases: ['ajeno-alias'],
    });

    expect(foto('mio')).toEqual(antes);
    expect(foto('ajeno').gastos.map(e => e.id)).toEqual(['suyo']);
    expect(useUserStore.getState().getUserById('ana')!.name).toBe('Ana');
    expect(aliasPersistidos()).toEqual([]);
  });
});
