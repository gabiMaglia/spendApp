// Adaptador de PushDb sobre supabase-js. Los grants de service_role (013a) son
// exactos: push_tokens select/delete, push_tickets select/insert/delete,
// push_throttle select/update. Nada de upsert ni de leer envelopes.
import type { PushDb } from './handlers.ts';
import { chunk } from './pushLogic.ts';

// Lo mínimo de supabase-js que se usa, para no atar el módulo al paquete.
// deno-lint-ignore no-explicit-any
type Client = { from(table: string): any };

const VENTANA_SEQ_MS = 2 * 60 * 1000;
const MAX_TOKENS = 500;
// Los `in.(…)` van en la URL de PostgREST: lotes chicos para no pasar su tope.
const LOTE_IN = 100;

async function run(q: PromiseLike<{ data: unknown; error: unknown }>) {
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

export function createPushDb(client: Client, now: () => number = Date.now): PushDb {
  return {
    async consumeSeq(seq) {
      const desde = new Date(now() - VENTANA_SEQ_MS).toISOString();
      const rows = (await run(
        client.from('push_throttle').update({ seq: null }).eq('seq', seq).gt('last_sent_at', desde).select('topic,last_sent_at'),
      )) as { topic: string }[] | null;
      return rows && rows.length > 0 ? { topic: rows[0].topic } : null;
    },
    async tokensForTopic(topic) {
      const ahora = new Date(now()).toISOString();
      const rows = await run(
        client.from('push_tokens').select('token,lang').eq('topic', topic).gt('expires_at', ahora).limit(MAX_TOKENS),
      );
      return (rows as { token: string; lang: string }[] | null) ?? [];
    },
    async insertTickets(rows) {
      await run(client.from('push_tickets').insert(rows));
    },
    async deleteTokens(tokens) {
      for (const l of chunk(tokens, LOTE_IN)) await run(client.from('push_tokens').delete().in('token', l));
    },
    async listTickets(limit) {
      const rows = await run(client.from('push_tickets').select('ticket_id,token').order('created_at').limit(limit));
      return (rows as { ticket_id: string; token: string }[] | null) ?? [];
    },
    async deleteTickets(ids) {
      for (const l of chunk(ids, LOTE_IN)) await run(client.from('push_tickets').delete().in('ticket_id', l));
    },
  };
}
