-- ---------------------------------------------------------------------------
-- 015 · La baja del push no exige sesión  (T-321, SEG-6)
--
-- Se pega a mano, después de 013a. Cerrar sesión sin internet dejaba el alta
-- viva hasta 30 días: cuando vuelve la red la app ya no tiene sesión y no puede
-- darse de baja. La prueba de propiedad es el `reg_secret` (32 bytes al azar
-- por instalación; acá sólo se guarda su hash), no la cuenta.
--
-- Qué se abre: con la clave pública, borrar las filas de UN secreto que ya hay
-- que conocer. Ni leer, ni dar de alta.
--
-- La app anterior sigue igual (llama con sesión). La app nueva sin esta
-- migración reintenta cuando alguien vuelve a tener sesión.
-- ROLLBACK: `015_rollback.sql`. Idempotente.
-- ---------------------------------------------------------------------------

begin;
set local lock_timeout = '3s';

create or replace function public.unregister_push(p_reg_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_reg_secret is null or length(p_reg_secret) not between 32 and 256 then
    return;
  end if;
  delete from public.push_tokens
   where reg_id = encode(sha256(convert_to(p_reg_secret, 'UTF8')), 'hex');
end;
$$;

revoke all on function public.unregister_push(text) from public;
grant execute on function public.unregister_push(text) to anon, authenticated;

commit;

notify pgrst, 'reload schema';
