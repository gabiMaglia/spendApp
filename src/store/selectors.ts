import { useMemo } from 'react';
import i18n from '@/src/i18n';
import { useShallow } from 'zustand/react/shallow';
import type { CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Payment, PersonalEntry, User } from '@/src/types/models';
import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { familiaDeTraspaso, libroDeDeudas } from '@/src/algorithms/libroDeDeudas';
import { contactosConHistorial } from '@/src/algorithms/historialConContacto';
import { idCanonico, mismaPersona } from './identityAlias';
import { useGroupStore } from './groupStore';
import { useExpenseStore } from './expenseStore';
import { usePaymentStore } from './paymentStore';
import { useUserStore } from './userStore';
import { useArchiveStore } from './archiveStore';
import { usePersonalStore } from './personalStore';
import { useAlDiaParaDeudas, useGruposParaDeudas } from '@/src/store/gruposParaDeudas';

// ── Balance de un grupo específico para un usuario ───────────────────────────

export interface GroupBalanceEntry {
  currency: CurrencyCode;
  amount: number; // positivo = me deben, negativo = debo
}

export function useGroupBalance(groupId: string, userId: string): GroupBalanceEntry[] {
  const group = useGroupStore(s => s.groups.find(g => g.id === groupId));
  // El grupo, sus anteriores y su sucesor (T-311). Sin traspaso es sólo el
  // grupo, y `useShallow` no re-renderiza la fila por cambios ajenos.
  const familia = useGroupStore(useShallow(s => {
    const g = s.groups.find(x => x.id === groupId);
    if (!g) return [];
    const sucesor = g.supersededByGroupId ? s.groups.find(x => x.id === g.supersededByGroupId) : undefined;
    return sucesor ? [...familiaDeTraspaso(g, s.groups), sucesor] : familiaDeTraspaso(g, s.groups);
  }));
  const familiaAlDia = useAlDiaParaDeudas(familia);
  // `useShallow` (PO 2026-09-22, rendimiento en gama baja): esto se llama UNA
  // VEZ POR FILA en una lista de grupos. Antes traía `s.expenses` ENTERO, así
  // que agregar un gasto en CUALQUIER grupo recalculaba
  // `calculateBalancesByCurrency` en TODAS las filas visibles, no sólo la
  // tocada — el costo escalaba con el store entero, no con lo que se ve en
  // pantalla. Filtrando DENTRO del selector y comparando por contenido (no
  // por referencia), Zustand sólo re-notifica si el subconjunto de ESTE
  // grupo cambió de verdad — `addExpense`/`updateExpense` conservan la
  // referencia de los gastos ajenos (`.map()`/spread), así que el filtrado
  // de un grupo no tocado sale con las MISMAS referencias y `useShallow` no
  // dispara nada.
  //
  // Los PAGOS siguen viniendo enteros a propósito: filtrar por `groupId` a
  // mano acá duplicaría la lógica de `pagosQueCuentan` (única fuente
  // permitida — guard en `settlementStatus.test.ts`, "el filtro por groupId
  // sobre pagos vive en un solo archivo"), que además excluye los
  // rechazados — un filtro liviano acá los dejaría adentro por error.
  const expenses = useExpenseStore(useShallow(
    s => s.expenses.filter(e => e.groupId === groupId || familia.some(g => g.id === e.groupId)),
  ));
  const allPayments = usePaymentStore(s => s.payments);

  return useMemo(() => {
    if (!group) return [];
    const libro = libroDeDeudas(group, { groups: familiaAlDia, expenses, payments: allPayments });
    const balances = calculateBalancesByCurrency(libro.expenses, libro.payments, group.memberIds);
    // Los balances salen con el id canónico (T-048 · D-3), así que la búsqueda
    // también pregunta por el canónico: si no, quien enlazó cuentas no se
    // encontraría a sí mismo en el grupo que heredó.
    return balances.find(b => b.userId === idCanonico(userId))?.balances ?? [];
  }, [group, familiaAlDia, expenses, allPayments, userId]);
}

// ── Conteo de gastos activos de un grupo (para subtítulo) ────────────────────

export function useGroupExpenseCount(groupId: string): number {
  return useExpenseStore(s => s.expenses.filter(e => e.groupId === groupId && !e.isDeleted).length);
}

// ── Grupo archivado (solo lectura) ──────────────────────────────────────────

// Se suscribe al dato y no a `isArchived`: archivarse con la pantalla abierta la repinta.
export function useGrupoArchivado(groupId: string | undefined): boolean {
  return useArchiveStore(s => !!groupId && s.isArchived(groupId));
}

// ── Nombres al día ─────────────────────────────────────────────────────────

// Vive fuera de React a propósito: el compilador borra las dependencias que un
// hook declara y no usa, y la función quedaba memorizada para siempre (T-364).
type Nombres = (id: string) => string;

const firmas = new WeakMap<User[], string>();
let ultimo: { clave: string; nombres: Nombres } | undefined;

// Una vez por lista de usuarios: zustand corre el selector en cada render.
function firmaDeNombres(users: User[]): string {
  let firma = firmas.get(users);
  if (firma === undefined) {
    firma = JSON.stringify(users.map(u => [u.id, u.deletedAt ? null : u.name])
      .sort(([a], [b]) => String(a).localeCompare(String(b))));
    firmas.set(users, firma);
  }
  return firma;
}

/** La misma función mientras no cambie ningún par id-nombre ni el idioma. */
function seleccionarNombres({ users }: { users: User[] }): Nombres {
  const clave = `${i18n.language} ${firmaDeNombres(users)}`;
  if (ultimo?.clave !== clave) ultimo = { clave, nombres: id => useUserStore.getState().getUserName(id) };
  return ultimo.nombres;
}

/** `getUserName` que cambia de identidad cuando cambia algún nombre. */
export function useNombres(): Nombres {
  return useUserStore(seleccionarNombres);
}

// ── Te deben / Debés, deuda direccional y balances por persona ────────────────
// T-225: viven en `selectoresDeDeuda.ts` (deuda por par sin compensar). Se
// re-exportan acá para que ningún import cambie.
export {
  useGroupsTotalBalance, useTotalesDelGrupo, useDirectedDebts, useGlobalPersonBalances,
  type GroupsTotalBalance, type PersonBalance,
} from '@/src/store/selectoresDeDeuda';

// ── Neto (te deben − debés) de un conjunto explícito de grupos ───────────────
// Para el "total total" al pie de la lista de Grupos (PO 2026-09-22): a
// diferencia de `useGroupsTotalBalance` —que SIEMPRE excluye archivados,
// porque los casilleros de arriba describen "tu situación" y no se mueven con
// la pestaña— acá el conjunto de grupos lo elige quien llama, así sirve tanto
// para "activos" como para "archivados" según cuál pestaña esté mirando.

export interface GroupsNetBalance {
  currency: CurrencyCode;
  /** positivo = te deben en neto; negativo = debés en neto. */
  net: number;
}

export function useGroupsNetBalanceFor(userId: string, groupIds: ReadonlySet<string>): GroupsNetBalance[] {
  const groups   = useGruposParaDeudas();
  const expenses = useExpenseStore(s => s.expenses);
  const payments = usePaymentStore(s => s.payments);

  return useMemo(() => {
    const totals = new Map<CurrencyCode, number>();

    for (const group of groups) {
      if (group.isDeleted || !groupIds.has(group.id)) continue;
      const libro = libroDeDeudas(group, { groups, expenses, payments });
      const balances = calculateBalancesByCurrency(libro.expenses, libro.payments, group.memberIds);
      const entry     = balances.find(b => b.userId === idCanonico(userId));
      if (!entry) continue;

      for (const { currency, amount } of entry.balances) {
        totals.set(currency, (totals.get(currency) ?? 0) + amount);
      }
    }

    return Array.from(totals.entries()).map(([currency, net]) => ({ currency, net }));
  }, [groups, expenses, payments, userId, groupIds]);
}

/**
 * Ids canónicos de los contactos con los que tengo historial económico. Ver
 * `algorithms/historialConContacto`: sin historial, la lista de Contactos no dice
 * «Saldado» — no hubo nada que saldar.
 */
export function useContactosConHistorial(currentUserId: string): Set<string> {
  const groups   = useGroupStore(s => s.groups);
  const expenses = useExpenseStore(s => s.expenses);
  const payments = usePaymentStore(s => s.payments);
  return useMemo(
    () => contactosConHistorial(currentUserId, groups, expenses, payments),
    [currentUserId, groups, expenses, payments],
  );
}

// ── Feed de actividad derivado de gastos y pagos ────────────────────────────

export type ActivityKind =
  | { kind: 'expense_added';          expense: Expense; groupName: string }
  | { kind: 'payment_made';           payment: Payment; groupName: string }
  /**
   * Un gasto borrado. Aparece para que se pueda RESTAURAR: es la contraparte
   * del modo de borrado libre —cualquiera borra, cualquiera deshace— y sin
   * esto borrar era irreversible. Splitwise hace lo mismo: se deshace en un
   * toque desde el feed de actividad.
   */
  | { kind: 'expense_deleted';        expense: Expense; groupName: string }
  /**
   * Un gasto que estaba borrado y volvió. Tiene evento propio y no se cuenta
   * como una objeción (R-Q2 del PO): son dos cosas distintas y el feed es
   * justamente la mitad «ver» del principio que gobierna T-041 — «prevenir no
   * es la defensa; ver y poder deshacer, sí».
   */
  | { kind: 'expense_restored';       expense: Expense; groupName: string; restoredByName: string }
  /**
   * Un gasto o ingreso PERSONAL cargado desde la tab Personal (PO 2026-09-22).
   * No es lo mismo que un `Expense` con `groupId === ''`: son dos modelos
   * distintos (`usePersonalStore`/`PersonalEntry` vs `useExpenseStore`), y
   * ESTE feed sólo leía el segundo — un gasto cargado desde Personal nunca
   * aparecía acá. Sólo `'expense'`/`'income'`: `'group_replicated'` es la
   * réplica de un gasto de grupo que YA tiene su propio `expense_added`
   * (mostrarlo de nuevo sería el mismo hecho dos veces), y `'carryover'` es
   * un total mensual derivado, no algo que haya "pasado" en una fecha.
   */
  | { kind: 'personal_entry';         entry: PersonalEntry; groupName: string };

/**
 * `groupName` sintético para los movimientos sin grupo (T-116, PO 2026-09-13:
 * pestaña "Personal" en Actividad). `groupId === ''` es la marca de gasto
 * personal ya usada en `app/expense/new.tsx` y documentada en
 * `src/types/models.ts` — no es una categoría nueva, es la MISMA marca vista
 * desde el feed.
 */
export const PERSONAL_ACTIVITY_KEY = '__personal__';

export function useActivityFeed(currentUserId: string): ActivityKind[] {
  const groups        = useGroupStore(s => s.groups);
  const expenses      = useExpenseStore(s => s.expenses);
  const payments      = usePaymentStore(s => s.payments);
  const personalEntries = usePersonalStore(s => s.entries);
  const getUserName = useNombres();

  return useMemo(() => {
    // Solo grupos donde participa el usuario
    // OJO: acá NO se filtran los grupos borrados, a diferencia de los saldos.
    // La actividad es un REGISTRO DE LO QUE PASÓ; los saldos son una afirmación
    // sobre el presente. Borrar un grupo tiene que sacar sus deudas (ya no se
    // pueden saldar) pero no puede borrar la historia de lo que hiciste.
    const myGroupIds = new Set(
      groups.filter(g => g.memberIds.some(m => mismaPersona(m, currentUserId))).map(g => g.id),
    );

    const groupName = (id: string) => (id === '' ? PERSONAL_ACTIVITY_KEY : groups.find(g => g.id === id)?.name ?? id);

    const events: (ActivityKind & { _ts: number })[] = [];

    for (const expense of expenses) {
      // `groupId === ''` es un movimiento PERSONAL (T-116): no vive en
      // `myGroupIds` porque no es de ningún grupo, y por eso necesita su
      // propia excepción — no puede pasar por el mismo chequeo de membresía.
      if (expense.groupId !== '' && !myGroupIds.has(expense.groupId)) continue;

      // Lo borrado se muestra como tal y NO genera los demás eventos: un gasto
      // que ya no existe no puede seguir figurando como "agregado".
      if (expense.isDeleted) {
        events.push({
          kind: 'expense_deleted',
          expense,
          groupName: groupName(expense.groupId),
          // Por `updatedAt`, no por `date`: lo que se está registrando es
          // CUÁNDO se borró, no cuándo fue el gasto.
          _ts: expense.updatedAt || expense.date,
        });
        continue;
      }

      // El gasto está vivo y trae `restoredById` (T-186, opción B): alguien
      // deshizo un borrado. Se fecha por `updatedAt` y no por la fecha del
      // gasto, igual que su hermano `expense_deleted`: lo que se registra es
      // CUÁNDO volvió. Si no, un gasto viejo restaurado hoy quedaría enterrado
      // al fondo del feed y nadie se enteraría de que alguien lo devolvió al
      // libro.
      if (expense.restoredById) {
        events.push({
          kind: 'expense_restored',
          expense,
          groupName: groupName(expense.groupId),
          restoredByName: getUserName(expense.restoredById),
          _ts: expense.updatedAt || expense.date,
        });
      }

      events.push({
        kind: 'expense_added',
        expense,
        groupName: groupName(expense.groupId),
        _ts: expense.date,
      });
    }

    for (const payment of payments) {
      if (!myGroupIds.has(payment.groupId) || payment.isDeleted) continue;
      events.push({
        kind: 'payment_made',
        payment,
        groupName: groupName(payment.groupId),
        _ts: payment.date,
      });
    }

    for (const entry of personalEntries) {
      if (entry.isDeleted) continue;
      if (entry.kind !== 'expense' && entry.kind !== 'income') continue;
      events.push({ kind: 'personal_entry', entry, groupName: PERSONAL_ACTIVITY_KEY, _ts: entry.date });
    }

    return events
      .sort((a, b) => b._ts - a._ts)
      .map(({ _ts: _ignored, ...rest }) => rest as ActivityKind);
  }, [groups, expenses, payments, personalEntries, currentUserId, getUserName]);
}
