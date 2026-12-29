/**
 * T-415 y T-427: lo que un archivo (sin firma) puede decir de mí, y lo que uno
 * ajeno no toca. Stores reales; el motor, mockeado.
 */
import { buildBackup, applyBackup, type BackupFile } from '@/src/services/backup';
import { identidadesQueSuma } from '@/src/services/backupConservados';
import { mergeAccounts } from '@/src/store/accountLink';
import { aliasPersistidos, recargarAlias } from '@/src/store/identityAlias';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import {
  YO, persona, grupo, gasto, plantilla, sembrar, foto, exportar, restaurar, deudas, prepararTelefono,
} from '@/src/test-utils/restaurarRespaldo';

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
  announceGroupToContacts: jest.fn(async () => {}),
}));

beforeEach(prepararTelefono);

const importar = (over: Partial<BackupFile>) => applyBackup({ ...buildBackup(), ...over });

describe('un respaldo «propio» que dice que otra persona soy yo', () => {
  it('mi respaldo real la saca, aunque queden grupos conservados', async () => {
    await sembrar('mio');
    const real = exportar();
    const antes = deudas('mio');
    await sembrar('posterior'); // no está en el archivo: se conserva
    importar({ aliases: ['ana'] });
    expect(aliasPersistidos()).toEqual(['ana']);

    restaurar(real);

    expect(aliasPersistidos()).toEqual([]);
    expect(deudas('mio')).toEqual(antes);
    expect(deudas('posterior')).toEqual(['ana>yo:900']);
  });

  it('también después de reabrir la app, y si se importó dos veces', async () => {
    const real = exportar();
    importar({ aliases: ['ana'] });
    importar({ aliases: ['ana'] });
    recargarAlias();

    restaurar(real);

    expect(aliasPersistidos()).toEqual([]);
  });

  it('las cuentas que enlacé en este teléfono no se pierden con un respaldo anterior', () => {
    const anterior = exportar();
    mergeAccounts('mi-invitado', YO);
    recargarAlias();

    restaurar(anterior);

    expect(aliasPersistidos()).toEqual(['mi-invitado']);
  });

  it('una que vino de un archivo y después enlacé acá queda como enlazada', () => {
    const anterior = exportar();
    importar({ aliases: ['mi-invitado'] });
    mergeAccounts('mi-invitado', YO);
    recargarAlias();

    restaurar(anterior);

    expect(aliasPersistidos()).toEqual(['mi-invitado']);
  });

  it('al enlazar un invitado que había importado una falsa, sigue siendo de un archivo', () => {
    const { useAuthStore } = jest.requireActual<typeof import('@/src/store/authStore')>('@/src/store/authStore');
    const anterior = exportar();
    useAuthStore.setState({ currentUser: persona('mi-invitado') });
    recargarAlias();
    importar({ aliases: ['ana'] });
    useAuthStore.setState({ currentUser: persona(YO) });
    mergeAccounts('mi-invitado', YO);
    recargarAlias();
    expect(aliasPersistidos().sort()).toEqual(['ana', 'mi-invitado']);

    restaurar(anterior);

    expect(aliasPersistidos()).toEqual(['mi-invitado']);
  });

  it('un teléfono nuevo recibe del respaldo las identidades que tenía', () => {
    importar({ aliases: ['mi-invitado', YO] });
    expect(aliasPersistidos()).toEqual(['mi-invitado']);
  });
});

describe('antes de importar se sabe a quién suma el archivo', () => {
  it('la nombra como la conoce este teléfono, no como dice el archivo', () => {
    const b = { ...buildBackup(), aliases: ['ana'], users: [persona('ana', 'Mi otra cuenta')] };
    expect(identidadesQueSuma(b)).toEqual(['Ana']);
  });

  it('si acá no se la conoce, con el nombre del archivo; sin ninguno, con su id', () => {
    const b = { ...buildBackup(), aliases: ['x', 'z'], users: [persona('x', 'Invitado')] };
    expect(identidadesQueSuma(b)).toEqual(['Invitado', 'z']);
  });

  it('nada que decir si ya son mías, si no trae ninguna o si el archivo es ajeno', () => {
    mergeAccounts('mi-invitado', YO);
    recargarAlias();
    expect(identidadesQueSuma({ ...buildBackup(), aliases: ['mi-invitado', YO] })).toEqual([]);
    expect(identidadesQueSuma({ ...buildBackup(), aliases: undefined })).toEqual([]);
    expect(identidadesQueSuma({ ...buildBackup(), ownerId: 'otra', aliases: ['ana'] })).toEqual([]);
  });
});

describe.each([['de otra cuenta', 'otra-cuenta'], ['que no dice de quién es', undefined]])('un respaldo %s', (_n, ownerId) => {
  const movimiento = (id: string) =>
    ({ id, description: id, amount: 5, currency: 'ARS', type: 'expense', category: 'other', date: 1, createdAt: 1, updatedAt: 1, isDeleted: false }) as never;

  it('no toca mis gastos personales, mi presupuesto ni mis recurrentes personales', async () => {
    usePersonalStore.getState().mergeEntries([movimiento('mio')]);
    usePersonalStore.getState().setBudget({ currency: 'USD', monthlyAmount: 700, includeOwedToMe: true });
    useRecurringStore.getState().mergeRecurring([plantilla('mi-alquiler', '')]);
    useExpenseStore.getState().mergeExpenses([gasto('mio-suelto', '')]);

    importar({
      ownerId, personalEntries: [movimiento('ajeno')],
      personalBudget: { currency: 'ARS', monthlyAmount: 1, includeOwedToMe: false },
      recurring: [plantilla('su-alquiler', '')], expenses: [gasto('suyo-suelto', '')],
    });

    const { entries, budget } = usePersonalStore.getState();
    expect(entries.map(e => e.id)).toEqual(['mio']);
    expect(budget).toMatchObject({ currency: 'USD', monthlyAmount: 700, includeOwedToMe: true });
    expect(useRecurringStore.getState().recurring.map(r => r.id)).toEqual(['mi-alquiler']);
    expect(useExpenseStore.getState().expenses.map(e => e.id)).toEqual(['mio-suelto']);
  });

  it('suma sus grupos y no toca los míos, tampoco con una marca de traspaso', async () => {
    await sembrar('mio');
    await sembrar('posterior');
    const antes = [foto('mio'), foto('posterior')];

    importar({
      ownerId,
      groups: [grupo('mio', undefined, { supersededByGroupId: 'posterior', updatedAt: 99 }), grupo('nuevo')],
      expenses: [gasto('colado', 'mio'), gasto('nuevo-e', 'nuevo')],
    });

    expect([foto('mio'), foto('posterior')]).toEqual(antes);
    expect(foto('nuevo').gastos.map(e => e.id)).toEqual(['nuevo-e']);
  });
});
