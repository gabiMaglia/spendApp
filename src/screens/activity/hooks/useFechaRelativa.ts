import { useSyncExternalStore } from 'react';
import { subscribeFormatLanguage } from '@/src/constants/currencies';
import { relativeTime } from '@/src/screens/activity/utils/activityFormat';
import { suscribirReloj } from '@/src/utils/relojDeMinuto';

function suscribir(avisar: () => void): () => void {
  const sinReloj = suscribirReloj(avisar);
  const sinIdioma = subscribeFormatLanguage(avisar);
  return () => { sinReloj(); sinIdioma(); };
}

/** «Hace 5 min» al día. El snapshot es el texto: repinta sólo si cambia (T-375). */
export function useFechaRelativa(ts: number): string {
  const texto = () => relativeTime(ts);
  return useSyncExternalStore(suscribir, texto, texto);
}
