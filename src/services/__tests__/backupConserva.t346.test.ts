/**
 * T-346: restaurar un respaldo conserva los grupos creados (o a los que se
 * entró) después de exportarlo. Stores reales; el motor, mockeado.
 */
import { buildBackup, applyBackup } from '@/src/services/backup';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useCommentStore } from '@/src/store/commentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { flushScopedWrites } from '@/src/store/userScope';
import { mergeAccounts } from '@/src/store/accountLink';
import { recargarAlias, aliasPersistidos } from '@/src/store/identityAlias';
import { listPeers, savePeer } from '@/src/sync/contactos/contactPeers';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import { marcarPublicacionPendiente, marcarSalidaPendiente, anotarAnuncio, gruposConPublicacionPendiente, salidasPendientes, anunciosPendientes } from '@/src/sync/motor/publicacionPendiente';
import { readCursor, writeCursor } from '@/src/sync/motor/cursor';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';
import {
  YO, persona, grupo, gasto, pago, plantilla, comentario, sembrar, foto, exportar, restaurar, publicados, deudas, activas, traspasar, prepararTelefono,
} from '@/src/test-utils/restaurarRespaldo';

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
  announceGroupToContacts: jest.fn(async () => {}),
}));

beforeEach(prepararTelefono);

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
    mergeAccounts('mi-invitado', YO);
    recargarAlias();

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

  // Un anterior existe antes que su sucesor: un respaldo real con el nuevo trae
  // también el viejo, así que uno que sólo está en el teléfono se trata como en dev.
  it('el nuevo en el archivo y el viejo no: el viejo se va con sus registros', async () => {
    await sembrar('viejo');
    const nuevo = await traspasar();
    const archivo = buildBackup();
    const antes = deudas(nuevo);
    // Cargado en el viejo después del traspaso: se ve como residuo en el nuevo.
    useExpenseStore.getState().mergeExpenses([gasto('tarde', 'viejo')]);
    expect(deudas(nuevo)).toEqual(['ana>yo:1900']);

    applyBackup({
      ...archivo,
      groups: archivo.groups.filter(g => g.id !== 'viejo'),
      expenses: archivo.expenses.filter(e => e.groupId !== 'viejo'),
      payments: archivo.payments.filter(p => p.groupId !== 'viejo'),
    });

    expect(foto('viejo')).toMatchObject({ grupo: undefined, gastos: [], pagos: [] });
    expect(deudas(nuevo)).toEqual(antes);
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
