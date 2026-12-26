-- ---------------------------------------------------------------------------
-- 015 · ROLLBACK: la baja del push vuelve a exigir sesión (como en 013a).
-- Idempotente.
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
  if auth.uid() is null then
    raise exception 'unregister_push: sin sesión' using errcode = '28000';
  end if;
  if p_reg_secret is null or p_reg_secret = '' then
    return;
  end if;
  delete from public.push_tokens
   where reg_id = encode(sha256(convert_to(p_reg_secret, 'UTF8')), 'hex');
end;
$$;

revoke all on function public.unregister_push(text) from public, anon;
grant execute on function public.unregister_push(text) to authenticated;

commit;

notify pgrst, 'reload schema';
