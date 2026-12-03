-- ---------------------------------------------------------------------------
-- 013a · Push «timbre» sin contenido: tablas y RPC  (T-297 · ADR-018)
--
-- Avisa que hay algo, nunca qué. La base no abre sobres: el trigger lee `topic`
-- y `owner_tag`/`sender` (sólo para la compuerta) y le avisa a la Edge Function
-- `push` con el `seq` y nada más.
--
-- Va en DOS archivos por el tope de 400 líneas: 013a (esta: pre-vuelo, tablas,
-- register/unregister) y 013b (publish_envelope, trigger, crons). Correr
-- 013a y después 013b, cada una en su transacción; las dos son idempotentes.
--
-- ORDEN DE DESPLIEGUE (PO 2026-11-24): 1) 013a + 013b → 2) T-298 (secretos en
-- Vault y en `supabase secrets`, deploy de las funciones) → 3) build de la app.
-- Hasta que existan los secretos de Vault el trigger no hace nada (se traga el
-- error): publicar sigue andando igual.
--
-- ANTES DE CORRERLA
--  · 011b aplicado: el pre-vuelo aborta si no lo está. Un buzón que se lista
--    con la anon key haría del timbre un oráculo de actividad de cualquier grupo.
--  · `publish_envelope` de producción es la de 011a (correr ANTES de 013b):
--      select md5(prosrc) from pg_proc where oid =
--        'public.publish_envelope(text,text,text,boolean,text,text)'::regprocedure;
--    con 26677e4a6b07df4786d456d5570cba81 (o 3b21c714e058927e9485d89d13ec199a
--    sin blancos). Si difiere, alguien la tocó a mano: 013b la reemplaza entera.
--  · Secretos de Vault (SQL editor, una sola vez; valores que dé T-298):
--      select vault.create_secret('<url de la función push>', 'push_hook_url');
--      select vault.create_secret('<secreto del hook>',       'push_hook_secret');
--    `push_hook_url` TERMINA en `/push`: el cron de receipts deriva de ahí la URL
--    de `push-receipts` (y no llama si no termina así).
--
-- PRIVACIDAD: `push_tokens` no tiene uid, dueño, sender ni grupo. `reg_id` es
-- sha256 de un secreto aleatorio por instalación que no aparece en ninguna otra
-- tabla. El uid sólo vive en `push_reg_quota` (hora truncada, sin topic).
-- `topic` es siempre un sha256 hex (envelopeCrypto.deriveTopic): se exige.
--
-- RIESGO ACEPTADO (PO 2026-12-03, H-7): la compuerta es por (topic, autor) y el
-- autor sale de `owner_tag`, que sale de un `owner_proof` que elige el cliente.
-- Un miembro que invente una prenda distinta en cada sobre abre la compuerta de
-- su autor en cada insert. Lo acota el piso de 30 s por topic de 013b: como
-- máximo 2 alertas por minuto por grupo (una invocación de `push` cada una).
--
-- ROLLBACK: `supabase/013_rollback.sql`. Deja `publish_envelope` de 7 args.
-- NO recrear la de 6: con las dos, las llamadas por nombre dan PGRST203.
-- Si también hay que revertir 011b, correr primero 013_rollback.
--
-- Idempotente: correrla dos veces no rompe nada.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

-- 1 · Pre-vuelo ---------------------------------------------------------------
do $$
begin
  if has_table_privilege('anon', 'public.envelopes', 'select, insert, update, delete')
     or has_table_privilege('authenticated', 'public.envelopes', 'select, insert, update, delete') then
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
  topic          text        not null check (topic ~ '^[0-9a-f]{64}$'),
  lang           text        not null check (lang in ('es', 'en', 'pt')),
  expires_at     timestamptz not null,
  unique (token, topic)
);
create index if not exists push_tokens_topic_idx  on public.push_tokens (topic);
create index if not exists push_tokens_reg_id_idx on public.push_tokens (reg_id);

-- Compuerta por (topic, autor): el autor sale del sobre, no de push_tokens.
create table if not exists public.push_throttle (
  topic        text        not null,
  author       text        not null,
  last_sent_at timestamptz not null,
  seq          bigint,
  primary key (topic, author)
);
-- `seq` del sobre que abrió la compuerta: la Edge Function resuelve topic y hora
-- acá y no en `envelopes` (la compactación puede haber borrado ese sobre).
alter table public.push_throttle add column if not exists seq bigint;
create index if not exists push_throttle_seq_idx on public.push_throttle (seq);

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

-- Mínimos para las Edge Functions: se quita lo que dan los default privileges y
-- se otorga sólo lo necesario.
revoke all on public.push_tokens, public.push_throttle, public.push_reg_quota, public.push_tickets
  from service_role;  -- push_reg_quota: ninguna Edge Function la usa
grant select, delete on public.push_tokens to service_role;
grant select, insert, delete on public.push_tickets to service_role;
grant select, update on public.push_throttle to service_role;  -- update: consume el seq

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
  if exists (select 1 from unnest(v_topics) as t where t !~ '^[0-9a-f]{64}$') then
    raise exception 'register_push: topic inválido' using errcode = '22023';
  end if;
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

  -- Gana el último alta: un token que vuelve con secreto nuevo (reinstalación)
  -- pierde las filas del reg_id anterior.
  delete from public.push_tokens where token = p_token and reg_id <> v_reg;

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

commit;

notify pgrst, 'reload schema';
