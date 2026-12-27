/** T-371: en un grupo archivado o ya traspasado no se suma gente ni se invita. */
import { Alert, Share } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';

import { useAltaDeMiembro } from '@/src/screens/groupDetail/hooks/useAltaDeMiembro';
import { useAccionesDeGrupo } from '@/src/screens/groupDetail/hooks/useAccionesDeGrupo';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useUserStore } from '@/src/store/userStore';
import type { Group, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() } }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), startRelay: jest.fn(), deviceId: () => 'dev', announceGroupToContacts: jest.fn(),
}));

const YO = { id: 'yo', name: 'Yo' } as User;
const grupo = (over: Partial<Group> = {}): Group => ({
  id: 'g1', name: 'Viaje', memberIds: ['yo'], miembros: { yo: { estado: 'in', at: 0 } }, currency: 'ARS',
  createdAt: 0, createdById: 'yo', updatedAt: 0, isDeleted: false, ...over,
});
const enStore = () => useGroupStore.getState().groups[0]!;

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
  useAuthStore.setState({ currentUser: YO });
  useUserStore.setState({ users: [YO] });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
  useGroupStore.setState({ groups: [grupo()] });
});
afterEach(() => { jest.restoreAllMocks(); });

type Alta = ReturnType<typeof useAltaDeMiembro>;
const alta = () => renderHook(() => useAltaDeMiembro(enStore(), () => {}, true)).result;
const acciones = () => renderHook(() => useAccionesDeGrupo({
  group: enStore(), currentUser: YO, allExpenses: [], allPayments: [], getUserName: (id: string) => id,
})).result;

describe.each([
  ['archivado', () => useArchiveStore.getState().setArchived('g1', true)],
  ['traspasado, sin el grupo nuevo todavía', () => useGroupStore.setState({ groups: [grupo({ supersededByGroupId: 'g2' })] })],
  ['lleno y archivado solo', () => useArchiveStore.getState().setArchived('g1', true, 'limit')],
] as const)('grupo %s', (_n, cerrar) => {
  it.each([
    ['un contacto', (h: Alta) => h.handleAddContact('ana')],
    ['una persona sin la app', (h: Alta) => { h.handleAddMemberSinApp('Beto'); }],
  ])('no suma %s y avisa', (_q, sumar) => {
    const hoja = alta();
    cerrar(); // con la hoja ya abierta
    act(() => { sumar(hoja.current); });
    expect(enStore().memberIds).toEqual(['yo']);
    expect(useUserStore.getState().users).toHaveLength(1);
    expect(Alert.alert).toHaveBeenCalledWith('groups.archived_readonly_title', 'groups.archived_readonly_hint');
  });

  it('no comparte invitación y avisa', async () => {
    cerrar();
    const menu = acciones();
    await act(() => menu.current.handleShareInvite());
    expect(Share.share).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith('groups.archived_readonly_title', 'groups.archived_readonly_hint');
  });
});

it('en un grupo abierto se suma y se invita como siempre', async () => {
  const hoja = alta();
  act(() => { hoja.current.handleAddContact('ana'); });
  const menu = acciones();
  await act(() => menu.current.handleShareInvite());
  expect(enStore().memberIds).toEqual(['yo', 'ana']);
  expect(Share.share).toHaveBeenCalledTimes(1);
});

describe('T-380: expulsar desde un grupo ya traspasado', () => {
  const conAna = (over: Partial<Group> = {}) => grupo({
    memberIds: ['yo', 'ana'], miembros: { yo: { estado: 'in', at: 0 }, ana: { estado: 'in', at: 0 } }, ...over,
  });
  const traspasar = () => useGroupStore.setState({ groups: [conAna({ supersededByGroupId: 'g2' })] });
  const confirmar = () => {
    const botones = jest.mocked(Alert.alert).mock.calls.at(-1)![2]!;
    act(() => { botones.find(b => b.style === 'destructive')!.onPress!(); });
  };
  beforeEach(() => useGroupStore.setState({ groups: [conAna()] }));

  it('al tocar: avisa que está cerrado y no pide confirmación', () => {
    traspasar();
    const menu = acciones();
    act(() => { menu.current.handleExpel('ana'); });
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('groups.archived_readonly_title', 'groups.archived_readonly_hint');
  });

  it('al confirmar: si el traspaso llegó con el aviso abierto, no expulsa', () => {
    const menu = acciones();
    act(() => { menu.current.handleExpel('ana'); });
    traspasar();
    confirmar();
    expect(enStore().memberIds).toEqual(['yo', 'ana']);
    expect(Alert.alert).toHaveBeenLastCalledWith('groups.archived_readonly_title', 'groups.archived_readonly_hint');
  });

  it('en un grupo abierto se expulsa como siempre', () => {
    const menu = acciones();
    act(() => { menu.current.handleExpel('ana'); });
    confirmar();
    expect(enStore().memberIds).toEqual(['yo']);
  });
});
