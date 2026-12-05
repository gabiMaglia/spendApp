/** T-299 · los topics que se declaran al servidor: sólo los de grupos vivos con clave. */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

import { topicsDeMisGrupos } from '../topicsDeGrupos';
import { deriveTopic } from '@/src/sync/nucleo/envelopeCrypto';
import { groupKeyBytes, useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useAuthStore } from '@/src/store/authStore';
import { createSecureStorage } from '@/src/utils/secureStorage';
import type { Group, User } from '@/src/types/models';

const ME = 'ua';
function grupo(id: string, extra: Partial<Group> = {}, conClave = true): void {
  useGroupStore.setState(s => ({
    groups: [...s.groups, {
      id, name: id, memberIds: [ME], currency: 'ARS', createdAt: 0, createdById: ME,
      updatedAt: 1, isDeleted: false, ...extra,
    } as Group],
  }));
  if (conClave) useGroupKeyStore.getState().ensureKey(id);
}

beforeEach(() => {
  createSecureStorage('groupkeys').clearAll();
  useAuthStore.setState({ currentUser: { id: ME } as User });
  useGroupStore.setState({ groups: [], isLoading: false });
  useGroupKeyStore.setState({ keys: [] });
});

describe('topicsDeMisGrupos', () => {
  it('deriva el topic de cada grupo con su clave y su época', async () => {
    grupo('g1');
    const esperado = await deriveTopic(groupKeyBytes('g1')!, useGroupKeyStore.getState().getKey('g1')!.epoch);
    const t = await topicsDeMisGrupos();
    expect(t).toEqual([esperado]);
    expect(t[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('deja afuera grupos borrados, sin clave o de los que ya no soy miembro', async () => {
    grupo('vivo');
    grupo('borrado', { isDeleted: true });
    grupo('sinClave', {}, false);
    grupo('ajeno', { memberIds: ['otro'] });
    expect(await topicsDeMisGrupos()).toHaveLength(1);
  });

  it('sin usuario no hay topics', async () => {
    grupo('g1');
    useAuthStore.setState({ currentUser: null });
    expect(await topicsDeMisGrupos()).toEqual([]);
  });
});
