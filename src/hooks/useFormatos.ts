import { useSyncExternalStore } from 'react';
import i18n from '@/src/i18n';
import {
  formatAmount, formatMoney, formatPercent, getFormatLanguage, getFormatLocale,
  subscribeFormatLanguage, type AppLang,
} from '@/src/constants/currencies';
import { fechaCorta } from '@/src/utils/fechaCorta';
import { monthLabel } from '@/src/utils/monthLabel';

/**
 * **Los formateadores, como dato que cambia con el idioma** (T-375).
 *
 * Leen el idioma de una variable de módulo: llamados directo en el render, el
 * compilador de React memoriza el texto por el monto y lo deja en el idioma
 * viejo. Entregados por acá, cambian de identidad con el idioma.
 */
function crear(locale: string) {
  return {
    locale,
    formatMoney: (...args: Parameters<typeof formatMoney>) => formatMoney(...args),
    formatAmount: (...args: Parameters<typeof formatAmount>) => formatAmount(...args),
    formatPercent: (pct: number) => formatPercent(pct),
    fechaCorta: (d: Date) => fechaCorta(d),
    monthLabel: (key: string) => monthLabel(key),
    formatDate: (ts: number, opciones: Intl.DateTimeFormatOptions) =>
      new Date(ts).toLocaleDateString(i18n.language, opciones),
  };
}

export type Formatos = ReturnType<typeof crear>;

const porIdioma = new Map<AppLang, Formatos>();

function actual(): Formatos {
  const idioma = getFormatLanguage();
  let formatos = porIdioma.get(idioma);
  if (!formatos) porIdioma.set(idioma, formatos = crear(getFormatLocale()));
  return formatos;
}

export function useFormatos(): Formatos {
  return useSyncExternalStore(subscribeFormatLanguage, actual, actual);
}
