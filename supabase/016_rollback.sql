-- ---------------------------------------------------------------------------
-- Vuelta atrás de 016: saca el tope diario y deja la función como en 014.
-- Los topes por minuto y por hora siguen, y vuelven a poder saltearse borrando la
-- cuenta o cambiando la zona horaria. No se borra ningún sobre.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

create or replace function public.relay_enforce_quota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role     text   := coalesce(auth.jwt() ->> 'role', 'none');
  v_uid      uuid   := auth.uid();
  -- 014: todo lo que el cliente elige y se guarda, no sólo el payload.
  v_bytes    bigint := coalesce(octet_length(new.payload), 0)
                     + coalesce(octet_length(new.topic), 0)
                     + coalesce(octet_length(new.sender), 0)
                     + coalesce(octet_length(new.ckey), 0);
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

alter function public.purge_relay_quota() reset timezone;

-- Al final: la función de 016 usa estas columnas.
alter table public.relay_quota_config drop column if exists bytes_per_day;
alter table public.relay_quota_daily  drop column if exists bytes;

commit;
