import React from 'react';
import { useTranslation } from 'react-i18next';

import { ActionButton } from '@/src/components/ActionButton';
import { ButtonRack } from '@/src/components/ButtonRack';
import { InlineWarningBanner } from '@/src/components/InlineWarningBanner';
import { preguntarPorContacto } from '@/src/screens/contact/preguntarPorContacto';
import { useMiembroPorComprobar } from '@/src/screens/groupDetail/hooks/useMiembroPorComprobar';

/** T-207: por qué a alguien del grupo no le llega, y cómo resolverlo. */
export function MiembroPorComprobar({ memberIds, getUserName }: {
  memberIds: string[];
  getUserName: (id: string) => string;
}) {
  const { t } = useTranslation();
  const id = useMiembroPorComprobar(memberIds);
  if (!id) return null;

  return (
    <InlineWarningBanner
      icon="shield-outline"
      title={t('contact.unverified.banner_title', { name: getUserName(id) })}
      body={t('contact.unverified.banner_body')}
    >
      <ButtonRack placement="inline" direction="row">
        <ActionButton
          testID="comprobar-miembro"
          label={t('contact.unverified.banner_action')}
          variant="secondary"
          size="sm"
          action={() => preguntarPorContacto(t, id)}
        />
      </ButtonRack>
    </InlineWarningBanner>
  );
}
