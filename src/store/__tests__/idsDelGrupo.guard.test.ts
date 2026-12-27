import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * T-337: en las pantallas que escriben plata de un grupo, «mi id» sale de
 * `miIdEnElGrupo`, no de `currentUser.id` buscado o elegido a mano: quien
 * enlazó otra cuenta figura en el roster con el id viejo. Lo que se escribe
 * pasa además por `conIdsDelGrupo` en los stores.
 */
const RAIZ = resolve(__dirname, '..', '..', '..');
const CARPETAS = ['app/expense', 'app/settle', 'src/screens/expense', 'src/screens/settle'];

const A_MANO = [
  /includes\(\s*currentUser[?!]?\.id/,
  /\?\s*currentUser[?!]?\.id\b/,
  /===\s*currentUser[?!]?\.id\b/,
  /usePagadores\([^)]*currentUser/,
];

const archivos = (dir: string): string[] => readdirSync(dir).flatMap(n => {
  const ruta = join(dir, n);
  if (statSync(ruta).isDirectory()) return n === '__tests__' ? [] : archivos(ruta);
  return /\.tsx?$/.test(n) ? [ruta] : [];
});

const ofende = (src: string) => A_MANO.some(re => re.test(src));

it('ninguna pantalla de plata elige mi id con currentUser.id', () => {
  const todos = CARPETAS.flatMap(c => archivos(join(RAIZ, c)));
  expect(todos.length).toBeGreaterThan(10);
  expect(todos.filter(f => ofende(readFileSync(f, 'utf8'))).map(f => relative(RAIZ, f))).toEqual([]);
});

it('el guard detecta las formas que tenía el bug', () => {
  expect(ofende('mems.includes(currentUser.id) ? x : y')).toBe(true);
  expect(ofende('mems.includes(currentUser!.id)')).toBe(true);
  expect(ofende('usePagadores(original, currentUser?.id, members, amount)')).toBe(true);
});

it.each(['expenseStore', 'paymentStore', 'recurringStore'])('%s escribe con los ids del roster', store => {
  expect(readFileSync(join(RAIZ, 'src/store', `${store}.ts`), 'utf8')).toContain('conIdsDelGrupo(');
});

/** T-344: un pago cargado por el usuario entra por `registrarPago`, que lo reparte entre mis identidades. */
it('ninguna pantalla guarda un pago directo en el store', () => {
  const DIRECTO = /usePaymentStore[^;\n]*\.addPayment|\{[^}]*\baddPayments?\b[^}]*\}\s*=\s*usePaymentStore/;
  const culpables = ['app', 'src/screens', 'src/components']
    .flatMap(c => archivos(join(RAIZ, c)))
    .filter(f => !f.includes('screens/debug') && DIRECTO.test(readFileSync(f, 'utf8')));
  expect(culpables.map(f => relative(RAIZ, f))).toEqual([]);
  expect(DIRECTO.test('const addPayment = usePaymentStore(s => s.addPayment);')).toBe(true);
});
