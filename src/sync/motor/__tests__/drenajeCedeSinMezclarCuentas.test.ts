/** T-320: el hilo cedido entre lotes no deja aplicar en otra cuenta. */
jest.mock('@/src/sync/nucleo/cederHilo', () => ({ cederHilo: jest.fn(async () => {}) }));
jest.mock('@/src/sync/adaptadores/hushsplit/prepararAplicacion', () => ({ crearPreparador: jest.fn() }));
jest.mock('@/src/sync/adaptadores/supabase/relay', () => {
  const buzones: { seq: number; payload: string; sender: string; ckey?: string }[] = [];
  return {
    isRelayConfigured: () => true,
    subscribeTopic: () => () => {},
    sendEnvelope: async (_t: string, payload: string, sender: string, _c = false, ckey?: string) => {
      buzones.push({ seq: buzones.length + 1, payload, sender, ckey });
      return { ok: true, seq: buzones.length };
    },
    fetchSince: async () => ({ ok: true, envelopes: buzones, cursor: buzones.length }),
    deleteMyEnvelopes: async () => ({ ok: true }),
  };
});
jest.mock('@/src/sync/confianza/authorHealth', () => ({
  observeAuthor: jest.fn(async () => 'ok'), RECHAZAR_AUTORES_NO_VERIFICADOS: false,
}));
jest.mock('@/src/sync/confianza/authorKeys', () => ({
  ...jest.requireActual('@/src/sync/confianza/authorKeys'), refreshPendingAuthors: jest.fn(async () => {}),
}));

import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { publishToGroup, drainGroup } from '../relaySync';
import { crearPreparador } from '@/src/sync/adaptadores/hushsplit/prepararAplicacion';
import { applyBackup, buildBackup } from '@/src/services/backup';
import { drainNow } from '../agendaDeDrenaje';
import { readCursor } from '../cursor';
import { limpiarPendienteDeDrenaje } from '../pendingDrain';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { fromHex } from '@/src/sync/nucleo/hexBytes';

const crear = crearPreparador as jest.Mock;

beforeEach(async () => {
  useAuthStore.setState({ currentUser: { id: 'u1', name: 'Uno' } as never });
  crear.mockReset();
  useGroupKeyStore.setState({ keys: [] });
  useGroupKeyStore.getState().ensureKey('G');
  useGroupStore.setState({ groups: [{
    id: 'G', name: 'G', memberIds: ['u1'], currency: 'USD', miembros: { u1: { estado: 'in', at: 1 } },
    createdAt: 1, createdById: 'u1', updatedAt: 1, isDeleted: false,
  }] as never });
  useExpenseStore.setState({ expenses: [{
    id: 'e1', groupId: 'G', description: 'x', amount: 10, currency: 'USD', paidById: 'u1',
    splits: [{ userId: 'u1', amount: 10 }], splitMode: 'equal', category: 'other', date: 1,
    createdAt: 1, createdById: 'u1', updatedAt: 1, isDeleted: false,
  }] as never });
  // Restaurar en un caso anterior deja el grupo «sin leer», y así no publica.
  limpiarPendienteDeDrenaje('G');
  expect(await publishToGroup('G', 'u1', 'device1')).toMatchObject({ ok: true });
  useExpenseStore.setState({ expenses: [] });
});

const mientrasPrepara = (hacer: () => void) => crear.mockImplementation(() => async () => { hacer(); });

it.each([
  ['la cuenta', () => useAuthStore.setState({ currentUser: { id: 'otra', name: 'Otra' } as never })],
  ['la clave', () => useGroupKeyStore.setState({ keys: [{ groupId: 'G', key: 'ab'.repeat(32), epoch: 2 }] as never })],
  ['los datos, por una restauración', () => applyBackup(buildBackup())],
])('si mientras se prepara cambia %s, no aplica lo preparado', async (_q, cambiar) => {
  mientrasPrepara(cambiar);

  const r = await drainGroup('G', 'u1', 'device2', 0);

  expect(r).toEqual({ ok: false, reason: 'key_changed' });
  expect(useExpenseStore.getState().expenses).toEqual([]);
});

it('con la cuenta cambiada tampoco mueve el cursor', async () => {
  const { key, epoch } = useGroupKeyStore.getState().getKey('G')!;
  const topic = await deriveTopic(fromHex(key), epoch);
  mientrasPrepara(() => useAuthStore.setState({ currentUser: { id: 'otra', name: 'Otra' } as never }));

  await drainNow('G');

  expect(crear).toHaveBeenCalled();
  expect(readCursor(topic)).toBe(0);
  useAuthStore.setState({ currentUser: { id: 'u1', name: 'Uno' } as never });
  expect(readCursor(topic)).toBe(0);
});

it('sin cambios, aplica y mueve el cursor', async () => {
  const { key, epoch } = useGroupKeyStore.getState().getKey('G')!;
  const topic = await deriveTopic(fromHex(key), epoch);
  mientrasPrepara(() => {});

  await drainNow('G');

  expect(useExpenseStore.getState().expenses.map(e => e.id)).toEqual(['e1']);
  expect(readCursor(topic)).toBeGreaterThan(0);
});
