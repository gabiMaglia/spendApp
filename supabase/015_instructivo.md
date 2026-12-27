# 015 · La baja de avisos no exige sesión (T-321, SEG-6): cómo aplicarla

La aplica el PO en el SQL editor de Supabase, después de 013a. Es independiente de 014:
se pueden correr en cualquier orden. Nada de esto muestra tokens ni secretos.
No hace falta una versión nueva de la app: la anterior sigue dándose de baja como hoy.

## 1. Consulta previa (no modifica nada)

```sql
select has_function_privilege('anon', 'public.unregister_push(text)', 'execute')          as anon,
       has_function_privilege('authenticated', 'public.unregister_push(text)', 'execute') as autenticado;
```

Esperado: `anon` = `false`, `autenticado` = `true`. Si dice que la función no existe,
**no seguir**: falta 013a. Si `anon` ya da `true`, 015 ya está aplicada.

Anotá también cuántas altas hay, para compararlas después:

```sql
select count(*) as altas from public.push_tokens;
```

## 2. El paso

Pegar entero `015_baja_push_sin_sesion.sql` y ejecutar. Si corta por `lock_timeout`, no quedó
nada a medias: volver a correrlo. Se puede correr más de una vez.

## 3. Verificación posterior

La primera consulta del paso 1 ahora tiene que dar `true` y `true`.

Prueba de que un secreto inventado no borra nada (no deja nada escrito):

```sql
begin;
set local role anon;
select public.unregister_push(repeat('x', 64));
reset role;
select count(*) as altas from public.push_tokens;
rollback;
```

Esperado: ningún error y el mismo número de altas que en el paso 1 (puede variar si en ese
momento alguien abrió la app o cerró sesión).

Por último, con la app cerrada en un teléfono, cargar un gasto desde el otro y ver que el
aviso sigue llegando.

## 4. Ojo con 013a

Volver a pegar `013a_push_tablas.sql` deshace 015. Si alguna vez se re-pega, hay que volver a
pegar 015 después.

## 5. Vuelta atrás

Pegar `015_rollback.sql`: la baja vuelve a exigir sesión. No se borra ningún dato. La primera
consulta del paso 1 tiene que volver a dar `false` y `true`.

## Qué se probó

Contra un Supabase local en Docker: la baja sin sesión con el secreto propio borra sólo lo
suyo, y con uno ajeno no borra nada ni da error (`push.int.test.ts`). **No se probó contra
producción.** Para repetirlo:

```sh
scripts/supabase-int.sh 013 && npm run test:int
```
