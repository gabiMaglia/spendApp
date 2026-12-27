/** T-401 (QA-3): un elegido que se borró no ocupa lugar en el tope de miembros. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

import NewGroupScreen from '@/app/groups/new';
import { useAuthStore } from '@/src/store/authStore';
import { useUserStore } from '@/src/store/userStore';
import { useGroupStore } from '@/src/store/groupStore';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), push: jest.fn() } }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), deviceId: () => 'd', startRelay: jest.fn(),
  announceGroupToContacts: jest.fn(),
}));
// El tope real son 100: se achica a 2 para no dibujar cien contactos.
jest.mock('@/src/sync/nucleo/topes', () => ({
  ...jest.requireActual('@/src/sync/nucleo/topes'),
  admiteUnMiembroMas: (ids: string[]) => ids.length < 2,
}));

const usuario = (id: string, name: string) =>
  ({ id, name, email: `${id}@t.com`, authProvider: 'google', isDeleted: false, createdAt: 1, updatedAt: 1 }) as any;

it('con el grupo lleno, borrado un elegido se puede sumar otro', () => {
  const alerta = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  useAuthStore.setState({ currentUser: usuario('ana', 'Ana') });
  useUserStore.setState({ users: [usuario('ana', 'Ana'), usuario('beto', 'Beto'), usuario('caro', 'Caro')] });
  useGroupStore.setState({ groups: [] });
  const s = render(<NewGroupScreen />);
  fireEvent.changeText(s.getByPlaceholderText('groups.name_placeholder'), 'Viaje');
  fireEvent.press(s.getByText('Beto'));
  act(() => { useUserStore.getState().removeUser('beto'); });
  fireEvent.press(s.getByText('Caro'));
  expect(alerta).not.toHaveBeenCalled();
  fireEvent.press(s.getByText('common.create'));
  expect(useGroupStore.getState().groups[0]!.memberIds.sort()).toEqual(['ana', 'caro']);
});
