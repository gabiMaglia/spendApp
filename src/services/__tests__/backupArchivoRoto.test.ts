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

describe('parseBackup valida también lo demás que se restaura', () => {
  it.each([
    ['groupKeys no lista', { groupKeys: {} }],
    ['groupKeys con null', { groupKeys: [null] }],
    ['archived no objeto', { archived: 'x' }],
    ['archived.ids no lista', { archived: { ids: {}, reasons: {} } }],
    ['archived.reasons no objeto', { archived: { ids: [], reasons: [] } }],
    ['contacts no objeto', { contacts: 3 }],
    ['contacts.peers no objeto', { contacts: { secret: null, peers: null, cardSent: {} } }],
    ['un peer que no es registro', { contacts: { secret: null, peers: { a: null }, cardSent: {} } }],
    ['contacts.cardSent no objeto', { contacts: { secret: null, peers: {}, cardSent: 'x' } }],
    ['contacts.secret no texto', { contacts: { secret: 4, peers: {}, cardSent: {} } }],
    ['aliases no lista', { aliases: {} }],
    ['aliases con algo que no es texto', { aliases: [null] }],
    ['settings no objeto', { settings: [] }],
  ])('rechaza %s', (_nombre, cambios) => {
    expect(() => importBackup(archivo(cambios))).toThrow('backup.error_invalid_format');
    expect(useGroupStore.getState().groups.map(g => g.id)).toEqual(['mio']);
  });

  it('acepta la forma que exportan 1.0.7 y 1.0.9', () => {
    const real = archivo({
      version: 3,
      groupKeys: [{ groupId: 'g', key: 'ab', epoch: 1 }],
      archived: { ids: ['g'], reasons: { g: 'manual' } },
      bloqueados: [],
      settings: { displayCurrency: 'ARS', language: 'auto', skin: 'aero', notifExpenses: true },
      contacts: { secret: null, peers: { u: { secret: 's' } }, cardSent: { u: 'h' } },
      aliases: ['viejo'],
    });
    expect(() => parseBackup(real)).not.toThrow();
    expect(() => parseBackup(archivo(Object.fromEntries(
      ['groupKeys', 'archived', 'settings', 'contacts', 'aliases'].map(k => [k, null]),
    )))).not.toThrow();
  });
});

describe('respaldos viejos legítimos', () => {
  it.each([[1, undefined], [2, null]])('v%i sin recurrentes ni comentarios se acepta', (version, valor) => {
    const viejo = archivo({ version, recurring: valor, comments: valor });
    expect(() => parseBackup(viejo)).not.toThrow();
  });
});
