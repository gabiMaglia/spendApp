import fs from 'fs';
import path from 'path';

/**
 * T-317: ningún componente escribe un blanco fijo. Sobre un color de marca o
 * semántico el texto sale de `textOnBrand` / `textOnSemantic`, que cambian con
 * el skin y el esquema (en oscuro son casi negros).
 *
 * Los permitidos van por archivo y CANTIDAD: un blanco nuevo, aun en un archivo
 * de la lista, rompe el test.
 */
const PERMITIDOS: Record<string, number> = {
  // Hues propios del avatar (no son marca ni semántico).
  'src/components/Avatar.tsx': 7,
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
const BLANCO = /(['"`])(#fff|#ffffff|white)\1/gi;

function pantallas(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : pantallas(ruta);
    return ruta.endsWith('.tsx') ? [ruta] : [];
  });
}

it('no hay blancos fijos fuera de la lista', () => {
  const encontrados: Record<string, number> = {};
  for (const ruta of ['app', 'src', 'components'].flatMap(d => pantallas(path.join(RAIZ, d)))) {
    const n = fs.readFileSync(ruta, 'utf8').match(BLANCO)?.length ?? 0;
    if (n > 0) encontrados[path.relative(RAIZ, ruta)] = n;
  }
  expect(encontrados).toEqual(PERMITIDOS);
});
