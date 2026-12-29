/**
 * T-319 (SEG-2) · Topes y cuota de `topic`, `sender` y `ckey`, contra Supabase
 * LOCAL: `scripts/supabase-int.sh 014` y después `npm run test:int`.
 */
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WebSocket = require('ws');

const RAIZ = join(__dirname, '../../../../../../');
const env = Object.fromEntries(
  readFileSync(join(RAIZ, 'tools/supabase-int/int.env'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1)] as [string, string];
    }),
);
// Con la secret de prueba de Cloudflare, Turnstile valida cualquier token.
const CAPTCHA = 'XXXX.DUMMY.TOKEN.XXXX';

const clientes: SupabaseClient[] = [];
afterAll(async () => {
  for (const c of clientes) {
    await c.removeAllChannels();
    c.realtime.disconnect();
  }
});

async function anonimo(): Promise<{ c: SupabaseClient; uid: string }> {
  const c = createClient(env.SUPA_INT_URL!, env.SUPA_INT_ANON!, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: WebSocket as never },
  });
  clientes.push(c);
  const { data, error } = await c.auth.signInAnonymously({ options: { captchaToken: CAPTCHA } });
  if (error) throw error;
  return { c, uid: data.user!.id };
}

const psql = (sql: string): string =>
  execFileSync('docker', ['exec', '-i', 'supabase_db_splitp2p-int', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'], {
    encoding: 'utf8',
    input: sql,
  }).trim();

const hex = () => randomBytes(32).toString('hex');
const publicar = (c: SupabaseClient, extra: Record<string, string> = {}) =>
  c.rpc('publish_envelope', { p_topic: hex(), p_payload: 'x', p_sender: 'd_abc', ...extra });

(['014', '016'].includes(env.SUPA_INT_STAGE!) ? describe : describe.skip)('014 · topes del buzón', () => {
  it('lo que manda la app entra, y 128 bytes justos también', async () => {
    const { c } = await anonimo();
    expect((await publicar(c, { p_ckey: hex() })).error).toBeNull();
    expect((await publicar(c, { p_sender: 's'.repeat(128), p_ckey: 'k'.repeat(128), p_topic: 't'.repeat(128) })).error).toBeNull();
  });

  it.each([
    ['p_sender', 'envelopes_sender_max'],
    ['p_ckey', 'envelopes_ckey_max'],
    ['p_topic', 'envelopes_topic_max'],
  ])('%s de 129 bytes se rechaza', async (campo, restriccion) => {
    const { c } = await anonimo();
    const { error } = await publicar(c, { [campo]: 'a'.repeat(129) });
    expect(error?.message).toContain(restriccion);
  });

  it('el tope es en bytes, no en caracteres', async () => {
    const { c } = await anonimo();
    expect((await publicar(c, { p_sender: 'ñ'.repeat(64) })).error).toBeNull(); // 128 bytes
    const { error } = await publicar(c, { p_sender: 'ñ'.repeat(65) }); // 130 bytes
    expect(error?.message).toContain('envelopes_sender_max');
  });

  it('el insert directo, que saltearía la función, sigue cerrado', async () => {
    const { c } = await anonimo();
    const { error } = await c.from('envelopes').insert({ topic: hex(), payload: 'x', sender: 'd_abc' });
    expect(error?.message).toContain('permission denied');
  });

  it('la cuota por hora cuenta payload, topic, sender y ckey', async () => {
    const { c, uid } = await anonimo();
    const usado = () => Number(psql(`select sum(bytes) from public.relay_quota where uid = '${uid}' and granularity = 'h';`));
    await publicar(c);
    const antes = usado(); // la primera fila de la hora lleva un relleno al azar
    await publicar(c, { p_sender: 's'.repeat(100), p_ckey: 'k'.repeat(100) });
    expect(usado() - antes).toBe(1 + 64 + 100 + 100);
  });

  it('la página de fetch_since cuenta sender y ckey en sus 4 MB', async () => {
    const { c } = await anonimo();
    const t = hex();
    // Cuatro payloads suman 400 bytes MENOS que 4 MB; con sender y ckey, se pasan.
    for (let i = 0; i < 4; i++) {
      const { error } = await publicar(c, { p_topic: t, p_payload: 'x'.repeat(1_048_476), p_sender: 's'.repeat(128), p_ckey: hex() });
      expect(error).toBeNull();
    }
    const { data } = await c.rpc('fetch_since', { p_topic: t, p_since: 0 });
    expect(data).toHaveLength(3);
    expect(data[0].more).toBe(true);
  });

  it('correrla dos veces no rompe nada ni deja sobrecargas', () => {
    psql(readFileSync(join(RAIZ, 'supabase/014_buzon_topes.sql'), 'utf8'));
    // Re-pegar 014 deshace 016.
    if (env.SUPA_INT_STAGE === '016') psql(readFileSync(join(RAIZ, 'supabase/016_tope_diario.sql'), 'utf8'));
    expect(psql(`select proname, count(*) from pg_proc
                  where pronamespace = 'public'::regnamespace
                    and proname in ('fetch_since', 'publish_envelope', 'relay_enforce_quota')
                  group by 1 order by 1;`)).toBe('fetch_since|1\npublish_envelope|1\nrelay_enforce_quota|1');
  });
});
