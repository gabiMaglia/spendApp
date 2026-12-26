import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { saldoPendiente } from '@/src/algorithms/libroDeDeudas';
import { InlineWarningBanner } from '@/src/components/InlineWarningBanner';
import { lineasDeDeudas } from '@/src/screens/groupDetail/detalleDeGrupo';
import type { Expense, Group, Payment } from '@/src/types/models';

/**
 * Lo que el grupo anterior suma a este y no está en ningún gasto de acá
 * (T-311). Informativo: no es un registro, así que no se edita ni se borra.
 */
export function SaldoPendienteDeGrupo({ group, groups, expenses, payments, getUserName }: {
  group: Group;
  groups: Group[];
  expenses: Expense[];
  payments: Payment[];
  getUserName: (id: string) => string;
}) {
  const { t } = useTranslation();
  const pendiente = useMemo(
    () => saldoPendiente(group, { groups, expenses, payments }),
    [group, groups, expenses, payments],
  );
  if (!pendiente) return null;

  return (
    <InlineWarningBanner
      icon="swap-horizontal-outline"
      tone="neutral"
      title={t('group_detail.pending_balance_title', { group: pendiente.grupoAnterior.name })}
      body={lineasDeDeudas(
        pendiente.deudas, getUserName, t as unknown as (k: string, o: Record<string, string>) => string,
      )}
    />
  );
}
