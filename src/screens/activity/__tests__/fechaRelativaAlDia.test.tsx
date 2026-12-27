import React from 'react';
import { AppState } from 'react-native';
import { act, render, renderHook } from '@testing-library/react-native';
import i18n from '@/src/i18n';
import { EventRow } from '@/src/screens/activity/components/EventRow';
import { useFechaRelativa } from '@/src/screens/activity/hooks/useFechaRelativa';
import type { ActivityKind } from '@/src/store/selectors';

/** T-375: «ahora» y «hace 5 min» quedaban congelados en la pestaña Actividad. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const MINUTO = 60_000;
const AHORA = new Date('2026-03-10T12:00:00Z').getTime();
let volver: ((estado: string) => void)[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(AHORA);
  volver = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, f: any) => {
    volver.push(f);
    return { remove: () => { volver = volver.filter(x => x !== f); } } as never;
  });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

const gasto = () => ({
  kind: 'expense_added', groupName: 'Viaje',
  expense: { id: 'e', description: 'Asado', amount: 100, currency: 'ARS', paidById: 'beto', splits: [], date: AHORA },
}) as unknown as ActivityKind;

const hace = (min: number) => i18n.t('activity.time_minutes', { count: min });

it('la fila avanza sola con el paso de los minutos', () => {
  const r = render(
    <EventRow event={gasto()} trust={'verificado' as never} currentUserId="ana"
      getUserName={() => 'Beto'} onRestore={() => {}} />,
  );
  expect(r.getByText(i18n.t('activity.time_now'), { exact: false })).toBeTruthy();
  act(() => { jest.advanceTimersByTime(5 * MINUTO); });
  expect(r.queryByText(hace(5), { exact: false }) !== null).toBe(true);
});

it('al volver del segundo plano se pone al día sin esperar el minuto', () => {
  const { result } = renderHook(() => useFechaRelativa(AHORA));
  jest.setSystemTime(AHORA + 20 * MINUTO);
  act(() => { volver.forEach(f => f('active')); });
  expect(result.current).toBe(hace(20));
});

it('sólo repinta cuando el texto cambia, y sin suscriptores no queda reloj', () => {
  let renders = 0;
  const h = renderHook(() => { renders++; return useFechaRelativa(AHORA - 3 * 60 * MINUTO); });
  const antes = renders;
  act(() => { jest.advanceTimersByTime(10 * MINUTO); });
  expect(renders).toBe(antes);
  h.unmount();
  expect(volver.length).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});
