# 016 · Tope diario del buzón (T-423): cómo aplicarla

La aplicás vos en el SQL editor de Supabase. No muestra ni borra contenido de nadie.

**Orden:** después de 014. No depende de 015. Si alguna vez volvés a pegar 011a o 014, hay
que volver a pegar 016. Conviene hacerlo cuando los teléfonos en uso ya tengan la 1.0.11:
las versiones anteriores repetían algunos envíos y escriben más de lo necesario.

## 1. Consulta previa (no modifica nada)

```sql
select coalesce(max(bytes), 0) <= 25 * 1024 * 1024  as se_puede_aplicar,
       pg_size_pretty(coalesce(max(bytes), 0))      as dia_mas_cargado,
       count(*)                                     as dias_medidos
  from public.relay_write_stats
 where role = 'authenticated';
```

Esperado: `se_puede_aplicar` = `true`. Mira el día en que más se escribió de los últimos 90,
sumando **todas** las cuentas. Si da `false`, **no seguir** y avisar: hay que ver si es uso
normal repartido entre mucha gente o una sola cuenta.

## 2. El paso

Pegar entero `016_tope_diario.sql` y ejecutar. Si dice `falta correr 014 primero`, aplicar
014 antes. Si corta por `lock_timeout`, no quedó nada a medias: volver a correrlo. Se puede
correr más de una vez.

## 3. Verificación posterior

```sql
select c.enforce and c.bytes_per_day = 52428800
         and position('bytes_per_day' in p.prosrc) > 0 as tope_diario_activo
  from public.relay_quota_config c, pg_proc p
 where p.oid = 'public.relay_enforce_quota()'::regprocedure;
```

Esperado: una fila, `true`.

Por último, abrir la app, cargar un gasto en un grupo compartido y ver que llega al otro
teléfono.

## 4. Para mirar cada tanto

```sql
select case when pg_database_size(current_database()) < 400 * 1024 * 1024
            then 'OK' else 'REVISAR' end                             as estado,
       pg_size_pretty(pg_database_size(current_database()))          as base_entera,
       pg_size_pretty(pg_total_relation_size('public.envelopes'))    as buzon,
       (select count(*) from public.relay_quota_daily d, public.relay_quota_config c
         where d.day = current_date and d.bytes > c.bytes_per_day * 0.8) as cuentas_cerca_del_tope;
```

Esperado: `OK` y `cuentas_cerca_del_tope` = 0. Los 400 MB son para el plan gratuito, que
incluye 500 MB de base; en uno pago se puede subir. Según su documentación, Supabase además
avisa por mail al pasarse de la cuota del plan.

## 5. Qué nota la gente

- **Uso normal:** nada. 50 MB por día es más que publicar varias veces un grupo de cientos de
  gastos.
- **Quien llegue al tope:** la app guarda todo en el teléfono y sigue recibiendo lo de los
  demás, pero lo suyo no sale hasta las 00:00 UTC (21:00 en Argentina). No pierde gastos.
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

- Muchas cuentas a la vez: cada una tiene su tope. Crear cuentas de invitado pide captcha y
  Supabase las limita por IP (Authentication → Rate Limits).
- Cuánto se lee del buzón: sólo se limita lo que se escribe.

## Qué se probó

En un Postgres embebido, no en Supabase: Docker no arrancaba en esta máquina. Se aplicaron
todas las migraciones, 016 dos veces, la vuelta atrás y 016 otra vez. Sin 016 entran 80 MB en
un día; con 016 cortan a los 50 MB, sólo para esa cuenta, y al día siguiente vuelve a publicar.
Las consultas de este instructivo se ejecutaron tal como están. **No se probó contra
producción** ni con la app hablándole a un servidor con el tope.

Para repetirlo: `tools/supabase-int/016.pglite.mjs` (el encabezado dice cómo) o, con Docker,
`scripts/supabase-int.sh 016 && npm run test:int`.
