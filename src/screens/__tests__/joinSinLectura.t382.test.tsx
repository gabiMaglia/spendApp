/** T-382 (O-2): si la lectura del grupo falla, la pantalla no dice «te uniste». */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import JoinGroupScreen from '@/app/groups/join';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  router: { canGoBack: () => true, back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({
    g: '11111111-1111-4111-8111-111111111111', t: 'ab'.repeat(32), e: String(Date.now() + 3_600_000), n: 'Asado',
  }),
}));
const mockEntrega = jest.fn(async () => ['11111111-1111-4111-8111-111111111111']);
jest.mock('@/src/sync/invitaciones/inviteEngine', () => ({
  publishClaim: async () => true,
  processInvite: () => mockEntrega(),
}));
const mockLeer = jest.fn(async () => 0);
jest.mock('@/src/sync/motor/relayEngine', () => ({
  deviceId: () => 'd', startRelay: async () => {}, drainNow: () => mockLeer(),
}));

beforeEach(() => {
  jest.useFakeTimers();
  useGroupStore.setState({ groups: [] });
  useAuthStore.setState({
    currentUser: { id: 'u-1', name: 'Beto', email: 'b@t.com', authProvider: 'google', createdAt: 0, updatedAt: 0, isDeleted: false },
  });
});
afterEach(() => jest.useRealTimers());

it('con la lectura caída sigue esperando en vez de decir que entró', async () => {
  render(<JoinGroupScreen />);
  fireEvent.press(screen.getByText('join.accept'));
  for (let i = 0; i < 12; i++) await act(async () => { await jest.advanceTimersByTimeAsync(3_000); });
  await waitFor(() => expect(mockLeer).toHaveBeenCalled());
  expect(screen.queryByText('join.joined_title')).toBeNull();
  expect(screen.getByText('join.pending_title')).toBeTruthy();
});
