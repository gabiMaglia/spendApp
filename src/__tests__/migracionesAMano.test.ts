import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * Las migraciones de `supabase/` **las pega una persona a mano** en el editor
 * del proyecto: no hay `supabase db push` en este repo ni un runner que lleve
 * la cuenta de cuáles corrieron. La única red contra correr una dos veces —o
 * contra dudar de si se corrió— es que sean idempotentes.
 *
 * Este guard fija esa propiedad como regla del repo en vez de dejarla en la
 * memoria de quien escribe la próxima.
 */

const SUPABASE = join(__dirname, '..', '..', 'supabase');
const MIGRACIONES = readdirSync(SUPABASE).filter(f => f.endsWith('.sql')).sort();

describe('las migraciones se pueden correr dos veces', () => {
  it('hay migraciones para revisar', () => {
    // Si el directorio se moviera, los casos de abajo pasarían en vacío.
    expect(MIGRACIONES.length).toBeGreaterThan(0);
  });

  it.each(MIGRACIONES)('%s', (archivo) => {
    const sql = readFileSync(join(SUPABASE, archivo), 'utf8');
    const ofensas: string[] = [];

    for (const m of sql.matchAll(/create index (?!if not exists)/gi)) {
      ofensas.push(`create index sin "if not exists" (offset ${m.index})`);
    }
    for (const m of sql.matchAll(/add column (?!if not exists)/gi)) {
      ofensas.push(`add column sin "if not exists" (offset ${m.index})`);
    }
    // Los triggers y los constraints no tienen `if not exists`: la forma
    // idempotente es tirarlos primero.
    for (const m of sql.matchAll(/create trigger (\w+)/gi)) {
      if (!new RegExp(`drop trigger if exists ${m[1]}`, 'i').test(sql)) {
        ofensas.push(`create trigger ${m[1]} sin su "drop ... if exists"`);
      }
    }
    for (const m of sql.matchAll(/add constraint (\w+)/gi)) {
      // La otra forma válida (014): preguntarle al catálogo antes. No suelta el
      // constraint al re-correr, así que no pierde un `validate` ya hecho.
      const preguntaAntes = new RegExp(
        `if not exists \\(select 1 from pg_constraint[^;]*conname = '${m[1]}'[^;]*\\) then[^;]*add constraint ${m[1]}\\b`, 'i');
      if (!new RegExp(`drop constraint if exists ${m[1]}`, 'i').test(sql) && !preguntaAntes.test(sql)) {
        ofensas.push(`add constraint ${m[1]} sin su "drop ... if exists"`);
      }
    }

    expect(ofensas).toEqual([]);
  });
});

it('la vuelta atrás de 016 deja la cuota igual que 014 (T-423)', () => {
  const cuota = (archivo: string) =>
    /create or replace function public\.relay_enforce_quota\(\)[\s\S]*?\n\$\$;/.exec(readFileSync(join(SUPABASE, archivo), 'utf8'))![0];
  expect(cuota('016_rollback.sql')).toBe(cuota('014_buzon_topes.sql'));
  const nueva = cuota('016_tope_diario.sql');
  expect(nueva).toContain('bytes_per_day');
  // Sin esto el tope se saltea: cuenta borrada con token vivo y zona horaria del cliente.
  expect(nueva).toContain('from auth.users');
  expect(nueva).toContain("set timezone = 'UTC'");
});
