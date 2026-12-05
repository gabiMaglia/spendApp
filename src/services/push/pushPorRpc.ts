import { getRelayClient } from '@/src/sync/adaptadores/supabase/relayClient';
import type { Idioma, ResultadoRpc } from './registroPush';

/**
 * Las dos RPC del push (013a/013b, ADR-018). Nunca lanzan: devuelven el `code`
 * de Postgres para que `registroPush` decida si reintentar (`22023` y `28000`
 * no se reintentan).
 */
async function llamar(fn: string, args: Record<string, unknown>): Promise<ResultadoRpc> {
  const supabase = getRelayClient();
  if (!supabase) return { ok: false, mensaje: 'not_configured' };
  try {
    const { error } = await supabase.rpc(fn, args);
    if (!error) return { ok: true };
    return { ok: false, code: error.code, mensaje: error.message };
  } catch (e) {
    return { ok: false, mensaje: e instanceof Error ? e.message : String(e) };
  }
}

export function registrarPushRpc(a: {
  secreto: string; token: string; topics: string[]; lang: Idioma;
}): Promise<ResultadoRpc> {
  return llamar('register_push', {
    p_reg_secret: a.secreto, p_token: a.token, p_topics: a.topics, p_lang: a.lang,
  });
}

export function desregistrarPushRpc(secreto: string): Promise<ResultadoRpc> {
  return llamar('unregister_push', { p_reg_secret: secreto });
}
