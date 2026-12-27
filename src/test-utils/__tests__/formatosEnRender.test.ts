import * as fs from 'fs';
import * as path from 'path';

/**
 * T-375: estas funciones leen el idioma (o la hora) de una variable de módulo y
 * el compilador de React memoriza lo que devuelven, así que quedaba viejo en
 * pantalla. Un componente o un hook las pide a `useFormatos()` /
 * `useFechaRelativa()`, que cambian cuando cambia lo que se muestra.
 */
const PROHIBIDAS: Record<string, string[]> = {
  '@/src/constants/currencies': ['formatMoney', 'formatAmount', 'formatPercent', 'getFormatLocale', 'getFormatLanguage'],
  '@/src/screens/activity/utils/activityFormat': ['relativeTime'],
  '@/src/utils/fechaCorta': ['fechaCorta'],
  '@/src/utils/monthLabel': ['monthLabel'],
};

/** Archivo → por qué puede llamarlas directo. */
const EXCEPCIONES: Record<string, string> = {
  'src/hooks/useFormatos.ts': 'es quien las entrega',
  'src/screens/activity/hooks/useFechaRelativa.ts': 'es el snapshot del reloj',
  'src/screens/groupDetail/hooks/useAccionesDeGrupo.ts': 'arma el texto de un Alert al tocar, no en el render',
  'src/screens/cuenta/hooks/useExportarCsv.ts': 'lee el idioma al exportar, no en el render',
  'src/screens/personal/hooks/useMonthRollover.ts': 'guarda la descripción en castellano fijo, desde un efecto',
  'src/components/ExpenseCard.tsx': 'ninguna pantalla lo usa; se borra en T-327',
  'src/components/BalancePill.tsx': 'ninguna pantalla lo usa; se borra en T-327',
};

const RAIZ = path.resolve(__dirname, '../../..');

function componentesYHooks(dir: string): string[] {
  return fs.readdirSync(path.join(RAIZ, dir), { withFileTypes: true }).flatMap(e => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === '__tests__' ? [] : componentesYHooks(rel);
    return /\.tsx$|^use[A-Z].*\.ts$/.test(e.name) ? [rel] : [];
  });
}

const importadas = (fuente: string) =>
  [...fuente.matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)].flatMap(([, nombres, de]) =>
    nombres!.split(',').map(n => n.trim().split(/\s+as\s+/)[0]!)
      .filter(n => PROHIBIDAS[de!]?.includes(n)));

const usos = ['app', 'components', 'hooks', 'src/components', 'src/screens', 'src/hooks']
  .flatMap(componentesYHooks)
  .map(archivo => [archivo, importadas(fs.readFileSync(path.join(RAIZ, archivo), 'utf8'))] as const)
  .filter(([, nombres]) => nombres.length > 0);

it('ningún componente ni hook formatea con las funciones globales', () => {
  expect(usos.filter(([a]) => !EXCEPCIONES[a]).map(([a, n]) => `${a}: ${n.join(', ')}`)).toEqual([]);
});

it('en pantalla, `textFor` recibe el formateador', () => {
  const sinFormateador = ['app', 'src/components', 'src/screens']
    .flatMap(componentesYHooks)
    .filter(a => /textFor\([\w.]+\)/.test(fs.readFileSync(path.join(RAIZ, a), 'utf8')));
  expect(sinFormateador).toEqual([]);
});

it('ninguna fecha se escribe en el render con el idioma del módulo `i18n`', () => {
  const conFechaGlobal = ['app', 'src/components', 'src/screens']
    .flatMap(componentesYHooks)
    .filter(a => {
      const fuente = fs.readFileSync(path.join(RAIZ, a), 'utf8');
      return fuente.includes("import i18n from '@/src/i18n'") && /toLocale\w*String\(\s*i18n\./.test(fuente);
    });
  expect(conFechaGlobal).toEqual([]);
});

it('no quedan excepciones de más', () => {
  const conUso = new Set(usos.map(([a]) => a));
  // Un archivo ya borrado (T-327) no cuenta; las dos fuentes importan sin usar de afuera.
  const sobran = Object.keys(EXCEPCIONES).filter(a =>
    !conUso.has(a) && fs.existsSync(path.join(RAIZ, a)) && !/useFormatos|useFechaRelativa/.test(a));
  expect(sobran).toEqual([]);
});
