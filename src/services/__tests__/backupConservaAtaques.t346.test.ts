/**
 * T-346: lo que un archivo (sin firma) no puede hacerle a un grupo conservado.
 * Stores reales; el motor, mockeado.
 */
import { buildBackup, applyBackup, type BackupFile } from '@/src/services/backup';
import { traspasarGrupo } from '@/src/services/groupTraspaso';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useUserStore } from '@/src/store/userStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useCommentStore } from '@/src/store/commentStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { estaPendienteDeDrenaje } from '@/src/sync/motor/pendingDrain';
import type { Expense, Group } from '@/src/types/models';
import {
  YO, persona, grupo, gasto, pago, comentario, sembrar, foto, exportar, restaurar, deudas, traspasar, prepararTelefono,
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
    useGroupKeyStore.getState().ensureKey('nuevo');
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
    useGroupKeyStore.getState().ensureKey('nuevo');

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

  it('con la marca leída y el grupo nuevo sin llegar, el viejo vuelve al archivo y se relee', async () => {
    await sembrar('viejo');
    const archivo = exportar();
    useGroupStore.getState().updateGroup('viejo', { supersededByGroupId: 'todavia-no' });

    restaurar(archivo);
    await new Promise(r => setTimeout(r, 20));

    expect(foto('viejo').grupo!.supersededByGroupId).toBeUndefined();
    expect(deudas('viejo')).toEqual(['ana>yo:900']);
    expect(estaPendienteDeDrenaje('viejo')).toBe(true); // la marca vuelve con el buzón
  });
});

describe('restaurar mi respaldo real limpia lo que metió un archivo', () => {
  const fantasma = (id: string, sucesor: string) => grupo(id, ['ana', 'beto'], { supersededByGroupId: sucesor });
  const deudaEnorme = (groupId: string) => gasto(`${groupId}-deuda`, groupId, {
    amount: 500000, paidById: 'ana', splits: [{ userId: YO, amount: 500000, isPaid: false }],
  });
  const con = (base: BackupFile, grupos: Group[], over: Partial<BackupFile> = {}): BackupFile => ({
    ...base, ...over,
    groups: [...base.groups, ...grupos], expenses: [...base.expenses, ...grupos.map(g => deudaEnorme(g.id))],
  });
  const cadenas = {
    'un fantasma': [fantasma('fantasma', 'mio')],
    'una cadena': [fantasma('fantasma', 'mio'), fantasma('fantasma2', 'fantasma')],
  };

  describe.each(Object.entries(cadenas))('con %s', (_, fantasmas) => {
    it.each([['archivo sin dueño', undefined], ['propio falsificado', YO]])('metido por un %s', async (_v, ownerId) => {
      await sembrar('mio');
      const real = buildBackup();
      const antes = deudas('mio');
      applyBackup(con(real, fantasmas, { ownerId }));

      applyBackup(real);

      expect(deudas('mio')).toEqual(antes);
      for (const f of fantasmas) expect(foto(f.id)).toMatchObject({ grupo: undefined, gastos: [] });
    });

    it('metido por un ajeno cuando todavía no tenía el grupo', async () => {
      await sembrar('mio');
      const real = buildBackup();
      const antes = deudas('mio');
      prepararTelefono();
      applyBackup(con(real, fantasmas, { ownerId: 'otra-cuenta' }));

      applyBackup(real);

      expect(deudas('mio')).toEqual(antes);
      for (const f of fantasmas) expect(foto(f.id).grupo).toBeUndefined();
    });
  });

  describe.each([['conmigo', [YO, 'ana']], ['sin mí', ['ana', 'beto']]])('un sucesor inventado %s', (_, miembros) => {
    const conSucesor = (real: BackupFile, ownerId?: string): BackupFile => ({
      ...real, ownerId, groupKeys: [],
      groups: [...real.groups.map(g => ({ ...g, supersededByGroupId: 'f' })), grupo('f', miembros, { createdAt: 50 })],
      expenses: [...real.expenses, deudaEnorme('mio')],
    });

    it.each([
      ['archivo sin dueño, sin tener el grupo', undefined, true], ['propio falsificado', YO, false], ['ajeno, sin tener el grupo', 'otra-cuenta', true],
    ])('metido por un %s', async (_v, ownerId, limpio) => {
      await sembrar('mio');
      const real = buildBackup();
      const antes = foto('mio');
      const saldo = deudas('mio');
      if (limpio) prepararTelefono();
      applyBackup(conSucesor(real, ownerId));
      expect(deudas('mio')).not.toEqual(saldo);

      applyBackup(real);

      expect(deudas('mio')).toEqual(saldo);
      expect(foto('mio')).toEqual(antes);
      expect(foto('f')).toMatchObject({ grupo: undefined, gastos: [] });
    });
  });

  it('el fantasma colgado de un anterior que sí está en el archivo también se va', async () => {
    await sembrar('viejo');
    const real = buildBackup();
    const nuevo = await traspasar();
    const antes = deudas(nuevo);
    // Con clave: lo que lo saca es la marca.
    useGroupStore.getState().mergeGroups([fantasma('fantasma', 'viejo'), fantasma('fantasma2', 'fantasma')]);
    ['fantasma', 'fantasma2'].forEach(id => useGroupKeyStore.getState().ensureKey(id));
    useExpenseStore.getState().mergeExpenses([deudaEnorme('fantasma')]);

    applyBackup(real);

    expect(deudas(nuevo)).toEqual(antes);
    expect(foto('fantasma').grupo).toBeUndefined();
    expect(foto('fantasma2').grupo).toBeUndefined();
  });

  it('una marca falsa entre dos grupos míos se va con el respaldo real', async () => {
    await sembrar('uno');
    await sembrar('dos');
    const real = buildBackup();
    const antes = [deudas('uno'), deudas('dos')];
    applyBackup({
      ...real,
      groups: real.groups.map(g => (g.id === 'uno' ? { ...g, supersededByGroupId: 'dos' } : g)),
    });
    expect(deudas('uno')).toEqual([]);

    applyBackup(real);

    expect([deudas('uno'), deudas('dos')]).toEqual(antes);
    expect(foto('uno').grupo!.supersededByGroupId).toBeUndefined();
    expect(foto('uno').archivado).toBeNull();
  });
});

describe('un ajeno no me trae el sucesor de un grupo mío', () => {
  it.each(['inventado', 'real'])('%s: mi grupo no se vacía ni se archiva', async () => {
    await sembrar('viejo');
    useGroupStore.getState().updateGroup('viejo', { supersededByGroupId: 'sucesor' });
    const antes = [deudas('viejo'), foto('viejo')];

    applyBackup({
      ...buildBackup(), ownerId: 'otra-cuenta',
      groups: [grupo('sucesor', [YO, 'ana'], { createdAt: 50 }), grupo('otro')],
      expenses: [gasto('suyo', 'sucesor'), gasto('de-otro', 'otro')],
      payments: [pago('suyo-p', 'sucesor')], recurring: [], comments: [comentario('suyo-c', 'suyo')],
    });

    expect([deudas('viejo'), foto('viejo')]).toEqual(antes);
    expect(foto('sucesor')).toMatchObject({ grupo: undefined, gastos: [], pagos: [] });
    expect(useCommentStore.getState().comments.map(c => c.id)).not.toContain('suyo-c');
    expect(foto('otro').gastos).toHaveLength(1);
  });

  it('una marca suya sólo vale si el destino entra en la misma importación', async () => {
    const vacio = buildBackup();

    applyBackup({
      ...vacio, ownerId: 'otra-cuenta',
      groups: [
        grupo('a', ['ana'], { supersededByGroupId: 'b' }), grupo('b', ['ana']),
        grupo('c', ['ana'], { supersededByGroupId: 'no-viene' }),
      ],
    });

    expect(foto('a').grupo!.supersededByGroupId).toBe('b');
    expect(foto('c').grupo!.supersededByGroupId).toBeUndefined();
  });
});
