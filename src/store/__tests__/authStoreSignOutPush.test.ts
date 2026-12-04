/** T-299 · el logout da de baja el push ANTES de soltar al usuario y la sesión del buzón. */
let mockUsuarioAlLlamar: string | null | undefined = 'sin-medir';
jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { signOut: async () => ({ error: null }) } }),
}));
jest.mock('@/src/services/push/bajaDePush', () => ({
  bajarPushEnLaColaDeSesion: jest.fn(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mockUsuarioAlLlamar = require('../authStore').useAuthStore.getState().currentUser?.id ?? null;
    return Promise.resolve();
  }),
}));

import { useAuthStore } from '../authStore';
import { bajarPushEnLaColaDeSesion } from '@/src/services/push/bajaDePush';
import type { User } from '@/src/types/models';

const U = { id: 'u1', name: 'A', email: 'a@x.com', authProvider: 'google', createdAt: 1, updatedAt: 1, isDeleted: false } as User;

beforeEach(() => {
  mockUsuarioAlLlamar = 'sin-medir';
  (bajarPushEnLaColaDeSesion as jest.Mock).mockClear();
  useAuthStore.setState({ currentUser: U });
});

it('signOut encola la baja con el usuario TODAVÍA puesto, y recién después lo suelta', () => {
  useAuthStore.getState().signOut();
  expect(bajarPushEnLaColaDeSesion).toHaveBeenCalledTimes(1);
  expect(mockUsuarioAlLlamar).toBe('u1');
  expect(useAuthStore.getState().currentUser).toBeNull();
});

it('si la baja tira, el logout sigue', () => {
  (bajarPushEnLaColaDeSesion as jest.Mock).mockImplementationOnce(() => { throw new Error('x'); });
  expect(() => useAuthStore.getState().signOut()).not.toThrow();
  expect(useAuthStore.getState().currentUser).toBeNull();
});
