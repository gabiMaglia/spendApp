import React from 'react';
import { useTranslation } from 'react-i18next';

import { ActionButton } from '@/src/components/ActionButton';
import { ButtonRack } from '@/src/components/ButtonRack';
import { InlineWarningBanner } from '@/src/components/InlineWarningBanner';
import { useSinConfirmar } from '@/src/hooks/useSinConfirmar';
import { preguntarPorContacto } from '@/src/screens/contact/preguntarPorContacto';

/** T-207: a quién no le están llegando los grupos, y un botón por persona para resolverlo. */
export function PersonasSinConfirmar({ uids, getUserName, clave }: {
  uids: string[];
  getUserName: (id: string) => string;
  /** Qué pasa mientras tanto: clave de texto con plural. */
  clave: string;
}) {
  const { t } = useTranslation();
  const faltan = useSinConfirmar(uids);
  if (faltan.length === 0) return null;

  return (
    <InlineWarningBanner
      icon="shield-outline"
      title={t('contact.unverified.banner_title', { count: faltan.length, name: getUserName(faltan[0]!) })}
      body={t(clave, { count: faltan.length })}
    >
      <ButtonRack placement="inline" direction="column">
        {faltan.map(id => (
          <ActionButton
            key={id}
            testID={`confirmar-${id}`}
            label={t('contact.unverified.banner_action', { name: getUserName(id) })}
            variant="secondary"
            size="sm"
            action={() => preguntarPorContacto(t, id)}
          />
        ))}
      </ButtonRack>
    </InlineWarningBanner>
  );
}
