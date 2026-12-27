/**
 * T-346: lo que un archivo (sin firma) no puede hacerle a un grupo conservado.
 * Stores reales; el motor, mockeado.
 */
import { buildBackup, applyBackup } from '@/src/services/backup';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import type { Expense, Group } from '@/src/types/models';
import {
  YO, persona, grupo, gasto, pago, sembrar, foto, exportar, restaurar, deudas, traspasar, prepararTelefono,
} from '@/src/test-utils/restaurarRespaldo';

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
  announceGroupToContacts: jest.fn(async () => {}),
}));

beforeEach(prepararTelefono);

describe('un archivo no mete deuda en un grupo conservado', () => {
  /** `fantasma` dice ser el anterior de `mio`: sin mí, con un gasto enorme. */
  const fantasma = (id: string, sucesor: string) => grupo(id, ['ana', 'beto'], { supersededByGroupId: sucesor });
  const deudaEnorme = (groupId: string) => gasto(`${groupId}-deuda`, groupId, {
    amount: 500000, paidById: 'ana', splits: [{ userId: YO, amount: 500000, isPaid: false }],
  });
  const colar = (ownerId: string, grupos: Group[], gastos: Expense[], base = buildBackup()) => applyBackup({
    ...base, ownerId,
    groups: [...base.groups, ...grupos], expenses: [...base.expenses, ...gastos],
  });

  it.each(['otra-cuenta', YO])('con ownerId %s: un fantasma no queda como grupo anterior', async ownerId => {
    const vacio = buildBackup();
    await sembrar('mio');
    const antes = deudas('mio');

    colar(ownerId, [fantasma('fantasma', 'mio')], [deudaEnorme('fantasma')], vacio);

    expect(deudas('mio')).toEqual(antes);
    expect(foto('fantasma').grupo!.supersededByGroupId).toBeUndefined();
  });

  it('tampoco por una cadena a través de otro grupo del archivo', async () => {
    const vacio = buildBackup();
    await sembrar('mio');
    const antes = deudas('mio');

    colar(YO, [fantasma('uno', 'mio'), fantasma('dos', 'uno')], [deudaEnorme('uno'), deudaEnorme('dos')], vacio);

    expect(deudas('mio')).toEqual(antes);
  });

  it('ni colgándose del grupo anterior que sí tenía', async () => {
    await sembrar('viejo');
    const nuevo = await traspasar();
    const antes = deudas(nuevo);
    const base = buildBackup();
    // El archivo trae el viejo y le cuelga un fantasma; el nuevo es posterior.
    colar(YO, [fantasma('fantasma', 'viejo')], [deudaEnorme('fantasma')], {
      ...base,
      groups: base.groups.filter(g => g.id !== nuevo),
      expenses: base.expenses.filter(e => e.groupId !== nuevo),
    });

    expect(deudas(nuevo)).toEqual(antes);
  });

  it('el archivo no agrega gastos al grupo anterior de uno conservado, así que el saldo no cambia', async () => {
    await sembrar('viejo');
    const nuevo = await traspasar();
    const antes = [deudas(nuevo), foto('viejo')];
    const base = buildBackup();

    colar(YO, [], [deudaEnorme('viejo')], {
      ...base,
      groups: base.groups.filter(g => g.id !== nuevo),
      expenses: base.expenses.filter(e => e.groupId !== nuevo),
    });

    expect([deudas(nuevo), foto('viejo')]).toEqual(antes);
  });
});

describe('con un respaldo ajeno, mis grupos quedan como estaban', () => {
  it('también los que figuran en el archivo, y mi nombre', async () => {
    await sembrar('mio');
    const antes = foto('mio');
    const archivo = buildBackup();

    applyBackup({
      ...archivo, ownerId: 'otra-cuenta',
      groups: [grupo('mio', ['otra-cuenta'], { name: 'pisado', updatedAt: 99 })],
      expenses: [gasto('colado', 'mio')], payments: [], recurring: [], comments: [],
      users: [persona(YO, 'Como me dice otro', 99)],
      groupKeys: [],
    });
    await new Promise(r => setTimeout(r, 20));

    expect(foto('mio')).toEqual(antes);
    expect(useUserStore.getState().getUserById(YO)!.name).toBe(YO);
    expect(useAuthStore.getState().currentUser!.name).toBe(YO);
    expect(estaPendienteDeDrenaje('mio')).toBe(false);
  });

  it('tampoco me pone un perfil que no tenía', () => {
    useUserStore.setState({ users: [] });
    const archivo = buildBackup();

    applyBackup({ ...archivo, ownerId: 'otra-cuenta', users: [persona(YO, 'Como me dice otro')] });

    expect(useUserStore.getState().getUserById(YO)).toBeUndefined();
  });

  it('y los perfiles que tenía, aunque no estén en ningún grupo', async () => {
    useUserStore.getState().mergeUsers([persona('contacto', 'Mi contacto')]);
    const archivo = buildBackup();

    applyBackup({ ...archivo, ownerId: 'otra-cuenta', users: [persona('contacto', 'Otro nombre', 99)] });

    expect(useUserStore.getState().getUserById('contacto')!.name).toBe('Mi contacto');
  });
});

it('un miembro sin perfil de un grupo conservado no toma el nombre del archivo', async () => {
  const archivo = buildBackup();
  await sembrar('nuevo', [YO, 'beto']);

  applyBackup({ ...archivo, users: [...archivo.users, persona('beto', 'Nombre inventado')] });

  expect(useUserStore.getState().getUserById('beto')).toBeUndefined();
});

it('un v1 (sin ownerId) tampoco le agrega anteriores a un grupo conservado', async () => {
  const vacio = buildBackup();
  await sembrar('mio');
  const antes = deudas('mio');

  applyBackup({
    ...vacio, version: 1, ownerId: undefined,
    groups: [grupo('fantasma', ['ana'], { supersededByGroupId: 'mio' })],
    expenses: [gasto('colado', 'fantasma', { amount: 500000, paidById: 'ana', splits: [{ userId: YO, amount: 500000, isPaid: false }] })],
  });

  expect(deudas('mio')).toEqual(antes);
});

describe('restaurar con un traspaso de por medio', () => {
  it('toda la cadena de anteriores queda como estaba, aunque esté en el archivo', async () => {
    await sembrar('viejo');
    const medio = await traspasar();
    const ultimo = traspasarGrupo(useGroupStore.getState().getById(medio)!, 'Saldo', YO).id;
    await new Promise(r => setTimeout(r, 20));
    const base = buildBackup();
    // Lo que cambió después de exportar, en los dos anteriores.
    useExpenseStore.getState().mergeExpenses([gasto('tarde-1', 'viejo'), gasto('tarde-2', medio)]);
    usePaymentStore.getState().mergePayments([pago('tarde-p', 'viejo')]);
    useExpenseStore.getState().mergeExpenses([gasto('viejo-e', 'viejo', { isDeleted: true, updatedAt: 9 })]);
    useArchiveStore.getState().setArchived(medio, true, 'limit');
    const antes = [foto('viejo'), foto(medio), deudas(ultimo)];

    applyBackup({
      ...base,
      groups: base.groups.filter(g => g.id !== ultimo),
      expenses: base.expenses.filter(e => e.groupId !== ultimo),
      archived: { ids: [], reasons: {} },
    });

    expect([foto('viejo'), foto(medio), deudas(ultimo)]).toEqual(antes);
  });

  it('cortado a mitad (marca puesta, sin gastos de traspaso ni archivado): el viejo no se toca', async () => {
    await sembrar('viejo');
    const archivo = exportar();
    useGroupStore.getState().mergeGroups([grupo('nuevo', [YO, 'ana'], { createdAt: 50 })]);
    useGroupStore.getState().updateGroup('viejo', { supersededByGroupId: 'nuevo' });
    useExpenseStore.getState().mergeExpenses([gasto('tarde', 'viejo')]);
    const antes = [foto('viejo').gastos, deudas('nuevo')];

    restaurar(archivo);

    expect([foto('viejo').gastos, deudas('nuevo')]).toEqual(antes);
    expect(foto('viejo').grupo!.supersededByGroupId).toBe('nuevo');
    expect(foto('viejo').archivado).toBe('limit');
  });

  it('sin leer todavía la marca: la del archivo no vale, y cuando llega la real la deuda es una', async () => {
    await sembrar('viejo');
    const base = buildBackup();
    useGroupStore.getState().mergeGroups([grupo('nuevo', [YO, 'ana'], { createdAt: 50 })]);

    applyBackup({
      ...base,
      groups: base.groups.map(g => ({ ...g, supersededByGroupId: 'nuevo' })),
    });

    expect(foto('viejo').grupo!.supersededByGroupId).toBeUndefined();
    expect(deudas('nuevo')).toEqual([]);

    useGroupStore.getState().mergeGroups([grupo('viejo', [YO, 'ana'], { supersededByGroupId: 'nuevo', updatedAt: 99 })]);

    expect(deudas('nuevo')).toEqual(['ana>yo:900']);
    expect(deudas('viejo')).toEqual([]);
  });

  it('con la marca leída y el grupo nuevo sin llegar, la marca no se pierde', async () => {
    await sembrar('viejo');
    const archivo = exportar();
    useGroupStore.getState().updateGroup('viejo', { supersededByGroupId: 'todavia-no' });

    restaurar(archivo);

    expect(foto('viejo').grupo!.supersededByGroupId).toBe('todavia-no');
  });
});
