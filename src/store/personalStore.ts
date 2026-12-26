import { create } from 'zustand';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScopedLazy } from './userScope';
import { leerBlobArreglo } from './leerBlob';
import { mergePersonalPure } from './mergePersonalPure';
import { migratePersonalBudgetAmount, migratePersonalEntryAmounts } from './moneyMigration';
import type { PersonalEntry, PersonalBudget } from '@/src/types/models';
import { syncedNow } from '@/src/utils/syncedClock';
import { isEditable } from '@/src/algorithms/entryOrigin';

const storage = createSecureStorage('personal');
const ENTRIES_KEY   = 'entries_v1';
const BUDGET_KEY    = 'budget_v1';
const LAST_SEEN_KEY = 'lastSeen_v1';
// Guard de idempotencia de la conversión float→entero de montos (ADR-002 §6).
// Cubre tanto `entries[].amount` como `budget.monthlyAmount`.
const MONEY_MIGRATION_KEY = 'money_int_v1_done';

export const DEFAULT_BUDGET: PersonalBudget = {
  currency:        'ARS',
  monthlyAmount:   0,
  includeOwedToMe: false,
};

/** Lo que el usuario puede cambiar de una entrada: no `id`, `kind` ni `createdAt`. */
export type EntryChanges = Partial<Pick<PersonalEntry, 'description' | 'amount' | 'currency' | 'category' | 'date'>>;

interface PersonalStoreState {
  entries:        PersonalEntry[];
  budget:         PersonalBudget;
  lastSeenMonth:  string;
  addEntry:               (entry: PersonalEntry) => void;
  /** Edita una entrada MANUAL; las derivadas no se tocan (ADR-006 d4). */
  updateEntry:            (id: string, cambios: EntryChanges) => void;
  removeEntry:            (id: string) => void;
  setBudget:              (budget: PersonalBudget) => void;
  setLastSeenMonth:       (month: string) => void;
  mergeEntries:           (incoming: PersonalEntry[], now?: number) => void;
  hydrate:                () => void;
}

function persistEntries(entries: PersonalEntry[]) {
  writeScopedLazy(storage, ENTRIES_KEY, () => JSON.stringify(entries));
}
function persistBudget(budget: PersonalBudget) {
  writeScopedLazy(storage, BUDGET_KEY, () => JSON.stringify(budget));
}
function persistLastSeen(month: string) {
  writeScopedLazy(storage, LAST_SEEN_KEY, () => month);
}

/** "YYYY-MM" del timestamp dado, en hora local. */
export function toMonthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** "YYYY-MM" del mes actual. */
export function currentMonthKey(): string {
  return toMonthKey(Date.now());
}

export const usePersonalStore = create<PersonalStoreState>((set, get) => ({
  entries:       [],
  budget:        DEFAULT_BUDGET,
  lastSeenMonth: currentMonthKey(),

  addEntry: (entry) => {
    const entries = [...get().entries, entry];
    persistEntries(entries);
    set({ entries });
  },

  // Sube `updatedAt` con el reloj sincronizado para que el LWW de
  // `mergeEntries` haga ganar la edición sobre la copia vieja de otro dispositivo.
  updateEntry: (id, cambios) => {
    const entries = get().entries.map(e =>
      e.id === id && isEditable(e) ? { ...e, ...cambios, updatedAt: syncedNow() } : e,
    );
    persistEntries(entries);
    set({ entries });
  },

  removeEntry: (id) => {
    const entries = get().entries.map(e =>
      e.id === id ? { ...e, isDeleted: true, updatedAt: syncedNow() } : e,
    );
    persistEntries(entries);
    set({ entries });
  },

  setBudget: (budget) => {
    persistBudget(budget);
    set({ budget });
  },

  setLastSeenMonth: (month) => {
    persistLastSeen(month);
    set({ lastSeenMonth: month });
  },

  // LWW merge por updatedAt, con tope de reloj (T-171). Mismo patrón que
  // expenseStore.mergeExpenses: `now` se inyecta con default `syncedNow()`
  // ACÁ, no dentro de `mergePersonalPure` (esa función es pura).
  mergeEntries: (incoming, now = syncedNow()) => {
    const merged = mergePersonalPure(get().entries, incoming, now);
    persistEntries(merged);
    set({ entries: merged });
  },

  hydrate: () => {
    const rawEntries  = readScoped(storage, ENTRIES_KEY);
    const rawBudget   = readScoped(storage, BUDGET_KEY);
    const rawLastSeen = readScoped(storage, LAST_SEEN_KEY);
    // Un dato corrupto NO puede tirar acá: hydrate corre en el arranque de la app
    // (app/_layout.tsx) y una excepción deja isLoading en true para siempre,
    // trabando la pantalla de carga sin salida. Ya pasó con la sesión (T-020);
    // estos stores habían quedado sin la misma protección.
    let entries: PersonalEntry[] = leerBlobArreglo<PersonalEntry>(storage, ENTRIES_KEY, rawEntries);
    let budget: PersonalBudget = DEFAULT_BUDGET;
    try {
      budget = rawBudget ? (JSON.parse(rawBudget) as PersonalBudget) : DEFAULT_BUDGET;
    } catch { budget = DEFAULT_BUDGET; }
    const lastSeenMonth = rawLastSeen ?? currentMonthKey();
    // T-313: sin guardarlo, cada apertura volvía a «este mes» y nunca se cerraba ninguno.
    if (!rawLastSeen) persistLastSeen(lastSeenMonth);

    // Conversión one-shot de datos existentes (float → entero, ADR-002 §6).
    // Solo persiste lo que ya existía en storage — no crea un budget_v1
    // nuevo en una instalación limpia que nunca configuró presupuesto.
    if (!storage.getBoolean(MONEY_MIGRATION_KEY)) {
      if (rawEntries) {
        entries = migratePersonalEntryAmounts(entries);
        persistEntries(entries);
      }
      if (rawBudget) {
        budget = migratePersonalBudgetAmount(budget);
        persistBudget(budget);
      }
      storage.set(MONEY_MIGRATION_KEY, true);
    }

    set({ entries, budget, lastSeenMonth });
  },
}));
