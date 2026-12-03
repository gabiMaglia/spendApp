-- ---------------------------------------------------------------------------
-- 013 · ROLLBACK del push  (T-297 · ADR-018)
--
-- Apaga el timbre: saca el trigger y los dos crons. NO toca `publish_envelope`:
-- queda la de 7 argumentos (con el trigger fuera, `p_notify` es inocuo). Recrear
-- la de 6 dejaría dos sobrecargas y PGRST203 en toda publicación por nombre; y
-- borrar la de 7 rompería a los clientes que ya mandan `p_notify`.
--
-- Las tablas `push_*` y las RPC quedan (sin trigger no hacen nada). Si además
-- hay que borrarlas: drop table public.push_tokens, public.push_throttle,
-- public.push_reg_quota, public.push_tickets cascade; y las funciones
-- register_push, unregister_push, relay_push_bell, purge_push, push_receipts_tick.
--
-- Idempotente.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

drop trigger if exists envelopes_zz_push on public.envelopes;

select cron.unschedule('purge_push')
  where exists (select 1 from cron.job where jobname = 'purge_push');
select cron.unschedule('push_receipts')
  where exists (select 1 from cron.job where jobname = 'push_receipts');

commit;
