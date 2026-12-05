-- ---------------------------------------------------------------------------
-- 013b · Push «timbre»: publish_envelope, trigger y crons  (T-297 · ADR-018)
--
-- Segunda mitad de 013 (ver 013a). Requiere 013a aplicada. Contenido:
--  4. `publish_envelope` suma `p_notify boolean default true`; la de 6 argumentos
--     se borra (dos sobrecargas dan PGRST203 con llamadas por nombre).
--  5. Trigger `envelopes_zz_push` (después de `envelopes_z_notify`): piso de 30 s
--     por topic, luego compuerta por (topic, autor) cada 5 min.
--  6. Crons: purga cada 5 min y receipts cada 15.
--
-- ROLLBACK: `supabase/013_rollback.sql`.
-- Idempotente: correrla dos veces no rompe nada.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

do $$
begin
  if to_regclass('public.push_tokens') is null or to_regclass('public.push_throttle') is null then
    raise exception '013b: falta correr 013a primero';
  end if;
end $$;

-- 4 · publish_envelope con p_notify ------------------------------------------------
-- p_notify nulo cuenta como true. No se persiste: viaja a `relay_push_bell` por un setting local a la transacción.
drop function if exists public.publish_envelope(text, text, text, boolean, text, text);

create or replace function public.publish_envelope(
  p_topic        text,
  p_payload      text,
  p_sender       text,
  p_compactable  boolean default false,
  p_owner_proof  text    default null,
  p_ckey         text    default null,
  p_notify       boolean default true)
returns table (seq bigint, created_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_seq  bigint;
  v_at   timestamptz;
begin
  if p_topic is null or p_topic = '' then
    raise exception 'publish_envelope: topic requerido' using errcode = '22023';
  end if;

  perform set_config('hushsplit.notify', case when coalesce(p_notify, true) then 'on' else 'off' end, true);

  insert into public.envelopes (topic, payload, sender, compactable, owner_proof, ckey)
    values (p_topic, p_payload, p_sender, coalesce(p_compactable, false), p_owner_proof, p_ckey)
    returning seq, created_at into v_seq, v_at;

  return query select v_seq, v_at;
end;
$$;

revoke execute on function public.publish_envelope(text, text, text, boolean, text, text, boolean) from public, anon;
grant execute on function public.publish_envelope(text, text, text, boolean, text, text, boolean) to authenticated;

-- 5 · El timbre ------------------------------------------------------------------
-- Como `relay_notify_news`: cualquier error se traga, nunca revierte la
-- publicación. pg_net encola dentro de la transacción y sale recién al commit:
-- un insert que revierte la cuota o el CHECK de 1 MB no toca timbre.
create or replace function public.relay_push_bell()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
  v_pasa   integer;
begin
  begin
    if current_setting('hushsplit.notify', true) = 'off' then
      return null;
    end if;
    if not exists (select 1 from public.push_tokens where topic = new.topic) then
      return null;
    end if;

    -- Piso de 30 s por topic, sea quien sea el autor: acota el abuso de una prenda
    -- inventada por sobre (H-7). Va antes de Vault y de la compuerta: no gasta nada.
    if exists (select 1 from public.push_throttle where topic = new.topic
                  and last_sent_at > now() - interval '30 seconds') then
      return null;
    end if;

    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'push_hook_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_hook_secret';
    if v_url is null or v_secret is null then
      return null;   -- sin secretos no se gasta la compuerta
    end if;

    -- Compuerta atómica por (topic, autor): una sola sentencia decide y deja la marca.
    insert into public.push_throttle (topic, author, last_sent_at, seq)
         values (new.topic, coalesce(new.owner_tag, 's:' || new.sender), now(), new.seq)
    on conflict (topic, author) do update set last_sent_at = excluded.last_sent_at, seq = excluded.seq
          where public.push_throttle.last_sent_at < now() - interval '5 minutes'
    returning 1 into v_pasa;
    if v_pasa is null then
      return null;
    end if;

    perform net.http_post(
      url                  => v_url,
      body                 => jsonb_build_object('seq', new.seq),
      headers              => jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
      timeout_milliseconds => 5000);
  exception when others then
    null;
  end;
  return null;   -- AFTER trigger: el valor de retorno se ignora
end;
$$;

drop trigger if exists envelopes_zz_push on public.envelopes;
create trigger envelopes_zz_push
  after insert on public.envelopes
  for each row
  execute function public.relay_push_bell();

-- 6 · Purgas y receipts -------------------------------------------------------------
create or replace function public.purge_push()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer := 0;
  v_d integer;
begin
  delete from public.push_tokens
   where expires_at < now();
  get diagnostics v_d = row_count; v_n := v_n + v_d;
  delete from public.push_throttle
   where last_sent_at < now() - interval '10 minutes';
  get diagnostics v_d = row_count; v_n := v_n + v_d;
  delete from public.push_reg_quota
   where bucket < date_trunc('hour', now());
  get diagnostics v_d = row_count; v_n := v_n + v_d;
  delete from public.push_tickets
   where created_at < now() - interval '24 hours';
  get diagnostics v_d = row_count; v_n := v_n + v_d;
  return v_n;
end;
$$;

-- Invoca `push-receipts` sólo si hay tickets pendientes. La URL se deriva de
-- `push_hook_url` (…/push → …/push-receipts). También se traga cualquier error.
create or replace function public.push_receipts_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
  v_recibos text;
begin
  begin
    if not exists (select 1 from public.push_tickets) then
      return;
    end if;
    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'push_hook_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_hook_secret';
    if v_url is null or v_secret is null then
      return;
    end if;
    v_recibos := regexp_replace(v_url, '/push/?$', '/push-receipts');
    if v_recibos = v_url then
      return;   -- la URL no termina en /push: no pegarle a `push` con un cuerpo ajeno
    end if;
    perform net.http_post(
      url                  => v_recibos,
      body                 => '{}'::jsonb,
      headers              => jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
      timeout_milliseconds => 5000);
  exception when others then
    null;
  end;
end;
$$;

revoke execute on function public.purge_push(), public.push_receipts_tick() from public, anon, authenticated;
revoke execute on function public.relay_push_bell() from public, anon, authenticated;

-- La cola de pg_net guarda el header `x-push-secret` en claro hasta enviarlo.
-- Supabase la crea con grant a PUBLIC hecho por supabase_admin: `postgres` no lo
-- puede revocar (has_table_privilege da t). Lo que la protege es que el esquema
-- `net` NO esté en «Exposed schemas» de la Data API (PGRST106 si se lo pide).
-- Nunca exponer `net`.

select cron.unschedule('purge_push')
  where exists (select 1 from cron.job where jobname = 'purge_push');
select cron.schedule(
  'purge_push',
  '*/5 * * * *',
  $$ select public.purge_push(); $$
);

select cron.unschedule('push_receipts')
  where exists (select 1 from cron.job where jobname = 'push_receipts');
select cron.schedule(
  'push_receipts',
  '*/15 * * * *',
  $$ select public.push_receipts_tick(); $$
);

commit;

-- Refrescar el caché de esquema de PostgREST (fuera de la transacción).
notify pgrst, 'reload schema';

-- VERIFICACIÓN:
--   select count(*) from pg_proc where proname = 'publish_envelope';              -- 1
--   select tgname from pg_trigger where tgname = 'envelopes_zz_push';             -- 1 fila
--   select jobname from cron.job where jobname in ('purge_push','push_receipts'); -- 2 filas
--   select count(*) from information_schema.role_table_grants
--    where table_name like 'push\_%' and grantee in ('anon','authenticated');     -- 0
--   select has_table_privilege('service_role', 'public.push_tokens', 'select');   -- t
--   Dashboard → Settings → Data API → Exposed schemas: SIN `net` (la cola guarda el header en claro)
--   -- Salud del timbre (el trigger se traga los errores): tras cargar los secretos,
--   select count(*) from net._http_response where created > now() - interval '1 hour' and status_code <> 204;
