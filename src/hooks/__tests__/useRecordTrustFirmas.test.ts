import { renderHook } from '@testing-library/react-native';
import { useRecordTrust } from '@/src/hooks/useRecordTrust';
import { canonicalCore } from '@/src/sync/confianza/recordCore';
import { EXPENSE } from '@/src/test-utils/recordFixtures';

/** T-320: la firma canónica de un registro se calcula una vez, no en cada render. */

jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/confianza/trustCheck', () => ({ checkRecord: () => 'valida' }));
jest.mock('@/src/sync/confianza/recordCore', () => {
  const real = jest.requireActual('@/src/sync/confianza/recordCore');
  return { ...real, canonicalCore: jest.fn(real.canonicalCore) };
});

const firmas = canonicalCore as jest.Mock;

it('re-renderizar con los mismos registros no recalcula firmas; editar uno recalcula sólo ese', () => {
  const a = { ...EXPENSE, id: 'a' };
  const b = { ...EXPENSE, id: 'b' };
  const { rerender } = renderHook(({ r }: { r: never[] }) => useRecordTrust('expense', r), { initialProps: { r: [a, b] as never[] } });
  expect(firmas).toHaveBeenCalledTimes(2);

  rerender({ r: [a, b] as never[] });
  rerender({ r: [a, b] as never[] });
  expect(firmas).toHaveBeenCalledTimes(2);

  rerender({ r: [a, { ...b, amount: b.amount + 1 }] as never[] });
  expect(firmas).toHaveBeenCalledTimes(3);
});
