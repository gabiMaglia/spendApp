-- ---------------------------------------------------------------------------
-- 017 · El tope de altas de avisos no depende de la zona horaria  (T-432)
--
-- QUÉ ARREGLA
-- `register_push` deja 30 altas por hora y por cuenta, y `purge_push` borra las
-- horas ya cerradas. Las dos calculaban la hora en la zona de la sesión, y
-- PostgREST deja que quien pide la elija (`Prefer: timezone=`). Con zonas de media
-- hora se abrían ventanas de más, y la purga borraba la ventana en curso: el tope
-- no frenaba nada.
--
-- QUÉ HACE: fija UTC en esas dos funciones. No cambia su código, sus permisos, las
-- altas existentes ni los avisos.
--
-- Se pega a mano, después de 013a y 013b. No pide volver a pegar ninguna otra. Si
-- alguna vez se vuelve a pegar 013a o 013b, repetir ésta. Idempotente.
-- Instructivo: `017_instructivo.md`. Vuelta atrás: `017_rollback.sql`.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

do $$
begin
  if to_regprocedure('public.register_push(text, text, text[], text)') is null
     or to_regprocedure('public.purge_push()') is null then
    raise exception '017: falta correr 013a y 013b primero';
  end if;
end $$;

alter function public.register_push(text, text, text[], text) set timezone = 'UTC';
alter function public.purge_push() set timezone = 'UTC';

commit;
