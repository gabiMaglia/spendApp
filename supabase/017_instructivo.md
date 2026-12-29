# 017 · Avisos: tope de altas en UTC (T-432)

La aplicás vos en el SQL editor de Supabase. No muestra ni borra datos de nadie.

**Orden:** después de 013a y 013b, que ya están aplicadas. Es independiente de 016: se puede
pegar antes o después. No obliga a volver a pegar ninguna otra.

## 1. El paso

Pegar entero `017_push_zona_horaria.sql` y ejecutar. Si corta por `lock_timeout`, no quedó nada
a medias: volver a correrlo. Se puede correr más de una vez.

## 2. Verificación

```sql
select count(*) = 2
         and bool_and(coalesce('TimeZone=UTC' = any(proconfig), false))       as avisos_en_utc,
       has_function_privilege('authenticated',
         'public.register_push(text, text, text[], text)', 'execute')
         and not has_function_privilege('anon',
         'public.register_push(text, text, text[], text)', 'execute')         as permisos_bien
  from pg_proc
 where oid in ('public.register_push(text, text, text[], text)'::regprocedure,
               'public.purge_push()'::regprocedure);
```

Esperado: una fila, las dos columnas en `true`.

Por último, cerrar la app en un teléfono, cargar un gasto desde otro y ver que llega el aviso.

## 3. Qué nota la gente

Nada. La app registra el teléfono muy por debajo de 30 veces por hora.

## 4. Vuelta atrás

Pegar `017_rollback.sql`. La consulta de arriba pasa a dar `avisos_en_utc` = `false`.

## Si algún día se vuelve a pegar 013a o 013b

Volver a pegar también 017. Lo de siempre sigue igual: 013a además obliga a volver a pegar 015.

## Qué se probó

En un Postgres 17 embebido, no en Supabase. Sin 017, una misma cuenta entra 90 altas en una hora
usando tres zonas, y con la purga de por medio el tope no la frena. Con 017, 30 en los dos casos.
**No se probó contra producción.** Para repetirlo: `tools/supabase-int/017.pglite.mjs`.
