import { useCallback } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';

import { dejaSinExplicar } from '@/src/algorithms/saldoSinCobrar';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { useNombres } from '@/src/store/selectors';
import type { Expense } from '@/src/types/models';

const leer = (expenseId: string) => {
  const gasto = useExpenseStore.getState().expenses.find(e => e.id === expenseId);
  const grupo = useGroupStore.getState().groups.find(g => g.id === gasto?.groupId);
  return { gasto, grupo, foto: JSON.stringify([gasto, grupo?.memberIds]) };
};

/**
 * Antes de escribir un cambio de plata sobre alguien que ya salió, avisa sin
 * bloquear (T-388). `true`: quedó el aviso abierto y quien llama no escribe;
 * `escribir` corre sólo si se confirma y nada cambió mientras tanto.
 */
export function useAvisoDeSaldoSinCobrar(): (
  expenseId: string, cambios: Partial<Expense>, escribir: () => void,
) => boolean {
  const { t } = useTranslation();
  const nombreDe = useNombres();

  return useCallback((expenseId, cambios, escribir) => {
    const { gasto, grupo, foto } = leer(expenseId);
    if (!gasto || !grupo) return false;
    const ausentes = dejaSinExplicar(grupo, {
      groups: useGroupStore.getState().groups,
      expenses: useExpenseStore.getState().expenses,
      payments: usePaymentStore.getState().payments,
    }, { ...gasto, ...cambios });
    if (ausentes.length === 0) return false;
    Alert.alert(
      t('expense.uncollectable_title'),
      t('expense.uncollectable_body', { count: ausentes.length, names: ausentes.map(id => nombreDe(id)).join(', ') }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('expense.uncollectable_continue'),
          onPress: () => {
            if (leer(expenseId).foto === foto) escribir();
            else Alert.alert(t('expense.changed_while_confirming_title'), t('expense.changed_while_confirming_body'));
          },
        },
      ],
    );
    return true;
  }, [t, nombreDe]);
}
