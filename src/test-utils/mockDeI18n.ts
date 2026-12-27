/**
 * `react-i18next` de mentira con las identidades del real: `t`, `i18n` y el
 * objeto que devuelve `useTranslation` son siempre los mismos, y `t` sólo cambia
 * al cambiar de idioma. Con un `t` nuevo por llamada, lo que el compilador
 * memoriza según `t` se rehacía en cada render y en la app no (T-373).
 *
 * Se usa desde adentro de la fábrica de `jest.mock`, con `require`.
 */
export function mockDeI18n(
  traducir: (key: string, opts?: Record<string, unknown>) => string = key => key,
  idioma?: () => string,
) {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { useSyncExternalStore } = require('react') as typeof import('react');
  const i18next = require('i18next').default ?? require('i18next');
  /* eslint-enable @typescript-eslint/no-require-imports */

  const actual = (): string => idioma?.() ?? i18next.language ?? 'es';
  const i18n = { changeLanguage: jest.fn(), get language() { return actual(); } };
  const porIdioma = new Map<string, { t: typeof traducir; i18n: typeof i18n }>();
  const suscribir = (avisar: () => void) => {
    i18next.on('languageChanged', avisar);
    return () => i18next.off('languageChanged', avisar);
  };

  // Fuera del hook: este archivo también se compila, y dentro de `useTranslation`
  // el compilador sacaría la `t` a una sola para todos los idiomas.
  function valorPara(lang: string) {
    let valor = porIdioma.get(lang);
    if (!valor) porIdioma.set(lang, valor = { t: (key, opts) => traducir(key, opts), i18n });
    return valor;
  }

  function useTranslation() {
    return valorPara(useSyncExternalStore(suscribir, actual));
  }

  return {
    useTranslation,
    initReactI18next: { type: '3rdParty', init: jest.fn() },
    Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  };
}
