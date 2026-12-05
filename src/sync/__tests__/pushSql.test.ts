import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * T-297 · ADR-018. `013_push.sql` lo pega el PO a mano. Este test sostiene que el
 * archivo dice lo que el ADR dice (criterios de aceptación 1 a 7): cada caso es
 * una propiedad de privacidad que, si se pierde en una edición, nadie más nota.
 * Que Postgres se comporte así lo prueba `push.int.test.ts` contra Supabase local.
 */
const RAIZ = join(__dirname, '..', '..', '..');
// 013 va en dos archivos para no pasar el tope de 400 líneas: a = tablas y RPC, b = disparo.
const leer = (f: string) => readFileSync(join(RAIZ, 'supabase', f), 'utf8');
const ARCHIVOS = ['013a_push_tablas.sql', '013b_push_disparo.sql'];
const crudo = ARCHIVOS.map(leer).join('\n');
const sql = crudo.replace(/--.*$/gm, '');
const bajo = sql.toLowerCase().replace(/[ \t]+/g, ' '); // tolera columnas alineadas

/** Desde `function public.<nombre>(` hasta el `$$;` que cierra su cuerpo. */
function cuerpoDe(nombre: string): string {
  const desde = bajo.indexOf(`function public.${nombre}(`);
  expect(desde).toBeGreaterThan(-1);
  const hasta = bajo.indexOf('$$;', bajo.indexOf('$$', desde) + 2);
  expect(hasta).toBeGreaterThan(desde);
  return bajo.slice(desde, hasta);
}
function tablaDe(nombre: string): string {
  const desde = bajo.indexOf(`create table if not exists public.${nombre} (`);
  expect(desde).toBeGreaterThan(-1);
  return bajo.slice(desde, bajo.indexOf('\n);', desde));
}

describe('013 · tamaño y forma', () => {
  it('cada archivo es una transacción idempotente, bajo el tope de 400 líneas y con lock_timeout (H-3)', () => {
    for (const f of ARCHIVOS) {
      const t = leer(f);
      expect(t.split('\n').length).toBeLessThanOrEqual(400);
      const q = t.replace(/--.*$/gm, '').toLowerCase();
      expect(q).toMatch(/\bbegin;\s*set local lock_timeout = '3s';/);
      expect(q).toMatch(/\bcommit;/);
    }
    expect(bajo).not.toMatch(/create table (?!if not exists)/);
  });
  it('013b se niega a correr sin 013a', () => {
    const b = leer(ARCHIVOS[1]).replace(/--.*$/gm, '').toLowerCase();
    expect(b).toMatch(/raise exception[^;]*013a/);
  });
  it('refresca el caché de PostgREST', () => {
    expect(bajo).toMatch(/notify pgrst, 'reload schema'/);
  });
});

describe('013 · pre-vuelo (H-3)', () => {
  it('aborta si 011b no está aplicado, antes de crear nada', () => {
    const pre = bajo.indexOf('raise exception');
    expect(pre).toBeGreaterThan(-1);
    expect(pre).toBeLessThan(bajo.indexOf('create table'));
    expect(bajo).toMatch(/has_table_privilege\('anon', 'public\.envelopes'/);
    expect(bajo).toMatch(/has_table_privilege\('authenticated', 'public\.envelopes'/);
    expect(bajo).toMatch(/pubname = 'supabase_realtime'/);
    expect(bajo).toMatch(/relay_quota_config/);
  });
  it('exige pg_net, pg_cron y Vault', () => {
    expect(bajo).toMatch(/create extension if not exists pg_net/);
    expect(bajo).toMatch(/pg_cron/);
    expect(bajo).toMatch(/supabase_vault/);
  });
});

describe('013 · push_tokens (criterios 1 y 7)', () => {
  const def = tablaDe('push_tokens');
  it('no tiene dueño, remitente, uid, grupo ni columna derivada de la prenda', () => {
    for (const prohibida of ['owner', 'sender', 'uid', 'user_id', 'groupid', 'group_id', 'owner_tag', 'device']) {
      expect(def).not.toContain(prohibida);
    }
  });
  it('unique (token, topic), CHECK del token y de lang', () => {
    expect(def).toMatch(/unique \(token, topic\)/);
    expect(def).toMatch(/expo\(nent\)\?pushtoken/);
    expect(def).toMatch(/lang in \('es', ?'en', ?'pt'\)/);
    expect(def).toMatch(/reg_id\s+text not null/);
    expect(def).toMatch(/expires_at\s+timestamptz not null/);
  });
  it('RLS activada y ningún grant a anon/authenticated en las cuatro tablas', () => {
    for (const t of ['push_tokens', 'push_throttle', 'push_reg_quota', 'push_tickets']) {
      expect(bajo).toMatch(new RegExp(`alter table public\\.${t} enable row level security`));
      expect(bajo).toMatch(new RegExp(`revoke all on [^;]*public\\.${t}\\b[^;]*from[^;]*anon, authenticated`));
    }
    expect(bajo).not.toMatch(/grant [^;]*on (table )?public\.push_[a-z_]+ to (public|anon|authenticated)/);
  });
  it('push_tickets y push_reg_quota no guardan topic', () => {
    expect(tablaDe('push_tickets')).not.toContain('topic');
    expect(tablaDe('push_reg_quota')).not.toContain('topic');
    expect(tablaDe('push_reg_quota')).not.toContain('reg_id');
  });
});

describe('013 · register_push / unregister_push (H-1, H-7)', () => {
  const reg = cuerpoDe('register_push');
  it('security definer, search_path vacío, sólo authenticated', () => {
    expect(bajo).toMatch(/function public\.register_push\(\s*p_reg_secret text,\s*p_token text,\s*p_topics text\[\],\s*p_lang text\)/);
    expect(bajo).toMatch(/function public\.unregister_push\(\s*p_reg_secret text\)/);
    for (const f of ['register_push(text, text, text[], text)', 'unregister_push(text)']) {
      expect(bajo).toContain(`revoke all on function public.${f} from public, anon`);
      expect(bajo).toContain(`grant execute on function public.${f} to authenticated`);
    }
    expect(bajo.match(/set search_path = ''/g)!.length).toBeGreaterThanOrEqual(4);
  });
  it('reg_id es sha256 del secreto, hecho en el servidor', () => {
    expect(reg).toMatch(/sha256\(/);
  });
  it('rechaza con 22023 los topes: 64 topics, 200 por topic, 30 por hora', () => {
    expect(reg).toMatch(/> 64/);
    expect(reg).toMatch(/>= 200|> 200|\+ 1 > 200/);
    expect(reg).toMatch(/> 30/);
    expect(reg.match(/errcode = '22023'/g)!.length).toBeGreaterThanOrEqual(4);
  });
  it('es declarativa: borra lo que no está y vence a los 30 días', () => {
    expect(reg).toMatch(/delete from public\.push_tokens/);
    expect(reg).toMatch(/interval '30 days'/);
    expect(reg).toMatch(/on conflict \(token, topic\) do update/);
  });
  it('el uid sólo se usa para el contador de altas', () => {
    expect(reg.match(/auth\.uid\(\)/g)!.length).toBe(1);
    expect(reg).toMatch(/insert into public\.push_reg_quota/);
  });
});

describe('013 · publish_envelope con p_notify (criterio 5)', () => {
  it('una sola sobrecarga: se borra la de 6 args y se crea la de 7', () => {
    expect(bajo).toMatch(/drop function if exists public\.publish_envelope\(text, text, text, boolean, text, text\)/);
    const creadas = bajo.match(/create or replace function public\.publish_envelope\(/g) ?? [];
    expect(creadas).toHaveLength(1);
    expect(cuerpoDe('publish_envelope')).toMatch(/p_notify\s+boolean\s+default true/);
  });
  it('p_notify viaja por set_config local a la transacción, antes del insert', () => {
    const c = cuerpoDe('publish_envelope');
    expect(c).toMatch(/set_config\('hushsplit\.notify', case when coalesce\(p_notify, true\) then 'on' else 'off' end, true\)/);
    expect(c.indexOf('set_config')).toBeLessThan(c.indexOf('insert into'));
  });
  it('repite revoke/grant sólo a authenticated con la firma nueva', () => {
    const f = 'public.publish_envelope(text, text, text, boolean, text, text, boolean)';
    expect(bajo).toContain(`revoke execute on function ${f} from public, anon`);
    expect(bajo).toContain(`grant execute on function ${f} to authenticated`);
  });
});

describe('013 · trigger envelopes_zz_push (criterios 3, 4 y 6)', () => {
  const c = cuerpoDe('relay_push_bell');
  it('after insert por fila sobre envelopes, security definer, search_path vacío', () => {
    expect(bajo).toMatch(/drop trigger if exists envelopes_zz_push on public\.envelopes/);
    expect(bajo).toMatch(/create trigger envelopes_zz_push\s+after insert on public\.envelopes\s+for each row/);
    expect(c).toMatch(/security definer\s+set search_path = ''/);
    expect(bajo).toMatch(/revoke execute on function public\.relay_push_bell\(\) from public, anon, authenticated/);
  });
  it('todo va dentro de exception when others (nunca revierte la publicación)', () => {
    expect(c).toMatch(/begin\s+[\s\S]*exception when others then\s+null;/);
    expect(c.indexOf('exception when others')).toBeGreaterThan(c.indexOf('net.http_post'));
  });
  it('la compuerta es un único upsert condicional por (topic, autor) antes de http_post', () => {
    const gate = c.indexOf('insert into public.push_throttle');
    expect(gate).toBeGreaterThan(-1);
    expect(c.match(/insert into public\.push_throttle/g)).toHaveLength(1);
    expect(c.indexOf('on conflict (topic, author) do update')).toBeGreaterThan(gate);
    expect(c).toMatch(/where public\.push_throttle\.last_sent_at < now\(\) - interval '5 minutes'/);
    expect(c).toMatch(/coalesce\(new\.owner_tag, 's:' \|\| new\.sender\)/);
    expect(gate).toBeLessThan(c.indexOf('net.http_post'));
  });
  it('respeta p_notify = false y no cuesta nada si nadie se registró', () => {
    expect(c).toMatch(/current_setting\('hushsplit\.notify', true\) = 'off'/);
    expect(c).toMatch(/exists \(select 1 from public\.push_tokens where topic = new\.topic\)/);
  });
  it('lee URL y secreto dedicados de Vault y manda sólo seq, con timeout de 5 s (H-12)', () => {
    expect(c).toContain("'push_hook_url'");
    expect(c).toContain("'push_hook_secret'");
    expect(c).toMatch(/vault\.decrypted_secrets/);
    expect(c).toMatch(/jsonb_build_object\('seq', new\.seq\)/);
    expect(c).toMatch(/timeout_milliseconds => 5000/);
    expect(c).toMatch(/'x-push-secret'/);
  });
  it('el trigger no usa la llave de servicio ni guarda el secreto en sus argumentos', () => {
    expect(c).not.toContain('service_role');
    expect(bajo).not.toMatch(/create trigger envelopes_zz_push[^;]*execute function public\.relay_push_bell\([^)]+\)/);
  });
  it('no existe collapse, tag ni HMAC de topic en el SQL (viven en la función)', () => {
    expect(bajo).not.toMatch(/hmac/);
  });
});

describe('013 · purgas y receipts', () => {
  it('agenda la purga y los receipts con pg_cron, reemplazando si ya existían', () => {
    for (const j of ['purge_push', 'push_receipts']) {
      expect(bajo).toContain(`cron.unschedule('${j}')`);
      expect(bajo).toContain(`'${j}',`);
    }
    expect(bajo).toMatch(/'\*\/15 \* \* \* \*'/);
  });
  it('la purga cubre tokens vencidos, compuertas > 10 min, ventanas de cuota y tickets > 24 h', () => {
    const c = cuerpoDe('purge_push');
    expect(c).toMatch(/delete from public\.push_tokens\s+where expires_at < now\(\)/);
    expect(c).toMatch(/push_throttle\s+where last_sent_at < now\(\) - interval '10 minutes'/);
    expect(c).toMatch(/push_reg_quota\s+where bucket < date_trunc\('hour', now\(\)\)/);
    expect(c).toMatch(/push_tickets\s+where created_at < now\(\) - interval '24 hours'/);
  });
  it('las funciones de cron no las ejecuta nadie de la app', () => {
    expect(bajo).toMatch(/revoke execute on function public\.purge_push\(\), public\.push_receipts_tick\(\) from public, anon, authenticated/);
  });
});

describe('013 · endurecimiento tras la revisión (T-297)', () => {
  it('H-4: topic es sha256 hex, en la tabla y en register_push (22023)', () => {
    expect(tablaDe('push_tokens')).toMatch(/topic\s+text not null check \(topic ~ '\^\[0-9a-f\]\{64\}\$'\)/);
    expect(cuerpoDe('register_push')).toMatch(/!~ '\^\[0-9a-f\]\{64\}\$'/);
  });
  it('H-6: la compuerta guarda el seq y la función lo resuelve ahí', () => {
    expect(tablaDe('push_throttle')).toMatch(/seq\s+bigint/);
    const c = cuerpoDe('relay_push_bell');
    expect(c).toMatch(/insert into public\.push_throttle \(topic, author, last_sent_at, seq\)/);
    expect(c).toMatch(/set last_sent_at = excluded\.last_sent_at, seq = excluded\.seq/);
  });
  it('OBS-3: Vault se lee antes de gastar la compuerta', () => {
    const c = cuerpoDe('relay_push_bell');
    expect(c.indexOf('vault.decrypted_secrets')).toBeLessThan(c.indexOf('insert into public.push_throttle'));
  });
  it('R2-4: antes de otorgar, quita todo lo que service_role tenga por default', () => {
    expect(bajo).toMatch(/revoke all on public\.push_tokens, public\.push_throttle, public\.push_reg_quota, public\.push_tickets\s+from service_role/);
  });
  it('H-9: grants explícitos y mínimos a service_role', () => {
    expect(bajo).toMatch(/grant select, delete on public\.push_tokens to service_role/);
    expect(bajo).toMatch(/grant select, insert, delete on public\.push_tickets to service_role/);
    expect(bajo).toMatch(/grant select, update on public\.push_throttle to service_role/);
  });
  it('H-13: receipts no llama si la URL derivada es igual a la original', () => {
    const c = cuerpoDe('push_receipts_tick');
    expect(c).toMatch(/v_recibos = v_url/);
  });
  it('H-15 y H-16: p_notify nulo cuenta como true y publish_envelope fija search_path vacío', () => {
    const c = cuerpoDe('publish_envelope');
    expect(c).toMatch(/case when coalesce\(p_notify, true\)/);
    expect(c).toMatch(/set search_path = ''/);
  });
  it('H-10: gana el último alta también sobre filas de otro reg_id con el mismo token', () => {
    expect(cuerpoDe('register_push')).toMatch(/where token = p_token and reg_id <> v_reg/);
  });
});

describe('013 · decisiones del PO 2026-12-03', () => {
  it('H-8a: sin throttle por destinatario (push_tokens no tiene last_pushed_at)', () => {
    expect(bajo).not.toContain('last_pushed_at');
  });
  it('H-7: el riesgo de la prenda inventada queda dicho en el docblock', () => {
    expect(leer('013a_push_tablas.sql')).toMatch(/RIESGO ACEPTADO[\s\S]*owner_proof/);
  });
});

describe('013 · antes de correrla (O-1)', () => {
  it('manda a comparar el md5 de publish_envelope de producción', () => {
    const a = leer('013a_push_tablas.sql');
    expect(a).toContain('26677e4a6b07df4786d456d5570cba81');
    expect(a).toContain('3b21c714e058927e9485d89d13ec199a');
    // La firma exacta de 6 args: después de 013b daría un falso «difiere».
    expect(a).toContain("'public.publish_envelope(text,text,text,boolean,text,text)'::regprocedure");
  });
});

describe('013b · cola de pg_net (prod 2026-12-03: has_table_privilege da t)', () => {
  it('documenta que la protege no exponer el esquema net, en vez de un revoke que no surte efecto', () => {
    const b = leer('013b_push_disparo.sql');
    expect(b).not.toMatch(/revoke [^;]*net\.http_request_queue/);
    expect(b).toMatch(/Exposed schemas[^\n]*SIN `net`/);
  });
});

describe('013 · piso por topic (R2-1)', () => {
  it('30 s por topic, antes de leer Vault y de gastar la compuerta, con return de trigger AFTER', () => {
    const c = cuerpoDe('relay_push_bell');
    const piso = c.indexOf("last_sent_at > now() - interval '30 seconds'");
    expect(piso).toBeGreaterThan(-1);
    expect(c).toMatch(/exists \(select 1 from public\.push_throttle where topic = new\.topic\s+and last_sent_at > now\(\) - interval '30 seconds'\)/);
    expect(piso).toBeLessThan(c.indexOf('vault.decrypted_secrets'));
    expect(piso).toBeLessThan(c.indexOf('insert into public.push_throttle'));
  });
  it('el riesgo H-7 queda acotado y dicho', () => {
    expect(leer('013a_push_tablas.sql')).toMatch(/2 alertas por minuto por grupo/);
    expect(leer('013b_push_disparo.sql')).toMatch(/piso de 30 s/i);
  });
});

describe('013 · rollbacks (H-1, H-2)', () => {
  const rb = leer('013_rollback.sql').replace(/--.*$/gm, '').toLowerCase();
  it('013_rollback saca el trigger y los dos crons y NO toca publish_envelope', () => {
    expect(rb).toMatch(/drop trigger if exists envelopes_zz_push on public\.envelopes/);
    expect(rb).toContain("cron.unschedule('purge_push')");
    expect(rb).toContain("cron.unschedule('push_receipts')");
    expect(rb).not.toMatch(/publish_envelope/);
  });
  it('013 apunta al archivo de rollback en vez de describirlo', () => {
    expect(crudo).toContain('013_rollback.sql');
    expect(crudo).not.toMatch(/recrear `publish_envelope` de 6/);
  });
  it('011b_rollback usa la firma de 7 args y saca el trigger primero', () => {
    const r = leer('011b_rollback.sql').replace(/--.*$/gm, '').toLowerCase();
    expect(r).not.toMatch(/publish_envelope\(text, text, text, boolean, text, text\)/);
    expect(r).not.toMatch(/publish_envelope\(/); // R2-3: sin lista de argumentos, sirve con 6 o 7
    expect(r).toMatch(/public\.publish_envelope,/);
    expect(r.indexOf('drop trigger if exists envelopes_zz_push')).toBeGreaterThan(-1);
    expect(r.indexOf('drop trigger if exists envelopes_zz_push')).toBeLessThan(r.indexOf('grant select on public.envelopes'));
  });
});
