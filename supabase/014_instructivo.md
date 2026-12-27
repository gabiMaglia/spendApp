# 014 · Topes del buzón (T-319, SEG-2): cómo aplicarla

La aplica el PO en el SQL editor de Supabase. Nada de esto muestra contenido de sobres.
No hace falta una versión nueva de la app: 1.0.7 y 1.0.9 ya mandan valores muy por debajo.

## 1. Consulta previa (no modifica nada)

```sql
select count(*)                                               as filas,
       max(octet_length(topic))                               as max_topic,
       max(octet_length(sender))                              as max_sender,
       max(octet_length(ckey))                                as max_ckey,
       count(*) filter (where octet_length(topic)  > 128)     as topic_pasados,
       count(*) filter (where octet_length(sender) > 128)     as sender_pasados,
       count(*) filter (where octet_length(ckey)   > 128)     as ckey_pasados
  from public.envelopes;
```

Esperado: `max_topic` 64 (puede ser menor o igual a 128), `max_sender` menor a 40,
`max_ckey` 64 o nulo, y los tres `*_pasados` en 0. Si alguno no da 0, **no seguir**:
o alguien ya está abusando del buzón, o la app manda algo que no se midió.

Anotá también los permisos actuales, para compararlos después:

```sql
select has_function_privilege('anon', 'public.fetch_since(text,bigint,text,integer)', 'execute') as anon,
       has_function_privilege('authenticated', 'public.fetch_since(text,bigint,text,integer)', 'execute') as autenticado;
```

Esperado: `anon` = `false`, `autenticado` = `true`.

## 2. El paso

Pegar entero `014_buzon_topes.sql` y ejecutar. Si corta por `lock_timeout`, no quedó nada
a medias: volver a correrlo. Se puede correr más de una vez.

## 3. Verificación posterior

```sql
select conname, convalidated from pg_constraint
 where conrelid = 'public.envelopes'::regclass and conname like 'envelopes\_%\_max'
 order by 1;
```

Esperado: tres filas (`envelopes_ckey_max`, `envelopes_sender_max`, `envelopes_topic_max`), las tres `false`.

```sql
select proname,
       count(*) over (partition by proname)              as versiones,
       position('octet_length(new.sender)' in prosrc) > 0
         or position('octet_length(e.sender)' in prosrc) > 0 as cuenta_sender
  from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('fetch_since', 'relay_enforce_quota')
 order by 1;
```

Esperado: dos filas, `versiones` 1 y `cuenta_sender` `true` en ambas. La consulta de permisos
del paso 1 tiene que dar lo mismo que antes.

Prueba del rechazo (no deja nada escrito):

```sql
begin;
insert into public.envelopes (topic, payload, sender) values ('prueba-014', 'x', repeat('a', 129));
rollback;
```

Esperado: error `violates check constraint "envelopes_sender_max"`. Después ejecutar `rollback;`
si el editor quedó en la transacción abortada.

Por último, abrir la app, cargar un gasto en un grupo compartido y ver que llega al otro teléfono.

## 4. Opcional, a los 30 días o más

Las filas anteriores ya habrán vencido. Validar no bloquea lecturas ni escrituras:

```sql
alter table public.envelopes validate constraint envelopes_topic_max;
alter table public.envelopes validate constraint envelopes_sender_max;
alter table public.envelopes validate constraint envelopes_ckey_max;
```

## 5. Vuelta atrás

Pegar `014_rollback.sql`: saca los tres topes y devuelve las dos funciones a la versión de 011a.
No re-correr 011a para esto (le devolvería permisos a `anon`). No se borra ningún dato.

Para comprobar que volvió:

```sql
select count(*) as topes
  from pg_constraint
 where conrelid = 'public.envelopes'::regclass and conname like 'envelopes\_%\_max';
```

Esperado: `topes` = 0. La consulta de permisos del paso 1 tiene que dar `false` y `true`.

## Qué se probó

Contra un Supabase local en Docker, el 2026-12-26: aplicarla, aplicarla dos veces,
deshacerla y volver a aplicarla, más los tests de integración. **No se probó contra
producción.** Para repetirlo:

```sh
scripts/supabase-int.sh 014 && npm run test:int
```
