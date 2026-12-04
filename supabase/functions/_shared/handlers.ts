// Orquestación de `push` y `push-receipts` sobre puertos (db y Expo), para
// testearla sin Deno ni red. Nunca se loguean tokens, topics ni secretos.
import type { createExpoClient } from './expoClient.ts';
import { buildMessages, parseSeq, secretsEqual, type TicketRow, type TokenRow } from './pushLogic.ts';

export interface PushDb {
  /** Consume el seq una sola vez; null si ya se usó o pasaron más de 2 min. */
  consumeSeq(seq: number): Promise<{ topic: string } | null>;
  tokensForTopic(topic: string): Promise<TokenRow[]>;
  insertTickets(rows: TicketRow[]): Promise<void>;
  deleteTokens(tokens: string[]): Promise<void>;
  listTickets(limit: number): Promise<TicketRow[]>;
  deleteTickets(ids: string[]): Promise<void>;
}

export type ExpoPort = Pick<ReturnType<typeof createExpoClient>, 'send' | 'receipts'>;

export interface Deps {
  secret: string;
  db: PushDb;
  expo: ExpoPort;
}

export interface Req {
  method: string;
  secret: string | null;
  body: unknown;
}

/** `work` sigue corriendo después de responder (EdgeRuntime.waitUntil). */
export interface Out {
  status: 204 | 401;
  work?: Promise<void>;
}

const MAX_TICKETS_POR_PASADA = 2000;

// Un fallo interno no cambia la respuesta: el trigger no puede hacer nada con él.
const quiet = (f: () => Promise<void>): Promise<void> => f().catch(() => {});

export async function handlePush(req: Req, deps: Deps): Promise<Out> {
  if (req.method !== 'POST') return { status: 204 };
  if (!secretsEqual(req.secret, deps.secret)) return { status: 401 };
  const seq = parseSeq(req.body);
  if (seq === null) return { status: 204 };
  return {
    status: 204,
    work: quiet(async () => {
      const fila = await deps.db.consumeSeq(seq);
      if (!fila) return;
      const messages = buildMessages(await deps.db.tokensForTopic(fila.topic));
      if (messages.length === 0) return;
      const { tickets, deadTokens } = await deps.expo.send(messages);
      if (tickets.length) await deps.db.insertTickets(tickets);
      if (deadTokens.length) await deps.db.deleteTokens(deadTokens);
    }),
  };
}

export async function handleReceipts(req: Req, deps: Deps): Promise<Out> {
  if (req.method !== 'POST') return { status: 204 };
  if (!secretsEqual(req.secret, deps.secret)) return { status: 401 };
  return {
    status: 204,
    work: quiet(async () => {
      const tickets = await deps.db.listTickets(MAX_TICKETS_POR_PASADA);
      if (tickets.length === 0) return;
      const { processedIds, deadTokens } = await deps.expo.receipts(tickets);
      if (deadTokens.length) await deps.db.deleteTokens(deadTokens);
      if (processedIds.length) await deps.db.deleteTickets(processedIds);
    }),
  };
}
