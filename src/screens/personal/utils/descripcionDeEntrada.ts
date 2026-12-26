import { toMonthKey } from '@/src/store/personalStore';
import { monthLabel, prevMonth } from '@/src/utils/monthLabel';
import type { PersonalEntry } from '@/src/types/models';

const IDIOMAS = ['es', 'en', 'pt'];

/**
 * El arrastre se guarda como «Saldo de <mes>» (hasta la 1.0.9, en el idioma de
 * ese momento): se traduce al mostrar, sin reescribir registros. El mes sale
 * del texto y no de la fecha, porque un cierre viejo tras varios meses sin
 * abrir quedaba fechado lejos del mes que nombra. Lo irreconocible va tal cual.
 */
export function descripcionDeEntrada(
  entry: PersonalEntry,
  t: (key: string, opts: { month: string }) => string,
  lang: string,
): string {
  if (entry.kind !== 'carryover') return entry.description;
  let mes = toMonthKey(entry.date);
  for (let i = 0; i < 24; i++) {
    mes = prevMonth(mes);
    if (IDIOMAS.some(l => entry.description === `Saldo de ${monthLabel(mes, l)}`)) {
      return t('personal.carryover_description', { month: monthLabel(mes, lang) });
    }
  }
  return entry.description;
}
