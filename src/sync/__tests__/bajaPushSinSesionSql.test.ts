import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * T-321 (SEG-6). `015` lo pega el PO a mano: la baja del push tiene que poder
 * correr ya cerrada la sesión, y sólo la baja.
 */
const leer = (f: string) => readFileSync(join(__dirname, '..', '..', '..', 'supabase', f), 'utf8')
  .replace(/--.*$/gm, '').toLowerCase().replace(/[ \t]+/g, ' ');

describe('015 · unregister_push sin sesión', () => {
  it('anon puede darse de baja: el secreto de la instalación es la prueba', () => {
    const sql = leer('015_baja_push_sin_sesion.sql');
    expect(sql).toContain('grant execute on function public.unregister_push(text) to anon, authenticated');
    expect(sql).not.toContain('auth.uid()');
    expect(sql).toContain("set search_path = ''");
    expect(sql).toMatch(/length\(p_reg_secret\) not between 32 and 256/);
    expect(sql).toMatch(/delete from public\.push_tokens\s+where reg_id = encode\(sha256/);
  });

  it('no abre nada más', () => {
    const sql = leer('015_baja_push_sin_sesion.sql');
    expect(sql.match(/\bgrant\b/g)).toHaveLength(1);
    expect(sql).not.toContain('register_push(text, text');
  });

  it('tiene vuelta atrás', () => {
    const sql = leer('015_rollback.sql');
    expect(sql).toContain('revoke all on function public.unregister_push(text) from public, anon');
    expect(sql).toContain('auth.uid() is null');
  });
});
