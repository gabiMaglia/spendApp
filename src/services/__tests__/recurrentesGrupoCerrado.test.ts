/**
 * T-362: el archivado es de cada teléfono. Frenar una recurrencia tiene que
 * poder hacerse en un grupo cerrado acá, o los demás siguen generando la cuota.
 */
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => null) }));
jest.mock('@/src/sync/motor/relayEngine', () => ({
  schedulePublish: jest.fn(), announceGroupToContacts: jest.fn(), startRelay: jest.fn(),
  deviceId: () => 'dev', reiniciarSyncPorCambioDeCuenta: jest.fn(), anunciarMiTarjeta: jest.fn(),
}));

import { Alert } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useAccionesDeRecurrente } from '@/src/screens/recurrentes/hooks/useAccionesDeRecurrente';
import { applyDueRecurring } from '@/src/store/session';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useGroupKeyStore } from '@/src/store/groupKeyStore';
import { useRecurringStore } from '@/src/store/recurringStore';
import { schedulePublish } from '@/src/sync/motor/relayEngine';
import { syncableGroupIds } from '@/src/sync/motor/agendaDePublicacion';
import { grupo, foto, usar, telefono, enviar, type Telefono } from '@/src/test-utils/dosTelefonos';
import type { RecurringExpense } from '@/src/types/models';

const d = (m: number, day: number) => Date.UTC(2026, m - 1, day, 12);

const plantilla = {
  id: 'r1', groupId: 'g-viejo', description: 'Alquiler', amount: 30000, currency: 'ARS',
  paidById: 'a', splitMode: 'equal', memberIds: ['a', 'b'], category: 'other',
  rule: { frequency: 'monthly', startDate: d(1, 10) }, lastMaterializedAt: d(1, 10),
  isActive: true, createdAt: d(1, 10), createdById: 'a', updatedAt: d(1, 10), isDeleted: false,
} as RecurringExpense;

const con = (id: string): Telefono => ({ ...telefono(id), groups: [grupo()], recurring: [plantilla] });
const cuotas = () => foto().expenses.filter(e => e.id.startsWith('rec_'));

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(d(1, 20));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (schedulePublish as jest.Mock).mockClear();
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

function enArchivado(accion: (h: ReturnType<typeof useAccionesDeRecurrente>) => void): Telefono {
  usar(con('a'));
  useArchiveStore.getState().setArchived('g-viejo', true);
  useGroupKeyStore.setState({ keys: [{ groupId: 'g-viejo', key: 'a'.repeat(64), epoch: 1 }] });
  const { result } = renderHook(() => useAccionesDeRecurrente());
  act(() => { accion(result.current); });
  return foto();
}

it.each([
  ['cancelar', (h: ReturnType<typeof useAccionesDeRecurrente>) => {
    h.cancelar(plantilla);
    const [, , botones] = (Alert.alert as jest.Mock).mock.calls.at(-1)!;
    botones[1].onPress();
  }],
  ['pausar', (h: ReturnType<typeof useAccionesDeRecurrente>) => { h.alternar(plantilla); }],
])('%s en un grupo archivado acá frena la cuota en el otro teléfono', (_n, accion) => {
  const a = enArchivado(accion);
  // Se publica igual: archivar no saca al grupo de lo sincronizable.
  expect(schedulePublish).toHaveBeenCalledWith('g-viejo');
  expect(syncableGroupIds()).toContain('g-viejo');

  enviar(a, con('b'));
  jest.setSystemTime(d(2, 15));
  applyDueRecurring(Date.now());
  expect(cuotas()).toEqual([]);
});

it('reanudar sigue cerrado', () => {
  usar({ ...con('a'), recurring: [{ ...plantilla, isActive: false }], archivedIds: ['g-viejo'] });
  const { result } = renderHook(() => useAccionesDeRecurrente());
  act(() => { result.current.alternar({ ...plantilla, isActive: false }); });
  expect(useRecurringStore.getState().recurring[0]!.isActive).toBe(false);
});
