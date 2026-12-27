import React from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { ActionButton } from '@/src/components/ActionButton';
import { ButtonRack } from '@/src/components/ButtonRack';
import { InlineWarningBanner } from '@/src/components/InlineWarningBanner';
import { useRecurrentesRezagados } from '@/src/screens/groupDetail/hooks/useRecurrentesRezagados';
import type { Group } from '@/src/types/models';

const TOPE = 20;

/**
 * T-396: aviso de que quedaron recurrentes en el grupo anterior. Sólo el número:
 * descripción, monto y autor los puede escribir otro.
 */
export function RecurrentesRezagados({ group }: { group: Group }) {
  const { t } = useTranslation();
  const { cantidad, descartar } = useRecurrentesRezagados(group);
  if (cantidad === 0) return null;

  return (
    <InlineWarningBanner
      icon="repeat-outline"
      title={cantidad > TOPE
        ? t('group_detail.stranded_recurring_many', { max: TOPE })
        : t('group_detail.stranded_recurring_title', { count: cantidad })}
      body={t('group_detail.stranded_recurring_body', { count: cantidad })}
    >
      <ButtonRack placement="inline" direction="row">
        <ActionButton
          testID="rezagados-ver"
          label={t('group_detail.stranded_recurring_view')}
          variant="secondary"
          size="sm"
          action={() => router.push('/personal/recurrentes' as never)}
        />
        <ActionButton
          testID="rezagados-entendido"
          label={t('group_detail.stranded_recurring_dismiss')}
          variant="ghost"
          size="sm"
          action={descartar}
        />
      </ButtonRack>
    </InlineWarningBanner>
  );
}
