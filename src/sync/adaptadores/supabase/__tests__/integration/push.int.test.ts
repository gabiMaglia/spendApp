/**
 * T-297 · ADR-018 contra Supabase LOCAL (nunca producción).
 * Antes: `scripts/supabase-int.sh 013` y después `npm run test:int`.
 * Sólo corre en la etapa 013.
 */
import { execFileSync } from 'child_process';
import { createServer, type Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const env = Object.fromEntries(
  readFileSync(join(__dirname, '../../../../../../tools/supabase-int/int.env'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1)] as [string, string];
    }),
);
const URL = env.SUPA_INT_URL!;
const ANON = env.SUPA_INT_ANON!;
const SERVICE = env.SUPA_INT_SERVICE!;
const CAPTCHA = 'XXXX.DUMMY.TOKEN.XXXX';
const DB = 'supabase_db_splitp2p-int';
const SQL_013 = join(__dirname, '../../../../../../supabase/013_push.sql');

const sinSesion = () => createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
const admin = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

async function conCuenta(): Promise<SupabaseClient> {
  const email = `p${Date.now()}${Math.random().toString(36).slice(2)}@int.local`;
  await admin.auth.admin.createUser({ email, password: 'clave-de-prueba-1', email_confirm: true });
  const c = sinSesion();
  const { error } = await c.auth.signInWithPassword({
    email,
    password: 'clave-de-prueba-1',
    options: { captchaToken: CAPTCHA },
  });
  if (error) throw error;
  return c;
}
const psql = (sql: string): string =>
  execFileSync('docker', ['exec', DB, 'psql', '-U', 'postgres', '-d', 'postgres', '-Atc', sql], { encoding: 'utf8' }).trim();
const aplicar013 = () =>
  execFileSync('docker', ['exec', '-i', DB, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-q'], {
    input: readFileSync(SQL_013),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

const unico = () => Math.random().toString(36).slice(2, 12);
const secreto = () => (unico() + unico() + unico() + unico()).padEnd(40, 'x');
const tokenExpo = () => `ExponentPushToken[${unico()}${unico()}]`;
const topic = () => `t-${Date.now()}-${unico()}`;
const filas = (where: string) => Number(psql(`select count(*) from public.push_tokens where ${where}`));

const soloEn013 = env.SUPA_INT_STAGE === '013' ? describe : describe.skip;

soloEn013('013 · push', () => {
  describe('tablas y RPC', () => {
    it('anon y authenticated no leen ni escriben las tablas push', async () => {
      const c = await conCuenta();
      for (const t of ['push_tokens', 'push_throttle', 'push_reg_quota', 'push_tickets']) {
        expect((await c.from(t).select('*')).error).not.toBeNull();
        expect((await sinSesion().from(t).select('*')).error).not.toBeNull();
      }
      expect((await c.from('push_tokens').insert({ reg_id: 'x', token: 'x', topic: 'x', lang: 'es' })).error).not.toBeNull();
    });

    it('anon no puede llamar register_push; authenticated sí', async () => {
      const args = { p_reg_secret: secreto(), p_token: tokenExpo(), p_topics: [topic()], p_lang: 'es' };
      expect((await sinSesion().rpc('register_push', args)).error).not.toBeNull();
      expect((await (await conCuenta()).rpc('register_push', args)).error).toBeNull();
    });

    it('es declarativa: reemplaza el conjunto, cambia de token y guarda el hash', async () => {
      const c = await conCuenta();
      const s = secreto();
      const [a, b, d] = [topic(), topic(), topic()];
      const t1 = tokenExpo();
      expect((await c.rpc('register_push', { p_reg_secret: s, p_token: t1, p_topics: [a, b], p_lang: 'es' })).error).toBeNull();
      const reg = psql(`select distinct reg_id from public.push_tokens where topic = '${a}'`);
      expect(reg).toBe(psql(`select encode(sha256(convert_to('${s}','UTF8')),'hex')`));
      expect(reg).not.toContain(s);

      const t2 = tokenExpo();
      await c.rpc('register_push', { p_reg_secret: s, p_token: t2, p_topics: [b, d], p_lang: 'pt' });
      expect(filas(`topic = '${a}'`)).toBe(0);
      expect(filas(`token = '${t1}'`)).toBe(0);
      expect(filas(`reg_id = '${reg}' and token = '${t2}' and lang = 'pt'`)).toBe(2);
    });

    it('rechaza con 22023: topics de más, token, lang y secreto inválidos', async () => {
      const c = await conCuenta();
      const base = { p_reg_secret: secreto(), p_token: tokenExpo(), p_topics: [topic()], p_lang: 'es' };
      const muchos = Array.from({ length: 65 }, topic);
      for (const malo of [
        { ...base, p_topics: muchos },
        { ...base, p_token: 'no-es-un-token' },
        { ...base, p_lang: 'fr' },
        { ...base, p_reg_secret: 'corto' },
      ]) {
        expect((await c.rpc('register_push', malo)).error?.code).toBe('22023');
      }
    });

    it('tope de 200 filas por topic, contando las ajenas', async () => {
      const t = topic();
      psql(
        `insert into public.push_tokens (reg_id, token, topic, lang, expires_at)
         select repeat('a',64), 'ExponentPushToken[relleno' || lpad(g::text, 6, '0') || ']', '${t}', 'es', now() + interval '1 day'
           from generate_series(1, 200) g`,
      );
      const c = await conCuenta();
      const r = await c.rpc('register_push', { p_reg_secret: secreto(), p_token: tokenExpo(), p_topics: [t], p_lang: 'es' });
      expect(r.error?.code).toBe('22023');
    });

    it('tope de 30 altas por hora por uid', async () => {
      const c = await conCuenta();
      const s = secreto();
      let ultimo: string | undefined;
      for (let i = 0; i < 31; i++) {
        const r = await c.rpc('register_push', { p_reg_secret: s, p_token: tokenExpo(), p_topics: [], p_lang: 'es' });
        ultimo = r.error?.code;
        if (i < 30) expect(r.error).toBeNull();
      }
      expect(ultimo).toBe('22023');
    });

    it('unregister_push borra sólo las filas de ese secreto', async () => {
      const c = await conCuenta();
      const [s1, s2, t] = [secreto(), secreto(), topic()];
      await c.rpc('register_push', { p_reg_secret: s1, p_token: tokenExpo(), p_topics: [t], p_lang: 'es' });
      await c.rpc('register_push', { p_reg_secret: s2, p_token: tokenExpo(), p_topics: [t], p_lang: 'en' });
      expect(filas(`topic = '${t}'`)).toBe(2);
      expect((await c.rpc('unregister_push', { p_reg_secret: s1 })).error).toBeNull();
      expect(filas(`topic = '${t}'`)).toBe(1);
    });

    it('purge_push borra vencidos, compuertas viejas y tickets viejos', () => {
      const t = topic();
      psql(
        `insert into public.push_tokens (reg_id, token, topic, lang, expires_at)
           values (repeat('b',64), 'ExponentPushToken[vencido0001]', '${t}', 'es', now() - interval '1 minute');
         insert into public.push_throttle values ('${t}', 'a', now() - interval '11 minutes');
         insert into public.push_tickets values ('tk-${t}', 'x', now() - interval '25 hours');`,
      );
      psql('select public.purge_push()');
      expect(filas(`topic = '${t}'`)).toBe(0);
      expect(psql(`select count(*) from public.push_throttle where topic = '${t}'`)).toBe('0');
      expect(psql(`select count(*) from public.push_tickets where ticket_id = 'tk-${t}'`)).toBe('0');
    });

    it('los dos crons están agendados', () => {
      expect(psql("select string_agg(jobname, ',' order by jobname) from cron.job where jobname in ('purge_push','push_receipts')")).toBe('purge_push,push_receipts');
    });
  });

  describe('migración', () => {
    it('es idempotente y deja una sola publish_envelope', () => {
      expect(() => aplicar013()).not.toThrow();
      expect(() => aplicar013()).not.toThrow();
      expect(psql("select count(*) from pg_proc where proname = 'publish_envelope'")).toBe('1');
      expect(psql("select count(*) from pg_trigger where tgname = 'envelopes_zz_push'")).toBe('1');
      expect(psql("select count(*) from cron.job where jobname in ('purge_push','push_receipts')")).toBe('2');
    });

    it('aborta si 011b no está aplicado', () => {
      psql('grant select on public.envelopes to anon');
      try {
        expect(() => aplicar013()).toThrow(/011b no está aplicado/);
      } finally {
        psql('revoke select on public.envelopes from anon');
      }
    });
  });

  describe('el timbre', () => {
    let servidor: Server;
    let puerto: number;
    const recibidos: { body: string; secreto: string | undefined }[] = [];

    beforeAll(async () => {
      servidor = createServer((req, res) => {
        let body = '';
        req.on('data', (d) => (body += d));
        req.on('end', () => {
          recibidos.push({ body, secreto: req.headers['x-push-secret'] as string | undefined });
          res.statusCode = 204;
          res.end();
        });
      });
      await new Promise<void>((ok) => servidor.listen(0, '0.0.0.0', ok));
      puerto = (servidor.address() as { port: number }).port;
    });
    afterAll(async () => {
      psql("delete from vault.secrets where name in ('push_hook_url','push_hook_secret')");
      await new Promise((ok) => servidor.close(ok));
    });

    const esperar = async (cond: () => boolean, ms = 6000) => {
      const fin = Date.now() + ms;
      while (!cond() && Date.now() < fin) await new Promise((r) => setTimeout(r, 200));
    };
    const quieto = () => new Promise((r) => setTimeout(r, 1500));
    const pub = (c: SupabaseClient, t: string, sender: string, extra: object = {}) =>
      c.rpc('publish_envelope', { p_topic: t, p_payload: 'x', p_sender: sender, ...extra });
    async function registrar(t: string) {
      const c = await conCuenta();
      await c.rpc('register_push', { p_reg_secret: secreto(), p_token: tokenExpo(), p_topics: [t], p_lang: 'es' });
      return c;
    }

    it('sin secretos en Vault publicar anda igual y no hay timbre', async () => {
      const t = topic();
      const c = await registrar(t);
      const r = await pub(c, t, 'devA');
      expect(r.error).toBeNull();
      expect(r.data?.[0]?.seq).toBeGreaterThan(0);
    });

    it('con secretos: manda {seq} con el header, una vez por (topic, autor) y por ventana', async () => {
      psql("select vault.create_secret('http://host.docker.internal:" + puerto + "/push', 'push_hook_url')");
      psql("select vault.create_secret('secreto-del-hook', 'push_hook_secret')");
      const t = topic();
      const c = await registrar(t);
      const n0 = recibidos.length;

      const r1 = await pub(c, t, 'devA');
      await esperar(() => recibidos.length > n0);
      expect(recibidos.length).toBe(n0 + 1);
      expect(JSON.parse(recibidos[n0].body)).toEqual({ seq: r1.data[0].seq });
      expect(recibidos[n0].secreto).toBe('secreto-del-hook');

      await pub(c, t, 'devA'); // mismo autor dentro de 5 min: la compuerta lo corta
      await quieto();
      expect(recibidos.length).toBe(n0 + 1);

      const r3 = await pub(c, t, 'devB'); // otro autor: su propia compuerta
      await esperar(() => recibidos.length > n0 + 1);
      expect(recibidos.length).toBe(n0 + 2);
      expect(JSON.parse(recibidos[n0 + 1].body)).toEqual({ seq: r3.data[0].seq });
    });

    it('p_notify = false no dispara ni gasta la compuerta; sin tokens no se anota nada', async () => {
      const t = topic();
      const c = await registrar(t);
      const n0 = recibidos.length;
      await pub(c, t, 'devA', { p_notify: false });
      await quieto();
      expect(recibidos.length).toBe(n0);
      expect(psql(`select count(*) from public.push_throttle where topic = '${t}'`)).toBe('0');

      const vacio = topic();
      await pub(c, vacio, 'devA');
      await quieto();
      expect(recibidos.length).toBe(n0);
      expect(psql(`select count(*) from public.push_throttle where topic = '${vacio}'`)).toBe('0');
    });

    it('una publicación que la cuota revierte no deja timbre', async () => {
      const t = topic();
      const c = await registrar(t);
      const n0 = recibidos.length;
      let rechazada = false;
      for (let i = 0; i < 25 && !rechazada; i++) {
        rechazada = (await pub(c, topic(), `d${i}`, { p_notify: false })).error !== null;
      }
      expect(rechazada).toBe(true);
      const r = await pub(c, t, 'devA');
      expect(r.error).not.toBeNull();
      await quieto();
      expect(recibidos.length).toBe(n0);
    });
  });
});
