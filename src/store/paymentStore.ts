import { conIdsDelGrupo } from '@/src/store/idsDelGrupo';
import { create } from 'zustand';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScopedLazy } from './userScope';
import { leerBlobArreglo } from './leerBlob';
import { mergeByIdLevels } from './mergeLevels';
import { siguienteUpdatedAt } from './relojDelMerge';
import { signOnCreate, signOnEdit } from '@/src/sync/confianza/signOnWrite';
import { schedulePublish } from '@/src/store/publicarGrupo';
import { migratePaymentAmounts } from './moneyMigration';
import type { Payment } from '@/src/types/models';
import { syncedNow } from '@/src/utils/syncedClock';
import { recordError } from '@/src/services/errorLog';

const storage = createSecureStorage('payments');
const KEY = 'data_v1';
// Guard de idempotencia de la conversión float→entero de montos (ADR-002 §6).
const MONEY_MIGRATION_KEY = 'money_int_v1_done';

interface PaymentStoreState {
  payments: Payment[];
  isLoading: boolean;
  addPayment: (payment: Payment) => void;
  /** Varios de una vez: se guardan todos en una sola escritura, o ninguno. */
  addPayments: (nuevos: Payment[]) => void;
  /** `false` = la edición NO se guardó (T-152 · D2). Ver `expenseStore.updateExpense`. */
  updatePayment: (id: string, patch: Partial<Payment>) => boolean;
  mergePayments: (incoming: Payment[], now?: number) => void;
  hydrate: () => void;
}

function persist(payments: Payment[]) {
  writeScopedLazy(storage, KEY, () => JSON.stringify(payments));
}

export const usePaymentStore = create<PaymentStoreState>((set, get) => ({
  payments: [],
  isLoading: true,

  // Saldar una deuda tiene que verse del otro lado igual que un gasto: si no,
  // el que pagó ve su saldo en cero y el otro le sigue reclamando.
  addPayment: (payment) => get().addPayments([payment]),

  addPayments: (entrantes) => {
    const nuevos = entrantes.map(p => signOnCreate('payment', conIdsDelGrupo(p, p.groupId)));
    const payments = [...get().payments, ...nuevos];
    persist(payments);
    set({ payments });

    for (const groupId of new Set(nuevos.map(p => p.groupId))) {
      if (groupId) schedulePublish(groupId);
    }
  },

  updatePayment: (id, patch) => {
    const actual = get().payments.find(p => p.id === id);
    if (!actual) return true;

    const ahora = syncedNow();
    const firmado = signOnEdit('payment', actual, {
      ...actual, ...patch, updatedAt: siguienteUpdatedAt(actual.updatedAt, ahora),
    });
    if (firmado === null) {
      recordError({
        message: 'signOnEdit bloqueado: no se pudo re-firmar una edición propia de un pago ya firmado',
        fatal: false,
      });
      return false;
    }

    const payments = get().payments.map(p => (p.id === id ? firmado : p));
    persist(payments);
    set({ payments });

    if (firmado.groupId) schedulePublish(firmado.groupId);
    return true;
  },

  // Merge por niveles (T-041 · S7) con tope de reloj (T-144). Ver comentario
  // equivalente en `expenseStore.mergeExpenses`.
  mergePayments: (incoming, now = syncedNow()) => {
    const merged = mergeByIdLevels('payment', get().payments, incoming, now);
    persist(merged);
    set({ payments: merged });
  },

  hydrate: () => {
    const raw = readScoped(storage, KEY);
    // Un dato corrupto NO puede tirar acá: hydrate corre en el arranque de la app
    // (app/_layout.tsx) y una excepción deja isLoading en true para siempre,
    // trabando la pantalla de carga sin salida. Ya pasó con la sesión (T-020);
    // estos stores habían quedado sin la misma protección.
    let payments: Payment[] = leerBlobArreglo<Payment>(storage, KEY, raw);

    // Conversión one-shot de datos existentes (float → entero, ADR-002 §6).
    if (!storage.getBoolean(MONEY_MIGRATION_KEY)) {
      payments = migratePaymentAmounts(payments);
      persist(payments);
      storage.set(MONEY_MIGRATION_KEY, true);
    }

    set({ payments, isLoading: false });
  },
}));
