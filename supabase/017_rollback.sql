-- ---------------------------------------------------------------------------
-- Vuelta atrás de 017: el tope de altas de avisos vuelve a depender de la zona
-- horaria de quien pide. No toca las altas existentes.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

alter function public.register_push(text, text, text[], text) reset timezone;
alter function public.purge_push() reset timezone;

commit;
