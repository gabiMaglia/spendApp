/**
 * T-311: quien calcula deuda o saldo lee gastos y pagos de `libroDeDeudas`. Un
 * cálculo que arme su propia lista deja afuera el saldo pendiente de un traspaso.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

const RAIZ = join(__dirname, '..', '..', '..');
const CALCULA = /\b(deudasDelGrupo|calculateBalancesByCurrency|calculateBalances|pagosQueCuentan)\(/;

/** Los que no arman una deuda por grupo, con el motivo. */
const PERMITIDOS: Record<string, string> = {
  'src/algorithms/calculateBalances.ts': 'la definición',
  'src/algorithms/deudasDelGrupo.ts': 'la definición',
  'src/algorithms/settlementStatus.ts': 'la definición',
  'src/algorithms/globalBalances.ts': 'sin llamadores',
  'src/algorithms/movimientosDerivados.ts': 'consumo personal, no deuda',
  'src/algorithms/historialConContacto.ts': 'historial de registros, no saldo',
  'src/services/csvExport.ts': 'lista los pagos guardados, no calcula saldo',
};

function archivos(dir: string, out: string[] = []): string[] {
  for (const nombre of readdirSync(dir)) {
    if (nombre === 'node_modules' || nombre === '__tests__' || nombre.startsWith('.')) continue;
    const ruta = join(dir, nombre);
    if (statSync(ruta).isDirectory()) archivos(ruta, out);
    else if (/\.tsx?$/.test(nombre)) out.push(ruta);
  }
  return out;
}

it('nadie calcula deuda sin pasar por libroDeDeudas', () => {
  const culpables = [...archivos(join(RAIZ, 'src')), ...archivos(join(RAIZ, 'app'))]
    .map(ruta => ({ rel: ruta.slice(RAIZ.length + 1), codigo: readFileSync(ruta, 'utf8') }))
    .filter(({ rel, codigo }) => {
      const sinComentarios = codigo.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      return !PERMITIDOS[rel] && CALCULA.test(sinComentarios) && !sinComentarios.includes('libroDeDeudas(');
    })
    .map(({ rel }) => rel);
  expect(culpables).toEqual([]);
});
