import { buildBackup, parseBackup, importBackup } from '../backup';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';

/** T-348: un archivo roto se rechaza ENTERO, antes de reemplazar un solo dato. */

jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(),
  anunciarMiTarjeta: jest.fn(),
}));

const LISTAS = ['groups', 'expenses', 'payments', 'users', 'personalEntries', 'recurring', 'comments'];
const archivo = (cambios: object) => JSON.stringify({ ...buildBackup(), ...cambios });

beforeEach(() => {
  useGroupStore.setState({ groups: [{ id: 'mio', memberIds: [], miembros: {} } as never] });
  useExpenseStore.setState({ expenses: [{ id: 'mio' } as never] });
});

describe('parseBackup rechaza un archivo roto antes de tocar nada', () => {
  it.each(['recurring', 'comments'])('%s que no es una lista', campo => {
    for (const valor of [{}, 'x', 3]) {
      expect(() => importBackup(archivo({ [campo]: valor }))).toThrow('backup.error_invalid_format');
    }
    expect(useGroupStore.getState().groups.map(g => g.id)).toEqual(['mio']);
    expect(useExpenseStore.getState().expenses.map(e => e.id)).toEqual(['mio']);
  });

  it.each(LISTAS)('%s con un elemento que no es un registro', campo => {
    expect(() => importBackup(archivo({ [campo]: [null] }))).toThrow('backup.error_invalid_format');
    expect(useGroupStore.getState().groups.map(g => g.id)).toEqual(['mio']);
    expect(useExpenseStore.getState().expenses.map(e => e.id)).toEqual(['mio']);
  });
});

describe('respaldos viejos legítimos', () => {
  it.each([[1, undefined], [2, null]])('v%i sin recurrentes ni comentarios se acepta', (version, valor) => {
    const viejo = archivo({ version, recurring: valor, comments: valor });
    expect(() => parseBackup(viejo)).not.toThrow();
  });
});
