# 016 · Tope diario del buzón (T-423): cómo aplicarla

La aplicás vos en el SQL editor de Supabase. No muestra ni borra contenido de nadie.

**Orden:** después de 014. No depende de 015. Si alguna vez volvés a pegar 011a o 014, hay
que volver a pegar 016.

**Cuándo:** recién con todos los teléfonos en uso en la 1.0.11. Las versiones anteriores
repiten envíos y pueden gastar solas buena parte de los 20 MB (el detalle, en el punto 5).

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
select mayor <= 20 * 1024 * 1024 and puede_leer_cuentas as se_puede_aplicar,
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
- `dia_mas_cargado` pasa de 20 MB, el tope nuevo. Es el día en que más se escribió de los últimos 90, sumando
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

Esperado: una fila, `tope_diario_activo` y `puede_leer_cuentas` = `true`, y `tope_por_dia` = `20 MB` (u otro, si lo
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

El tope demora un abuso, no lo hace inofensivo: una sola cuenta escribiendo 20 MB todos los
días pasa los 500 MB en unos 25 días. El disco de 2 GB tampoco es todo para los sobres:
incluye lo que Postgres usa para sí. Conviene mirar esta consulta una vez por semana.

## 5. Qué nota la gente

- **Uso normal:** nada. Lo que sube un cambio depende de cuánto cargaron los demás desde la
  última vez que publicó ese teléfono, porque también vuelve a subir lo de ellos. Medido con el
  código que publica, en 20 MB por persona y por día entran, aproximadamente:

  | Cambios de otros entre dos míos | 8 personas, 700 gastos | 10 personas, 3.000 gastos |
  |---|---|---|
  | ninguno | 300 cambios míos | 280 |
  | 4 | 65 | 130 |
  | 20 | 26 | 43 |
  | 50 | 20 | 20 |

  En el peor de los casos, cada cambio sube el grupo entero: con 8 personas y 700 gastos son
  1,1 MB, unas 17 a 20 veces por día; con 10 y 3.000 son 5,4 MB, 3 veces por día (haría falta
  que los demás carguen más de 1.000 cambios entre dos míos). Un cambio solo, sin nada de otros,
  puede pesar hasta unos 0,27 MB. El tope es por persona y suma todos sus grupos.
- **Reinstalar o cambiar de teléfono:** sube entero cada grupo. Uno de 10 personas y 3.000
  gastos ocupa 5,4 MB: entra 3 veces por día.
- **Quien llegue al tope:** la app guarda todo en el teléfono y sigue recibiendo lo de los
  demás, pero lo suyo no sale hasta las 00:00 UTC (21:00 en Argentina). No pierde gastos.
  Hoy la app no le avisa que llegó al tope, y cada reintento vuelve a subir el envío.
- **Quien borra su cuenta:** nada. La app manda lo último antes de borrarla. Lo que se
  intente publicar después con esa cuenta se rechaza.
- **1.0.10 y anteriores:** pueden llegar al tope sin cargar nada. Reconocen el rechazo y
  reintentan solas, pero mientras un link de contacto o de grupo ya usado siga vigente (48 h)
  repiten la respuesta. Medido en la 1.0.10, por hora de app abierta:
  - link de contacto, por cada uno: 0,4 MB con una foto de perfil común, o 1,7 MB si la conexión
    en vivo está caída. Con la foto más pesada que admite la app, 1,7 y 7,5 MB;
  - link de grupo: hasta 2,7 MB si no parara. Lo corta el tope de 20 envíos por minuto y vuelve
    a empezar al abrir la app.

  Con un solo link de contacto, en el peor caso son 20 MB en unas 3 horas; con varios links
  usados a la vez, menos. Por eso 016 va recién con los teléfonos en la 1.0.11.

Para cambiar el tope, sin volver a pegar nada (este ejemplo lo sube a 50 MB):

```sql
update public.relay_quota_config set bytes_per_day = 50 * 1024 * 1024;
```

El tope por hora también es de 20 MB. Mientras los dos valgan lo mismo corta el diario; si
subís el diario, el de la hora vuelve a repartirlo.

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
un día; con 016 cortan a los 20 MB, sólo para esa cuenta, y al día siguiente vuelve a publicar.
Borrar la cuenta y seguir con el mismo token, o cambiar la zona horaria en cada envío, ya no
da más lugar.
Las consultas de este instructivo se ejecutaron tal como están. **No se probó contra
producción** ni con la app hablándole a un servidor con el tope.

Para repetirlo: `tools/supabase-int/016.pglite.mjs` (el encabezado dice cómo) o, con Docker,
`scripts/supabase-int.sh 016 && npm run test:int`.
