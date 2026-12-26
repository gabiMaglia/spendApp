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

const crear = crearPreparador as jest.Mock;

beforeEach(async () => {
  useAuthStore.setState({ currentUser: { id: 'u1', name: 'Uno' } as never });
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
  await publishToGroup('G', 'u1', 'device1');
  useExpenseStore.setState({ expenses: [] });
});

it('si la cuenta cambia mientras se prepara, no aplica y no mueve el cursor', async () => {
  crear.mockImplementation(() => async () => {
    useAuthStore.setState({ currentUser: { id: 'otra', name: 'Otra' } as never });
  });

  const r = await drainGroup('G', 'u1', 'device2', 0);

  expect(r.ok).toBe(false);
  expect(useExpenseStore.getState().expenses).toEqual([]);
});
