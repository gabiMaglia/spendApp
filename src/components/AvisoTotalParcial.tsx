import React, { useState } from 'react';

import { UnconvertedNotice } from '@/src/components/UnconvertedNotice';
import type { CurrencyCode } from '@/src/constants/currencies';
import { usePantallaEnFoco } from '@/src/hooks/usePantallaEnFoco';
import type { Bucket } from '@/src/services/fxTotals';

/**
 * El aviso de «Te deben / Debés» incompletos, para una pestaña: se muestra una
 * vez, sólo con la pestaña a la vista y ya sin cotizaciones en camino (T-340).
 */
export function AvisoTotalParcial({
  display, owed, owing, cargando,
}: {
  display: CurrencyCode;
  owed: Bucket[];
  owing: Bucket[];
  cargando: boolean;
}) {
  const [visto, setVisto] = useState(false);
  const enFoco = usePantallaEnFoco();
  if (cargando) return null;

  return (
    <UnconvertedNotice
      visible={!visto && enFoco}
      display={display}
      unconverted={[]}
      owed={owed}
      owing={owing}
      onClose={() => setVisto(true)}
    />
  );
}
