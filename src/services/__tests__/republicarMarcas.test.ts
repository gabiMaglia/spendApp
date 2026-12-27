/** T-383: cuándo se vuelve a publicar la marca de un traspaso de la 1.0.9. */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/store/publicarGrupo', () => ({
  ...jest.requireActual('@/src/store/publicarGrupo'), schedulePublish: jest.fn(),
}));

import { schedulePublish } from '@/src/store/publicarGrupo';
import { applyBackup, buildBackup, type BackupFile } from '@/src/services/backup';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useGroupStore } from '@/src/store/groupStore';
import { grupo } from '@/src/test-utils/dosTelefonos';
import type { User } from '@/src/types/models';

const marcas = () => (schedulePublish as jest.Mock).mock.calls
  .filter(([id, , op]) => id === 'g-viejo' && op?.silenciosa).length;

let respaldo: BackupFile;
beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: 'a', name: 'a' } as User });
  useGroupStore.setState({ groups: [grupo({ supersededByGroupId: 'g-nuevo' }), grupo({ id: 'g-nuevo' })] });
  useGroupKeyStore.getState().ensureKey('g-viejo');
  useArchiveStore.getState().setArchived('g-viejo', true, 'limit');
  respaldo = buildBackup();
  (schedulePublish as jest.Mock).mockClear();
});

it('el respaldo de otra persona no publica nada', () => {
  applyBackup({ ...respaldo, ownerId: 'otra' });
  expect(marcas()).toBe(0);
});

it('el propio la publica una sola vez, aunque se restaure de nuevo', () => {
  applyBackup(respaldo);
  const primera = marcas();
  applyBackup(respaldo);
  expect([primera, marcas()]).toEqual([1, 1]);
});
