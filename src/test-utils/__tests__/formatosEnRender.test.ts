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
};

const RAIZ = path.resolve(__dirname, '../../..');

// En `src/store` los hooks no siempre empiezan con `use` (`selectors.ts`): ahí se mira todo.
function componentesYHooks(dir: string): string[] {
  return fs.readdirSync(path.join(RAIZ, dir), { withFileTypes: true }).flatMap(e => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === '__tests__' ? [] : componentesYHooks(rel);
    const mira = dir.startsWith('src/store') ? /\.tsx?$/ : /\.tsx$|^use[A-Z].*\.ts$/;
    return mira.test(e.name) ? [rel] : [];
  });
}

/** Qué funciones prohibidas importa una fuente; `* as` las trae todas. */
function importadas(fuente: string): string[] {
  return [...fuente.matchAll(/import\s+(?:type\s+)?(\*\s*as\s+\w+|(?:\w+\s*,\s*)?\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/g)]
    .flatMap(([, que, de]) => {
      const vedadas = PROHIBIDAS[de!] ?? [];
      if (que!.startsWith('*')) return vedadas;
      return que!.slice(que!.indexOf('{') + 1, -1).split(',').map(n => n.trim().split(/\s+as\s+/)[0]!)
        .filter(n => vedadas.includes(n));
    });
}

const usos = ['app', 'components', 'hooks', 'src/components', 'src/screens', 'src/hooks', 'src/store']
  .flatMap(componentesYHooks)
  .map(archivo => [archivo, importadas(fs.readFileSync(path.join(RAIZ, archivo), 'utf8'))] as const)
  .filter(([, nombres]) => nombres.length > 0);

it('el detector ve `* as`, las comillas dobles y el import por defecto con llaves', () => {
  const de = '@/src/utils/monthLabel';
  expect(importadas(`import * as M from '${de}';`)).toEqual(['monthLabel']);
  expect(importadas(`import { monthLabel as m } from "${de}";`)).toEqual(['monthLabel']);
  expect(importadas(`import x, { monthLabel } from '${de}';`)).toEqual(['monthLabel']);
  expect(importadas(`import { nextMonth } from '${de}';`)).toEqual([]);
});

it('mira los hooks de `src/store`', () => {
  expect(componentesYHooks('src/store')).toContain('src/store/selectors.ts');
});

/**
 * Lo que este guardián NO ve: un helper `.ts` (fuera de `src/store`) que formatee
 * por dentro y se llame desde el render, y los imports relativos.
 */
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

/**
 * T-375: `quedoAtras` y `cuotaHeredada` leen motivos de archivo y plantillas.
 * Quien calcula deudas toma los grupos de `useGruposParaDeudas`, que cambia con
 * ellos; con `useGroupStore(s => s.groups)` todo sigue verde y queda viejo.
 */
it.each([
  ['src/screens/activity/hooks/useMetricas.ts', ['const groups = useGruposParaDeudas();']],
  ['src/screens/personal/hooks/useMovimientosPersonales.ts', ['= useGruposParaDeudas();']],
  ['src/screens/settle/hooks/useDeudaDelPar.ts', ['const groups = useGruposParaDeudas();']],
  ['src/screens/settle/hooks/useSaldoConAmigo.ts', ['= useGruposParaDeudas();']],
  ['app/groups/[id].tsx', ['= useGruposParaDeudas();']],
  ['src/store/selectors.ts', ['useAlDiaParaDeudas(familia);', 'groups: familiaAlDia,']],
])('%s calcula las deudas con los grupos al día', (archivo, pedazos) => {
  const fuente = fs.readFileSync(path.join(RAIZ, archivo), 'utf8');
  expect(pedazos.filter(p => !fuente.includes(p))).toEqual([]);
  if (archivo !== 'src/store/selectors.ts') expect(fuente).not.toMatch(/useGroupStore\(s => s\.groups\)/);
});
