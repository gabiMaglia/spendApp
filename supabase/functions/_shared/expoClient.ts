// Cliente mínimo de la Expo Push API. `fetch` y `sleep` se inyectan: así se
// testea sin red y sin esperar los backoffs.
import {
  chunk,
  EXPO_BATCH,
  type PushMessage,
  readReceipts,
  readTickets,
  RECEIPTS_BATCH,
  type TicketRow,
} from './pushLogic.ts';

type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

export interface ExpoClientOptions {
  fetch: FetchFn;
  baseUrl: string;
  accessToken?: string;
  sleep: (ms: number) => Promise<void>;
}

const INTENTOS = 4;
const BASE_MS = 500;

export function createExpoClient(opts: ExpoClientOptions) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (opts.accessToken) headers.Authorization = `Bearer ${opts.accessToken}`;

  // Reintenta red, 429 y 5xx con backoff exponencial; un 4xx es definitivo.
  // Nunca tira: un lote perdido se pierde, el aviso no vale reventar la función.
  async function post(path: string, body: unknown): Promise<unknown | null> {
    for (let i = 0; i < INTENTOS; i++) {
      try {
        const r = await opts.fetch(`${opts.baseUrl}/${path}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        });
        if (r.ok) return await r.json();
        if (r.status !== 429 && r.status < 500) return null;
      } catch {
        // error de red: se reintenta
      }
      if (i < INTENTOS - 1) await opts.sleep(BASE_MS * 2 ** i);
    }
    return null;
  }

  return {
    async send(messages: PushMessage[]) {
      const tickets: TicketRow[] = [];
      const deadTokens: string[] = [];
      for (const lote of chunk(messages, EXPO_BATCH)) {
        const r = readTickets(lote, await post('send', lote));
        tickets.push(...r.tickets);
        deadTokens.push(...r.deadTokens);
      }
      return { tickets, deadTokens };
    },
    async receipts(tickets: TicketRow[]) {
      const processedIds: string[] = [];
      const deadTokens: string[] = [];
      for (const lote of chunk(tickets, RECEIPTS_BATCH)) {
        const r = readReceipts(lote, await post('getReceipts', { ids: lote.map((t) => t.ticket_id) }));
        processedIds.push(...r.processedIds);
        deadTokens.push(...r.deadTokens);
      }
      return { processedIds, deadTokens };
    },
  };
}
