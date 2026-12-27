/**
 * Guard de tamaño de `src/{store,services,screens}/**` (T-327, ARQ-11). Mismo
 * tope que los de `app/`, `components/` y `sync/`: 400 líneas.
 */
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

const LIMITE_DURO = 400;
const SRC = join(__dirname, '..');

function archivos(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (e.isDirectory()) return e.name === '__tests__' ? [] : archivos(join(dir, e.name));
    return /\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [join(dir, e.name)] : [];
  });
}

function lineas(path: string): number {
  const l = readFileSync(path, 'utf8').split('\n');
  if (l[l.length - 1] === '') l.pop();
  return l.length;
}

describe.each(['store', 'services', 'screens'])('tope de tamaño de archivo — src/%s/**', carpeta => {
  it('ningún archivo supera 400 líneas', () => {
    const todos = archivos(join(SRC, carpeta));
    expect(todos.length).toBeGreaterThan(0);
    const excedidos = todos
      .map(f => ({ f: relative(SRC, f), n: lineas(f) }))
      .filter(({ n }) => n > LIMITE_DURO)
      .map(({ f, n }) => `${f}: ${n}`);
    expect(excedidos).toEqual([]);
  });
});
