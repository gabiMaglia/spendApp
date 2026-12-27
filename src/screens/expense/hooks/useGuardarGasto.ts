import { useRef } from 'react';
import { Alert } from 'react-native';
import { router } from 'expo-router';
import { v4 as uuidv4 } from 'uuid';
import { useTranslation } from 'react-i18next';

import { hapticExito } from '@/src/utils/haptics';
import { useUnaSolaVez } from '@/src/hooks/useUnaSolaVez';
import { useAvisoDeSaldoSinCobrar } from '@/src/hooks/useAvisoDeSaldoSinCobrar';
import { rechazaCambios } from '@/src/services/grupoCerrado';
import { useRestoreExpense } from '@/src/screens/activity/hooks/useRestoreExpense';
import { camposDePagador } from '@/src/screens/expense/pagadores';
import type { RecurrenceValue } from '@/src/components/RecurrencePicker';
import type { CurrencyCode } from '@/src/constants/currencies';
import { useRecurringStore } from '@/src/store/recurringStore';
import { useTierStore } from '@/src/store/tierStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useSettingsStore } from '@/src/store/settingsStore';
import { motivoDeExceso } from '@/src/services/topeDeRegistro';
import { syncedNow } from '@/src/utils/syncedClock';
import { esYo } from '@/src/store/identityAlias';
import { anclaDeRecurrencia } from '@/src/algorithms/recurrence';
import { porcentajesDelReparto } from '@/src/algorithms/recurringSplits';
import { idDeGastoNuevo } from '@/src/algorithms/marcaDeReparto';
import type {
  Expense, ExpenseCategory, Group, Payer, PersonalCategory, SplitMode, User,
} from '@/src/types/models';
import type { SplitCalculado } from '@/src/screens/expense/repartoDeGasto';

export type FormularioDeGasto = {
  currentUser: User | null;
  isEditMode: boolean;
  expenseId?: string;
  /** Edición de una entrada personal (T-257): se actualiza esa, no se crea otra. */
  personalEntryId?: string;
  existingExpense?: Expense;
  /** El gasto tal como se abrió: lo que no se tocó sale de acá (T-310). */
  original?: Expense;
  hasGroup: boolean;
  groupId: string;
  group?: Group;
  description: string;
  amount: number;
  currency: CurrencyCode;
  category: PersonalCategory;
  date: Date;
  note: string;
  receiptUri?: string;
  isIncome: boolean;
  payerId: string;
  multiPayer: boolean;
  payers: Payer[];
  splits: SplitCalculado[];
  /** Edición: partes a guardar, y si salen de lo guardado sin tocar. */
  paraGuardar?: { userId: string; amount: number }[];
  repartoIntacto?: boolean;
  splitMode: SplitMode;
  recurrence: RecurrenceValue;
  needsAd: boolean;
  canSave: boolean;
  /** Por qué no se puede guardar, para explicarlo si cambia con un aviso abierto. */
  freno: { percentError: boolean; avisoPagadores?: string };
};

/**
 * Guardar de Nuevo gasto (T-223: salió de `app/expense/new.tsx`). Tres
 * caminos: entrada personal (sin grupo), edición de un gasto de grupo, alta
 * de un gasto de grupo. Más la plantilla de repetición si se eligió una.
 */
export function useGuardarGasto(f: FormularioDeGasto): () => void {
  const { t } = useTranslation();
  const incrementCount = useTierStore(s => s.incrementCount);
  const addExpense = useExpenseStore(s => s.addExpense);
  const updateExpense = useExpenseStore(s => s.updateExpense);
  const addPersonalEntry = usePersonalStore(s => s.addEntry);
  const updatePersonalEntry = usePersonalStore(s => s.updateEntry);
  const setLastPersonalCurrency = useSettingsStore(s => s.setLastPersonalCurrency);
  const addRecurring = useRecurringStore(st => st.addRecurring);
  const restaurar = useRestoreExpense(f.currentUser);
  const confirmarRestaurar = useRef<() => void>(() => {});
  const avisarSaldo = useAvisoDeSaldoSinCobrar();

  /** Desglose de pagadores listo para guardar (o el pagador único). */
  function payerFields(): { paidById: string; payers: Payer[] | undefined } {
    return camposDePagador(
      f.original,
      { multiPayer: f.multiPayer, payerId: f.payerId || f.currentUser!.id, payers: f.payers },
      f.amount,
    );
  }

  /** Edición en la que no se tocó monto, pagadores ni reparto. */
  function plataIntacta(): boolean {
    const o = f.original;
    if (!o || !f.repartoIntacto || f.amount !== o.amount) return false;
    const { paidById, payers } = payerFields();
    return paidById === o.paidById && JSON.stringify(payers) === JSON.stringify(o.payers);
  }

  /** Las partes a guardar; sin tocar plata ni pagador, las mismas de antes. */
  function partesAGuardar(): Expense['splits'] {
    if (plataIntacta()) return f.original!.splits;
    return (f.paraGuardar ?? f.splits).map(s => ({
      userId: s.userId,
      amount: s.amount,
      isPaid: f.payerId ? s.userId === f.payerId : esYo(s.userId),
    }));
  }

  /**
   * Si el usuario eligió repetición, además del gasto de hoy se guarda la
   * PLANTILLA. `lastMaterializedAt` arranca en el ancla misma para que el
   * materializador no vuelva a crear el que se acaba de crear a mano.
   */
  function saveRecurringTemplate(origenId: string) {
    if (f.recurrence === null || !f.currentUser) return;
    const at = anclaDeRecurrencia(f.date.getTime());
    addRecurring({
      // Ligada al gasto cargado a mano, para poder cortarla desde ahí (T-312).
      id:          `de_${origenId}`,
      groupId:     f.hasGroup ? f.groupId : '',
      description: f.description.trim(),
      amount:      f.amount,
      currency:    f.currency,
      ...payerFields(),
      splitMode:   f.splitMode,
      // Los % que vio el usuario: sin ellos la plantilla no puede reproducir
      // el reparto (T-251). En 'equal' no hace falta nada.
      ...(f.splitMode === 'percentage' ? { splitValues: porcentajesDelReparto(f.splits) } : {}),
      memberIds:   f.splits.map(sp => sp.userId),
      category:    f.category as ExpenseCategory,
      rule:        { frequency: f.recurrence, startDate: at },
      lastMaterializedAt: at,
      isActive:    true,
      createdAt:   Date.now(),
      createdById: f.currentUser.id,
      updatedAt:   syncedNow(),
      isDeleted:   false,
    });
  }

  function guardarPersonal() {
    // Sin grupo → entrada PERSONAL (gasto o ingreso). Sin ad gate/splits/pagador. (F-G/F-G2)
    hapticExito();
    if (f.personalEntryId) {
      updatePersonalEntry(f.personalEntryId, {
        description: f.description.trim(),
        amount:      f.amount,
        currency:    f.currency,
        // Al editar se conserva la categoría que ya tenía (p. ej. un ingreso «salary»).
        category:    f.category,
        date:        f.date.getTime(),
      });
      router.back();
      return;
    }
    const entradaId = uuidv4();
    addPersonalEntry({
      id:          entradaId,
      kind:        f.isIncome ? 'income' : 'expense',
      description: f.description.trim(),
      amount:      f.amount,
      currency:    f.currency,
      // Sin selector para Ingreso, el estado ya llega en 'other' — pero se
      // fuerza acá también para que un ingreso NUNCA pueda guardar otra
      // cosa, sea cual sea el camino que trajo `category` hasta acá.
      category:    f.isIncome ? 'other' : f.category,
      date:        f.date.getTime(),
      createdAt:   Date.now(),
      updatedAt:   syncedNow(),
      isDeleted:   false,
    });
    // La próxima vez «Sin grupo» arranca en esta moneda.
    setLastPersonalCurrency(f.currency);
    saveRecurringTemplate(entradaId);
    router.back();
  }

  /** Restaurar es libre para cualquier miembro: se ofrece, con mis cambios. */
  function avisarBorrado() {
    Alert.alert(t('expense.deleted_while_editing_title'), t('expense.deleted_while_editing_body'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('expense.restore_and_save'), onPress: () => confirmarRestaurar.current() },
    ]);
  }

  /** Devuelve false si no guardó (la pantalla queda abierta con el aviso). */
  function guardarEdicion(splitPayload: Expense['splits'], restaurando = false): boolean {
    // Otro lo borró con el formulario abierto: guardar encima no se vería en
    // ningún lado. Se avisa y lo escrito queda en pantalla (T-334).
    const borrado = !f.original?.isDeleted
      && useExpenseStore.getState().expenses.find(e => e.id === f.expenseId)?.isDeleted;
    if (borrado && !restaurando) {
      avisarBorrado();
      return false;
    }
    const textos: Partial<Expense> = {
      description:     f.description.trim(),
      category:        f.category as ExpenseCategory,
      date:            f.date.getTime(),
      note:            f.note || undefined,
      receiptImageUri: f.receiptUri,
    };
    // Sólo viaja lo que se tocó: si por sync llegó un cambio de otro mientras
    // el formulario estaba abierto, guardar no lo pisa con la foto vieja. La
    // plata va entera o no va: sus cinco campos tienen que cerrar entre sí.
    const o = f.original;
    const cambios: Partial<Expense> = {
      ...Object.fromEntries(Object.entries(textos).filter(([k, v]) => !o || o[k as keyof Expense] !== v)),
      ...(plataIntacta() ? {} : {
        amount: f.amount, ...payerFields(), splits: splitPayload, splitMode: f.splitMode,
      }),
    };
    // T-178 (6.4): el mismo predicado que hoy sólo corre al publicar/recibir
    // corre ACÁ antes de escribir — si no, el registro queda huérfano en
    // este teléfono, sin viajar nunca y sin que nadie se entere.
    const motivo = motivoDeExceso({
      ...f.existingExpense, ...cambios,
      ...(borrado ? { isDeleted: false, restoredById: f.currentUser!.id } : {}),
    } as Expense);
    if (motivo) {
      Alert.alert(t('sync.record_too_big_title'), t(motivo));
      return false;
    }
    const escribir = () => escribirEdicion(cambios, !!borrado);
    // Si cambia el saldo de quien ya salió, se confirma antes (T-388).
    const aviso = avisarSaldo(f.expenseId!, { ...cambios, ...(borrado ? { isDeleted: false } : {}) }, () => {
      if (!cerrado() && escribir()) router.back();
    });
    return !aviso && escribir();
  }

  function escribirEdicion(cambios: Partial<Expense>, borrado: boolean): boolean {
    // Restaurar y guardar van en una sola escritura, por el camino de Actividad.
    const guardo = borrado ? restaurar(f.expenseId!, cambios) : updateExpense(f.expenseId!, cambios);
    // T-152 · D2: si el núcleo ya estaba firmado y no se pudo re-firmar esta
    // edición, el store la bloqueó — no la guardó — para no perderla en
    // silencio contra la próxima republicación de la versión vieja. Se le
    // avisa a quien editaba y la pantalla NO se cierra, como si hubiera
    // guardado.
    if (!guardo) {
      Alert.alert(t('sync.sign_failed_title'), t('sync.sign_failed_body'));
      return false;
    }
    // T-172 (ítem 4): recién ACÁ se sabe que guardó de verdad. Antes el
    // haptic sonaba junto con el gate del anuncio, así que un bloqueo por
    // firma vibraba "éxito" un instante antes del Alert de error.
    hapticExito();
    return true;
  }

  /** Devuelve false si no guardó (la pantalla queda abierta con el aviso). */
  function guardarAlta(splitPayload: Expense['splits']): boolean {
    // La marca fija la regla de deuda del gasto de por vida (T-322).
    const newId = idDeGastoNuevo(uuidv4());
    const nuevo = {
      id:              newId,
      groupId:         f.groupId,
      description:     f.description.trim(),
      amount:          f.amount,
      currency:        f.currency,
      ...payerFields(),
      splits:          splitPayload,
      splitMode:       f.splitMode,
      category:        f.category as ExpenseCategory,
      date:            f.date.getTime(),
      createdAt:       Date.now(),
      createdById:     f.currentUser!.id,
      note:            f.note || undefined,
      receiptImageUri: f.receiptUri,
      updatedAt:       syncedNow(),
      isDeleted:       false,
    };
    // T-178 (6.4): mismo gate que en la edición, antes de escribir.
    const motivo = motivoDeExceso(nuevo);
    if (motivo) {
      Alert.alert(t('sync.record_too_big_title'), t(motivo));
      return false;
    }
    addExpense(nuevo);
    // Un alta nueva no tiene núcleo previo firmado que re-firmar: no puede
    // bloquearse como una edición (T-152 · D2), así que el haptic va sin gate.
    hapticExito();
    // ADR-006 d3 / T-229: lo que puse se DERIVA en Personal (movimientosDerivados); no se guarda réplica.
    incrementCount(f.currentUser!.id);
    saveRecurringTemplate(newId);
    return true;
  }

  const cerrado = () => f.hasGroup && rechazaCambios(f.groupId, f.currentUser?.id, t);

  /** Devuelve true si guardó. */
  function guardar(): boolean {
    if (!f.canSave || !f.currentUser) return false;
    if (!f.hasGroup) { guardarPersonal(); return true; }

    // Cuando exista el anuncio, acá va: mostrarlo y guardar recién al terminar.
    // Hasta entonces `needsAd` es siempre false — un `return` seco dejaba el
    // botón muerto y la app sin poder guardar gastos, en silencio.
    if (f.needsAd || cerrado()) return false;

    const splitPayload = partesAGuardar();

    const guardo = f.isEditMode && f.expenseId
      ? guardarEdicion(splitPayload)
      : guardarAlta(splitPayload);
    if (guardo) router.back();
    return guardo;
  }

  // Sin restaurar: se queda en la edición diciendo por qué no se guardó.
  function explicarFreno() {
    const { percentError, avisoPagadores } = f.freno;
    if (percentError) Alert.alert(t('expense.percent_over_100'));
    else if (avisoPagadores) Alert.alert(avisoPagadores);
  }

  // El aviso queda abierto mientras llega la sync: al confirmar se guarda lo que
  // la pantalla muestra en ese momento (p. ej. sin quien salió del grupo).
  confirmarRestaurar.current = () => {
    if (cerrado()) return;
    if (!f.canSave) { explicarFreno(); return; }
    if (guardarEdicion(partesAGuardar(), true)) router.back();
  };

  return useUnaSolaVez(guardar);
}
