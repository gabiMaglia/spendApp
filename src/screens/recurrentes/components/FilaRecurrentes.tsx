import React from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Band } from '@/src/components/Band';
import { LinkRow } from '@/src/screens/cuenta/components/FilasDeCuenta';
import { useRecurrentes } from '@/src/screens/recurrentes/hooks/useRecurrentes';

/** Entrada desde Personal; sólo aparece si hay algo que administrar. */
export function FilaRecurrentes() {
  const { t } = useTranslation();
  const cantidad = useRecurrentes().length;
  if (cantidad === 0) return null;
  return (
    <Band>
      <LinkRow
        label={t('recurrentes.title')}
        icon="repeat-outline"
        sub={t('recurrentes.count', { count: cantidad })}
        onPress={() => router.push('/personal/recurrentes' as never)}
        last
      />
    </Band>
  );
}
