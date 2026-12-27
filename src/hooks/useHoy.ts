import { useSyncExternalStore } from 'react';
import { suscribirReloj } from '@/src/utils/relojDeMinuto';

const inicioDeHoy = (): number => new Date().setHours(0, 0, 0, 0);

/** La medianoche con la que empezó hoy. Repinta sólo cuando cambia la fecha (T-375). */
export function useHoy(): number {
  return useSyncExternalStore(suscribirReloj, inicioDeHoy, inicioDeHoy);
}
