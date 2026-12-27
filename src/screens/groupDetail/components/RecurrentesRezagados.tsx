import React from 'react';
import { useTranslation } from 'react-i18next';

import { ActionButton } from '@/src/components/ActionButton';
import { InlineWarningBanner } from '@/src/components/InlineWarningBanner';
import { useRecurrentesRezagados } from '@/src/screens/groupDetail/hooks/useRecurrentesRezagados';
import { useFormatos } from '@/src/hooks/useFormatos';
import type { Group } from '@/src/types/models';

/** T-396: recurrentes que quedaron en el grupo anterior, para pasarlos a este. */
export function RecurrentesRezagados({ group, getUserName }: {
  group: Group;
  getUserName: (id: string) => string;
}) {
  const { t } = useTranslation();
  const { formatMoney } = useFormatos();
  const { rezagados, pasar } = useRecurrentesRezagados(group);

  return rezagados.map(r => {
    const datos = [
      r.description,
      formatMoney(r.amount, r.currency),
      t('group_detail.stranded_recurring_by', { name: getUserName(r.createdById) }),
      t('group_detail.stranded_recurring_payer', { name: getUserName(r.paidById) }),
    ].join(' · ');
    return (
      <InlineWarningBanner
        key={r.id}
        icon="repeat-outline"
        title={t('group_detail.stranded_recurring_title')}
        body={datos}
      >
        <ActionButton
          testID={`rezagado-pasar-${r.id}`}
          label={t('group_detail.stranded_recurring_action')}
          variant="secondary"
          size="sm"
          action={() => pasar(r.id)}
        />
      </InlineWarningBanner>
    );
  });
}
