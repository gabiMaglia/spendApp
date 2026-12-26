-- ---------------------------------------------------------------------------
-- Vuelta atrás de 014: saca los topes y devuelve las dos funciones a como las
-- dejó 011a. NO re-correr 011a para esto: volvería a darle permisos a `anon`,
-- que 011b le sacó. `create or replace` conserva los permisos actuales.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

alter table public.envelopes drop constraint if exists envelopes_topic_max;
alter table public.envelopes drop constraint if exists envelopes_sender_max;
alter table public.envelopes drop constraint if exists envelopes_ckey_max;

create or replace function public.relay_enforce_quota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role     text   := coalesce(auth.jwt() ->> 'role', 'none');
  v_uid      uuid   := auth.uid();
  v_bytes    bigint := octet_length(new.payload);
  v_cfg      public.relay_quota_config%rowtype;
  v_n_min    integer;
  v_bytes_h  bigint;
  v_over_min boolean;
  v_over_h   boolean;
begin
  insert into public.relay_write_stats (day, role, n, bytes)
    values (current_date, v_role, 1, v_bytes)
    on conflict (day, role)
    do update set n = relay_write_stats.n + 1, bytes = relay_write_stats.bytes + excluded.bytes;

  -- `anon` (y service_role) no tienen uid: no hay a quién contarle. Al `anon`
  -- lo corta 011b.
  if v_uid is null then
    return new;
  end if;

  -- Upsert atómico con `returning`: dos inserts concurrentes del mismo uid se
  -- serializan en la fila del contador y cada uno ve su propio total.
  -- Minuto: sólo cuenta sobres (bytes = 0, D1).
  insert into public.relay_quota (uid, granularity, bucket, n, bytes)
    values (v_uid, 'm', date_trunc('minute', now()), 1, 0)
    on conflict (uid, granularity, bucket)
    do update set n = relay_quota.n + 1
    returning n into v_n_min;

  -- Hora: la ventana nace con un relleno aleatorio de 1..65536 bytes para que
  -- una lectura suelta no sea la suma exacta de los sobres de un topic (D1).
  -- El relleno es fijo por ventana: dos lecturas dan el delta exacto, y esta
  -- fila comparte `xmin` con el sobre (ver RESIDUAL en el docblock).
  insert into public.relay_quota (uid, granularity, bucket, n, bytes)
    values (v_uid, 'h', date_trunc('hour', now()), 1, v_bytes + 1 + floor(random() * 65536)::bigint)
    on conflict (uid, granularity, bucket)
    do update set n = relay_quota.n + 1, bytes = relay_quota.bytes + v_bytes
    returning bytes into v_bytes_h;

  select * into v_cfg from public.relay_quota_config where id;
  if not found then
    return new;   -- sin config no se frena a nadie (fallar abierto: es un freno, no un permiso)
  end if;

  v_over_min := v_n_min > v_cfg.per_minute;
  v_over_h   := v_bytes_h > v_cfg.bytes_per_hour;

  if (v_over_min or v_over_h) and v_cfg.enforce then
    -- PostgREST traduce SQLSTATE 'PTxyz' a HTTP xyz → 429.
    raise exception 'relay_quota_exceeded'
      using errcode = 'PT429', hint = 'reintentar en el próximo minuto';
  end if;

  -- Pico del día (lo que mira el PO en F3). Sin hora de evento.
  insert into public.relay_quota_daily as d
      (day, uid, peak_per_minute, peak_mib_per_hour, rejects_per_minute, rejects_bytes_hour)
    values (current_date, v_uid, v_n_min, ceil(v_bytes_h / 1048576.0)::integer,
            v_over_min::integer, (v_over_h and not v_over_min)::integer)
    on conflict (day, uid) do update set
      peak_per_minute    = greatest(d.peak_per_minute, excluded.peak_per_minute),
      peak_mib_per_hour  = greatest(d.peak_mib_per_hour, excluded.peak_mib_per_hour),
      rejects_per_minute = d.rejects_per_minute + excluded.rejects_per_minute,
      rejects_bytes_hour = d.rejects_bytes_hour + excluded.rejects_bytes_hour;

  return new;
end;
$$;

create or replace function public.fetch_since(
  p_topic           text,
  p_since           bigint,
  p_exclude_sender  text    default null,
  p_limit           integer default 200)
returns table (seq bigint, payload text, sender text, created_at timestamptz, ckey text, more boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_lim integer := least(greatest(coalesce(p_limit, 200), 1), 200);
begin
  if p_topic is null or p_topic = '' then
    return;   -- sin topic no hay nada que listar (I1)
  end if;

  return query
  with cand as (
    select e.seq, e.payload, e.sender, e.created_at, e.ckey,
           sum(octet_length(e.payload)) over (order by e.seq) as acum,
           row_number() over (order by e.seq) as rn
      from public.envelopes e
     where e.topic = p_topic
       and e.seq > coalesce(p_since, 0)
       and (p_exclude_sender is null or e.sender <> p_exclude_sender)
     order by e.seq
     limit v_lim + 1),
  corte as (
    select * from cand
     where rn <= v_lim
       and (rn = 1 or acum <= 4194304))
  select c.seq, c.payload, c.sender, c.created_at, c.ckey,
         (select count(*) from cand) > (select count(*) from corte)
    from corte c
   order by c.seq;
end;
$$;

commit;
