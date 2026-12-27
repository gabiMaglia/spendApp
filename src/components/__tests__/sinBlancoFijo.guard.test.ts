import fs from 'fs';
import path from 'path';

/**
 * T-317: ningún componente escribe un blanco fijo. Sobre un color de marca o
 * semántico el texto sale de `textOnBrand` / `textOnSemantic`, que cambian con
 * el skin y el esquema (en oscuro son casi negros).
 *
 * Los permitidos van por archivo y CANTIDAD: un blanco nuevo, aun en un archivo
 * de la lista, rompe el test. T-330: también `.ts`, las otras formas de escribir
 * el blanco opaco, los tokens de texto fijados a un esquema y `sobreVelo`.
 */
const PERMITIDOS: Record<string, number> = {
  // Logotipo.
  'src/components/AppLogoMark.tsx': 1,
  // Perilla APAGADA de un interruptor (la pista es `hair`, no la marca).
  'src/components/BudgetSheet.tsx': 1,
  'src/components/sheet/SheetRows.tsx': 1,
  'src/screens/cuenta/components/FilasDeCuenta.tsx': 1,
  // Fondo del QR: tiene que ser blanco para que se lea.
  'src/screens/contact/components/MiCodigoQR.tsx': 2,
  // Texto sobre la imagen de la cámara.
  'src/screens/contact/components/EscanerDeContacto.tsx': 1,
};

const RAIZ = path.resolve(__dirname, '../../..');
// Los translúcidos quedan afuera a propósito: son brillos y bordes, no texto.
const BLANCO = /(['"`])(#fff|#ffff|#ffffff|#ffffffff|white)\1|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*1(\.0*)?\s*\)|hsl\(\s*0\s*,\s*0%\s*,\s*100%\s*\)/gi;
/** Donde se DEFINEN los colores: ahí el blanco es el valor del token. */
const DEFINICIONES = ['src/constants/colors.ts', 'src/skins/aero.ts', 'src/skins/default.ts'];

function pantallas(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : pantallas(ruta);
    return /\.tsx?$/.test(ruta) ? [ruta] : [];
  });
}

function apariciones(patron: RegExp): Record<string, number> {
  const encontrados: Record<string, number> = {};
  for (const ruta of ['app', 'src', 'components'].flatMap(d => pantallas(path.join(RAIZ, d)))) {
    const relativa = path.relative(RAIZ, ruta);
    if (DEFINICIONES.includes(relativa)) continue;
    const n = fs.readFileSync(ruta, 'utf8').match(patron)?.length ?? 0;
    if (n > 0) encontrados[relativa] = n;
  }
  return encontrados;
}

it.each([
  "'#FFF'", '"#ffff"', "'#FFFFFFFF'", "'white'", "'rgb(255, 255, 255)'",
  "'rgba(255,255,255,1)'", "'hsl(0, 0%, 100%)'",
])('reconoce %s como blanco', literal => {
  expect(literal.match(BLANCO)).toHaveLength(1);
});

it('un blanco translúcido no cuenta', () => {
  expect("'rgba(255,255,255,0.55)'".match(BLANCO)).toBeNull();
});

it('no hay blancos fijos fuera de la lista', () => {
  expect(apariciones(BLANCO)).toEqual(PERMITIDOS);
});

it('ningún color de texto sobre marca queda fijado a un esquema', () => {
  // `color.ts` los usa como las dos tintas posibles sobre un color de paleta.
  expect(apariciones(/Colors\.(light|dark)\.textOn\w+/g)).toEqual({ 'src/skins/color.ts': 2 });
});

it('el blanco del skin (`sobreVelo`) sólo se usa sobre el velo oscuro', () => {
  expect(apariciones(/\.sobreVelo\b/g)).toEqual({ 'src/components/menu/HileraAbanico.tsx': 1 });
});
