# 016 · Tope diario del buzón (T-423): cómo aplicarla

La aplicás vos en el SQL editor de Supabase. No muestra ni borra contenido de nadie.

**Orden:** después de 014. No depende de 015. Si alguna vez volvés a pegar 011a o 014, hay
que volver a pegar 016. Conviene hacerlo cuando los teléfonos en uso ya tengan la 1.0.11:
las versiones anteriores repetían algunos envíos y escriben más de lo necesario.

## 1. Consulta previa (no modifica nada)

```sql
with permiso as (
       select (select has_schema_privilege(p.proowner, 'auth', 'usage')
                      and has_table_privilege(p.proowner, u.oid, 'select')
                      and (not u.relrowsecurity or r.rolbypassrls or r.rolsuper)
                 from pg_proc p
                 join pg_roles r on r.oid = p.proowner
                 join pg_class u on u.oid = 'auth.users'::regclass
                where p.oid = 'public.relay_enforce_quota()'::regprocedure) as puede_leer_cuentas
     ), uso as (
       select coalesce(max(bytes), 0) as mayor, count(*) as dias
         from public.relay_write_stats where role = 'authenticated'
     )
select mayor <= 25 * 1024 * 1024 and puede_leer_cuentas as se_puede_aplicar,
       puede_leer_cuentas,
       pg_size_pretty(mayor)                            as dia_mas_cargado,
       dias                                             as dias_medidos,
       current_setting('timezone')                      as zona_horaria,
       current_setting('server_version')                as version
  from permiso, uso;
```

Esperado: `se_puede_aplicar` = `true`. Si da `false`, **no seguir** y avisar. Hay dos motivos:

- `puede_leer_cuentas` = `false`: a la función le falta un permiso. El paso 2 tampoco se
  aplicaría.
- `dia_mas_cargado` pasa de 25 MB. Es el día en que más se escribió de los últimos 90, sumando
  **todas** las cuentas. No significa que haya un abuso: puede ser uso normal repartido entre
  varias personas, y el tope es por cuenta.

`zona_horaria` y `version` son sólo para anotar (se probó con Postgres 17).

## 2. El paso

Pegar entero `016_tope_diario.sql` y ejecutar. Si dice `falta correr 014 primero`, aplicar
014 antes. Si dice `no puede leer auth.users`, avisar: no cambió nada. Si corta por `lock_timeout`, no quedó nada a medias: volver a correrlo. Se puede
correr más de una vez.

## 3. Verificación posterior

```sql
with permiso as (
       select (select has_schema_privilege(p.proowner, 'auth', 'usage')
                      and has_table_privilege(p.proowner, u.oid, 'select')
                      and (not u.relrowsecurity or r.rolbypassrls or r.rolsuper)
                 from pg_proc p
                 join pg_roles r on r.oid = p.proowner
                 join pg_class u on u.oid = 'auth.users'::regclass
                where p.oid = 'public.relay_enforce_quota()'::regprocedure) as puede_leer_cuentas
     )
select c.enforce
         and puede_leer_cuentas
         and position('bytes_per_day' in p.prosrc) > 0
         and position('auth.users' in p.prosrc) > 0
         and coalesce('TimeZone=UTC' = any(p.proconfig), false)
         and coalesce('TimeZone=UTC' = any(g.proconfig), false)
         and exists (select 1 from pg_trigger t
                      where t.tgrelid = 'public.envelopes'::regclass
                        and t.tgname = 'envelopes_a_quota'
                        and t.tgfoid = p.oid
                        and t.tgenabled = 'O') as tope_diario_activo,
       puede_leer_cuentas,
       pg_size_pretty(c.bytes_per_day)         as tope_por_dia
  from permiso, public.relay_quota_config c, pg_proc p, pg_proc g
 where p.oid = 'public.relay_enforce_quota()'::regprocedure
   and g.oid = 'public.purge_relay_quota()'::regprocedure;
```

Esperado: una fila, `tope_diario_activo` y `puede_leer_cuentas` = `true`, y `tope_por_dia` = `50 MB` (u otro, si lo
cambiaste).

Por último, abrir la app, cargar un gasto en un grupo compartido y ver que llega al otro
teléfono.

## 4. Para mirar cada tanto

```sql
select case when pg_database_size(current_database()) < 400 * 1024 * 1024
            then 'OK' else 'REVISAR' end                             as estado,
       pg_size_pretty(pg_database_size(current_database()))          as base_entera,
       pg_size_pretty(pg_total_relation_size('public.envelopes'))    as buzon,
       (select count(*) from public.relay_quota_daily d, public.relay_quota_config c
         where d.day = (now() at time zone 'utc')::date and d.bytes > c.bytes_per_day * 0.8) as cuentas_cerca_del_tope;
```

Esperado: `OK` y `cuentas_cerca_del_tope` = 0. Los 400 MB son para el plan gratuito, que
incluye 500 MB de base; en uno pago se puede subir. Según su documentación, al pasarse de la
cuota Supabase avisa por mail y da un plazo; si no se resuelve, puede dejar de responder los
pedidos de todo el proyecto (error 402).

El tope demora un abuso, no lo hace inofensivo: una sola cuenta escribiendo 50 MB todos los
días pasa los 500 MB en unos 10 días. El disco de 2 GB tampoco es todo para los sobres:
incluye lo que Postgres usa para sí. Conviene mirar esta consulta una vez por semana.

## 5. Qué nota la gente

- **Uso normal:** nada. 50 MB por día es más que publicar varias veces un grupo de cientos de
  gastos.
- **Quien llegue al tope:** la app guarda todo en el teléfono y sigue recibiendo lo de los
  demás, pero lo suyo no sale hasta las 00:00 UTC (21:00 en Argentina). No pierde gastos.
  Hoy la app no le avisa que llegó al tope, y cada reintento vuelve a subir el envío.
- **Quien borra su cuenta:** nada. La app manda lo último antes de borrarla. Lo que se
  intente publicar después con esa cuenta se rechaza.
- **1.0.10 y anteriores:** igual. El rechazo es el mismo que ya daban los topes por minuto y
  por hora, y esas versiones ya lo reconocen y reintentan solas.

Para cambiar el tope, sin volver a pegar nada (este ejemplo lo sube a 100 MB):

```sql
update public.relay_quota_config set bytes_per_day = 100 * 1024 * 1024;
```

## 6. Vuelta atrás

Pegar `016_rollback.sql`. Quedan los topes por minuto y por hora de antes. Para comprobarlo:

```sql
select position('bytes_per_day' in prosrc) > 0 as sigue_el_tope_diario
  from pg_proc where oid = 'public.relay_enforce_quota()'::regprocedure;
```

Esperado: `false`.

## Qué NO cubre

- Muchas cuentas, a la vez o una tras otra: cada cuenta nueva tiene su tope. Crear cuentas de invitado pide captcha y
  Supabase las limita por IP (Authentication → Rate Limits).
- Cuánto se lee del buzón: sólo se limita lo que se escribe.

## Qué se probó

En un Postgres 17 embebido, no en Supabase: Docker no arrancaba en esta máquina. Se aplicaron
todas las migraciones, 016 dos veces, la vuelta atrás y 016 otra vez. Sin 016 entran 80 MB en
un día; con 016 cortan a los 50 MB, sólo para esa cuenta, y al día siguiente vuelve a publicar.
Borrar la cuenta y seguir con el mismo token, o cambiar la zona horaria en cada envío, ya no
da más lugar: sin el arreglo entraban unos 150 y 100 MB.
Las consultas de este instructivo se ejecutaron tal como están. **No se probó contra
producción** ni con la app hablándole a un servidor con el tope.

Para repetirlo: `tools/supabase-int/016.pglite.mjs` (el encabezado dice cómo) o, con Docker,
`scripts/supabase-int.sh 016 && npm run test:int`.
