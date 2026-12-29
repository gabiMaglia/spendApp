-- ---------------------------------------------------------------------------
-- 016 · Tope diario de lo que una cuenta escribe en el buzón  (T-423)
--
-- QUÉ ARREGLA
-- La cuota era por minuto y por hora (011a): 20 MB por hora son 480 MB por día,
-- y los sobres duran 30 días. Una sola cuenta abusando llenaba en unos 4 días el
-- disco de 2 GB del plan gratuito, y con el disco lleno la base queda en sólo
-- lectura: nadie sincroniza.
-- Además, los topes se podían saltear de dos maneras: borrando la cuenta y
-- siguiendo con el mismo token, o pidiendo otra zona horaria en cada envío.
--
-- CUÁNTO: 20 MB por día UTC y por cuenta. Demora el abuso, no lo hace inofensivo:
-- una cuenta en el tope todos los días pasa los 500 MB de base del plan gratuito
-- en unos 25 días. Por eso el instructivo trae una consulta para mirar cada tanto.
-- Es lo mismo que el tope por hora: mientras valgan igual, corta el diario. El de
-- la hora queda por si el diario se sube. Se cambia sin volver a correr nada:
--   update public.relay_quota_config set bytes_per_day = 50 * 1024 * 1024;
--
-- CUENTA BORRADA: el token sigue siendo válido hasta que vence (una hora, por
-- defecto). Ahora no puede publicar: 401 `relay_account_deleted`. La app publica
-- lo último ANTES de borrar la cuenta, así que no pierde nada.
--
-- ZONA HORARIA: PostgREST deja que quien pide elija la de la sesión. Los topes, la
-- estadística y la purga usan siempre UTC.
--
-- QUÉ NO CAMBIA: los topes por minuto y por hora, el código del rechazo (429),
-- permisos, triggers, sobres ni lecturas. El total del día va en la fila que
-- `relay_quota_daily` ya guardaba por cuenta, sin topic, y se borra con ella.
--
-- QUÉ NO CUBRE: muchas cuentas, a la vez o una tras otra (crearlas pide captcha y
-- tiene su propio límite por IP) ni cuánto se lee.
--
-- Requiere 014. Idempotente. Si después se vuelve a correr 011a o 014, repetir
-- ésta. Instructivo: `016_instructivo.md`. Vuelta atrás: `016_rollback.sql`.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

do $$
begin
  if not exists (select 1 from pg_proc
                  where oid = to_regprocedure('public.relay_enforce_quota()')
                    and position('octet_length(new.sender)' in prosrc) > 0) then
    raise exception '016: falta correr 014 primero';
  end if;
  -- La función corre con los permisos de su dueño. Si no pudiera leer las cuentas,
  -- ningún envío entraría: mejor no aplicar nada.
  if not exists (
    select 1 from pg_proc p
      join pg_roles r on r.oid = p.proowner
      join pg_class u on u.oid = 'auth.users'::regclass
     where p.oid = 'public.relay_enforce_quota()'::regprocedure
       and has_schema_privilege(p.proowner, 'auth', 'usage')
       and has_table_privilege(p.proowner, u.oid, 'select')
       and (not u.relrowsecurity or r.rolbypassrls or r.rolsuper)) then
    raise exception '016: el dueño de relay_enforce_quota() no puede leer auth.users; no se cambió nada';
  end if;
end $$;

alter table public.relay_quota_config
  add column if not exists bytes_per_day bigint not null default 20971520;
alter table public.relay_quota_daily
  add column if not exists bytes bigint not null default 0;

-- Igual que en 014 salvo la zona horaria, lo que dice «016» y el total del día.
create or replace function public.relay_enforce_quota()
returns trigger
language plpgsql
security definer
set search_path = public
set timezone = 'UTC'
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
  v_bytes_d  bigint;
  v_over_min boolean;
  v_over_h   boolean;
  v_over_d   boolean;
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

  -- 016: borrar la cuenta borra sus contadores, y el token sigue vivo un rato.
  if not exists (select 1 from auth.users u where u.id = v_uid) then
    raise exception 'relay_account_deleted' using errcode = 'PT401';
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

  -- 016: antes del rechazo, porque de acá sale el total del día. Si se rechaza,
  -- vuelve atrás junto con todo lo demás.
  -- Pico del día (lo que mira el PO en F3). Sin hora de evento.
  insert into public.relay_quota_daily as d
      (day, uid, peak_per_minute, peak_mib_per_hour, rejects_per_minute, rejects_bytes_hour, bytes)
    values (current_date, v_uid, v_n_min, ceil(v_bytes_h / 1048576.0)::integer,
            v_over_min::integer, (v_over_h and not v_over_min)::integer,
            -- El mismo relleno al azar que la ventana por hora (011a, D1).
            v_bytes + 1 + floor(random() * 65536)::bigint)
    on conflict (day, uid) do update set
      peak_per_minute    = greatest(d.peak_per_minute, excluded.peak_per_minute),
      peak_mib_per_hour  = greatest(d.peak_mib_per_hour, excluded.peak_mib_per_hour),
      rejects_per_minute = d.rejects_per_minute + excluded.rejects_per_minute,
      rejects_bytes_hour = d.rejects_bytes_hour + excluded.rejects_bytes_hour,
      bytes              = d.bytes + v_bytes
    returning d.bytes into v_bytes_d;

  v_over_d := v_bytes_d > v_cfg.bytes_per_day;

  if (v_over_min or v_over_h or v_over_d) and v_cfg.enforce then
    -- PostgREST traduce SQLSTATE 'PTxyz' a HTTP xyz → 429. El texto no cambia:
    -- es el que reconocen todas las versiones de la app.
    raise exception 'relay_quota_exceeded'
      using errcode = 'PT429',
            hint = case when v_over_d then 'tope diario: reintentar mañana (UTC)'
                        else 'reintentar en el próximo minuto' end;
  end if;

  return new;
end;
$$;

-- La purga borra por fecha: tiene que ser la misma que usan los topes.
alter function public.purge_relay_quota() set timezone = 'UTC';

commit;
