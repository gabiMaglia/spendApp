import { act, renderHook } from '@testing-library/react-native';
import { useActivitySections } from '@/src/screens/activity/hooks/useActivitySections';
import type { ActivityKind } from '@/src/store/selectors';

/** T-375: «Hoy» no avanzaba al cambiar el día y la fila sí decía «ayer». */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));

const HORA = 3_600_000;
const feed = [{ kind: 'expense_added', groupName: 'g', expense: { id: 'e', date: new Date(2026, 2, 10, 23, 0).getTime() } }] as unknown as ActivityKind[];

beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date(2026, 2, 10, 23, 30)); });
afterEach(() => { jest.useRealTimers(); });

it('pasada la medianoche lo de hoy pasa a «ayer», y antes no repinta', () => {
  let renders = 0;
  const { result } = renderHook(() => { renders++; return useActivitySections(feed); });
  expect(result.current.sections.map(s => s.label)).toEqual(['activity.section_today']);
  const antes = renders;

  act(() => { jest.advanceTimersByTime(10 * 60_000); });
  expect(renders).toBe(antes);

  act(() => { jest.advanceTimersByTime(HORA); });
  expect(result.current.sections.map(s => s.label)).toEqual(['activity.section_yesterday']);
  expect(result.current.todayEvents.length).toBe(0);
});
