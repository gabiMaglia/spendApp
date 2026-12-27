import { act, renderHook } from '@testing-library/react-native';
import { useRecurrentes } from '@/src/screens/recurrentes/hooks/useRecurrentes';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import type { Group, RecurringExpense, User } from '@/src/types/models';

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: 'yo', name: 'Yo' } as User });
  useArchiveStore.setState({ archivedIds: [], reasons: {} });
  useGroupStore.setState({
    groups: [{ id: 'g1', name: 'Casa', memberIds: ['yo'], isDeleted: false } as Group],
  });
  useRecurringStore.setState({
    recurring: [{ id: 'r1', groupId: 'g1', rule: { startDate: 0 }, isDeleted: false } as unknown as RecurringExpense],
  });
});

it('T-362: el grupo se archiva con la lista abierta y la plantilla lo refleja', () => {
  const { result } = renderHook(() => useRecurrentes());
  expect(result.current.map(r => r.archivado)).toEqual([false]);
  act(() => { useArchiveStore.getState().setArchived('g1', true); });
  expect(result.current.map(r => r.archivado)).toEqual([true]);
});
