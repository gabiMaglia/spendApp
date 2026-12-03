-- ---------------------------------------------------------------------------
-- 013 · Push «timbre» sin contenido  (T-297 · ADR-018)
--
-- Avisa que hay algo, nunca qué. La base no abre sobres: el trigger lee `topic`
-- y `owner_tag`/`sender` (sólo para la compuerta) y le avisa a la Edge Function
-- `push` con el `seq` y nada más.
--
-- ORDEN DE DESPLIEGUE (PO 2026-11-24): 1) esta migración → 2) T-298 (secretos
-- en Vault y en `supabase secrets`, deploy de las funciones) → 3) build de la
-- app. Hasta que existan los secretos de Vault el trigger no hace nada (se
-- traga el error): publicar sigue andando igual.
--
-- ANTES DE CORRERLA
--  · 011b aplicado: el pre-vuelo de abajo aborta si no lo está. Un buzón que se
--    lista con la anon key haría del timbre un oráculo de actividad de cualquier
--    grupo.
--  · Secretos de Vault (SQL editor, una sola vez; valores que dé T-298):
--      select vault.create_secret('<url de la función push>', 'push_hook_url');
--      select vault.create_secret('<secreto del hook>',       'push_hook_secret');
--    `push_hook_url` TERMINA en `/push`: el cron de receipts deriva de ahí la URL
--    de `push-receipts`.
--
-- QUÉ HACE
--  1. Pre-vuelo (011b, pg_net, pg_cron, Vault).
--  2. Tablas `push_tokens`, `push_throttle`, `push_reg_quota`, `push_tickets`:
--     RLS activada y SIN grants a anon/authenticated. Se escriben sólo por RPC.
--  3. `register_push` (declarativa) y `unregister_push`, con topes.
--  4. `publish_envelope` suma `p_notify boolean default true`; la de 6 argumentos
--     se borra (dos sobrecargas dan PGRST203 con llamadas por nombre).
--  5. Trigger `envelopes_zz_push` (después de `envelopes_z_notify`).
--  6. Crons: purga cada 5 min y receipts cada 15.
--
-- PRIVACIDAD: `push_tokens` no tiene uid, dueño, sender ni grupo. `reg_id` es
-- sha256 de un secreto aleatorio por instalación que no aparece en ninguna otra
-- tabla. El uid sólo vive en `push_reg_quota` (hora truncada, sin topic).
--
-- ROLLBACK: drop trigger envelopes_zz_push; recrear `publish_envelope` de 6
-- argumentos (011a:285-308) con su grant; `cron.unschedule('purge_push')` y
-- `('push_receipts')`; drop de las tablas y funciones `*_push*`.
--
-- Idempotente: correrla dos veces no rompe nada.
-- ---------------------------------------------------------------------------

begin;

-- 1 · Pre-vuelo ---------------------------------------------------------------
do $$
begin
  if exists (select 1 from information_schema.role_table_grants
              where table_schema = 'public' and table_name = 'envelopes'
                and grantee in ('anon', 'authenticated')) then
    raise exception '013: 011b no está aplicado (anon/authenticated tienen grants sobre envelopes)';
  end if;
  if exists (select 1 from pg_publication_tables
              where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'envelopes') then
    raise exception '013: 011b no está aplicado (envelopes sigue en supabase_realtime)';
  end if;
  if not exists (select 1 from public.relay_quota_config
                  where id and enforce and retention = interval '2 hours') then
    raise exception '013: 011b no está aplicado (relay_quota_config no es (t, 02:00:00))';
  end if;
end $$;

create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise exception '013: falta pg_cron (se instala en 007)';
  end if;
  if not exists (select 1 from pg_extension where extname = 'supabase_vault') then
    raise exception '013: falta supabase_vault (Database > Extensions)';
  end if;
end $$;

-- 2 · Tablas ----------------------------------------------------------------------
create table if not exists public.push_tokens (
  reg_id         text        not null check (reg_id ~ '^[0-9a-f]{64}$'),
  token          text        not null check (token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$'),
  topic          text        not null check (topic <> ''),
  lang           text        not null check (lang in ('es', 'en', 'pt')),
  expires_at     timestamptz not null,
  last_pushed_at timestamptz,
  unique (token, topic)
);
create index if not exists push_tokens_topic_idx  on public.push_tokens (topic);
create index if not exists push_tokens_reg_id_idx on public.push_tokens (reg_id);

-- Compuerta por (topic, autor): el autor sale del sobre, no de push_tokens.
create table if not exists public.push_throttle (
  topic        text        not null,
  author       text        not null,
  last_sent_at timestamptz not null,
  primary key (topic, author)
);

-- Tope de altas por uid y hora. Sin topic ni reg_id; la purga borra ventanas cerradas.
create table if not exists public.push_reg_quota (
  uid    uuid        not null,
  bucket timestamptz not null,
  n      integer     not null default 0,
  primary key (uid, bucket)
);

-- Tickets de Expo para el job de receipts. Sin topic.
create table if not exists public.push_tickets (
  ticket_id  text        primary key,
  token      text        not null,
  created_at timestamptz not null default now()
);

alter table public.push_tokens    enable row level security;
alter table public.push_throttle  enable row level security;
alter table public.push_reg_quota enable row level security;
alter table public.push_tickets   enable row level security;
revoke all on public.push_tokens, public.push_throttle, public.push_reg_quota, public.push_tickets
  from public, anon, authenticated;

-- 3 · Alta y baja ---------------------------------------------------------------
-- Declarativa: el conjunto de topics de ese `reg_id` pasa a ser exactamente
-- `p_topics`, con un solo token. Rechaza (22023) en vez de recortar en silencio.
create or replace function public.register_push(
  p_reg_secret text,
  p_token      text,
  p_topics     text[],
  p_lang       text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reg    text;
  v_topics text[];
  v_topic  text;
  v_n      integer;
  v_uid    uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'register_push: sin sesión' using errcode = '28000';
  end if;
  if p_reg_secret is null or length(p_reg_secret) not between 32 and 256 then
    raise exception 'register_push: reg_secret inválido' using errcode = '22023';
  end if;
  if p_token is null or p_token !~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$' then
    raise exception 'register_push: token inválido' using errcode = '22023';
  end if;
  if p_lang is null or p_lang not in ('es', 'en', 'pt') then
    raise exception 'register_push: lang inválido' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct t), '{}') into v_topics
    from unnest(coalesce(p_topics, '{}')) as t where t is not null and t <> '';
  if cardinality(v_topics) > 64 then
    raise exception 'register_push: demasiados topics' using errcode = '22023';
  end if;

  v_reg := encode(sha256(convert_to(p_reg_secret, 'UTF8')), 'hex');

  -- Tasa por uid: 30 altas por hora. Es lo único para lo que se usa el uid.
  insert into public.push_reg_quota (uid, bucket, n)
    values (v_uid, date_trunc('hour', now()), 1)
    on conflict (uid, bucket) do update set n = public.push_reg_quota.n + 1
    returning n into v_n;
  if v_n > 30 then
    raise exception 'register_push: demasiadas altas por hora' using errcode = '22023';
  end if;

  -- 2 × MAX_MIEMBROS por topic, contando las filas ajenas.
  foreach v_topic in array v_topics loop
    select count(*) into v_n from public.push_tokens
     where topic = v_topic and reg_id <> v_reg and token <> p_token;
    if v_n + 1 > 200 then
      raise exception 'register_push: topic lleno' using errcode = '22023';
    end if;
  end loop;

  -- Un token activo por reg_id y sólo los topics pedidos.
  delete from public.push_tokens
   where reg_id = v_reg and (token <> p_token or not (topic = any (v_topics)));

  -- Ante conflicto con otro reg_id gana el último alta (reinstalación).
  insert into public.push_tokens (reg_id, token, topic, lang, expires_at)
    select v_reg, p_token, t, p_lang, now() + interval '30 days' from unnest(v_topics) as t
    on conflict (token, topic) do update
      set reg_id = excluded.reg_id, lang = excluded.lang, expires_at = excluded.expires_at;
end;
$$;

create or replace function public.unregister_push(p_reg_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'unregister_push: sin sesión' using errcode = '28000';
  end if;
  if p_reg_secret is null or p_reg_secret = '' then
    return;
  end if;
  delete from public.push_tokens
   where reg_id = encode(sha256(convert_to(p_reg_secret, 'UTF8')), 'hex');
end;
$$;

revoke all on function public.register_push(text, text, text[], text) from public, anon;
grant execute on function public.register_push(text, text, text[], text) to authenticated;
revoke all on function public.unregister_push(text) from public, anon;
grant execute on function public.unregister_push(text) to authenticated;

-- 4 · publish_envelope con p_notify ------------------------------------------------
-- No se persiste: viaja a `relay_push_bell` por un setting local a la transacción.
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
set search_path = public
as $$
#variable_conflict use_column
declare
  v_seq  bigint;
  v_at   timestamptz;
begin
  if p_topic is null or p_topic = '' then
    raise exception 'publish_envelope: topic requerido' using errcode = '22023';
  end if;

  perform set_config('hushsplit.notify', case when p_notify then 'on' else 'off' end, true);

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

    -- Compuerta atómica por (topic, autor): una sola sentencia decide y deja la marca.
    insert into public.push_throttle (topic, author, last_sent_at)
         values (new.topic, coalesce(new.owner_tag, 's:' || new.sender), now())
    on conflict (topic, author) do update set last_sent_at = excluded.last_sent_at
          where public.push_throttle.last_sent_at < now() - interval '5 minutes'
    returning 1 into v_pasa;
    if v_pasa is null then
      return null;
    end if;

    select decrypted_secret into v_url from vault.decrypted_secrets where name = 'push_hook_url';
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_hook_secret';
    if v_url is null or v_secret is null then
      return null;
    end if;

    perform net.http_post(
      url                  => v_url,
      body                 => jsonb_build_object('seq', new.seq),
      headers              => jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
      timeout_milliseconds => 1500);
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
    perform net.http_post(
      url                  => regexp_replace(v_url, '/push/?$', '/push-receipts'),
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

-- 7 · Refrescar el caché de esquema de PostgREST --------------------------------------
notify pgrst, 'reload schema';

-- VERIFICACIÓN:
--   select count(*) from pg_proc where proname = 'publish_envelope';              -- 1
--   select tgname from pg_trigger where tgname = 'envelopes_zz_push';             -- 1 fila
--   select jobname from cron.job where jobname in ('purge_push','push_receipts'); -- 2 filas
--   select count(*) from information_schema.role_table_grants
--    where table_name like 'push\_%' and grantee in ('anon','authenticated');     -- 0
