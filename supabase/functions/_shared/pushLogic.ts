// Lógica pura de las Edge Functions de push (ADR-018). Sin APIs de Deno: la
// testea Jest. Nada de acá conoce el contenido de un gasto ni de un grupo.

export type Lang = 'es' | 'en' | 'pt';

export interface TokenRow {
  token: string;
  lang: string;
}

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  collapseId: string;
  tag: string;
  // Mismo id que el canal que crea la app (src/services/push/canalAndroid.ts).
  channelId: string;
  ttl: number;
  priority: 'high';
}

export interface TicketRow {
  ticket_id: string;
  token: string;
}

export const EXPO_BATCH = 100;
export const RECEIPTS_BATCH = 1000;

const TEXTS: Record<Lang, { title: string; body: string }> = {
  es: { title: 'HushSplit', body: 'Hay novedades en uno de tus grupos' },
  en: { title: 'HushSplit', body: 'There is news in one of your groups' },
  pt: { title: 'HushSplit', body: 'Há novidades em um dos seus grupos' },
};

export function textFor(lang: string): { title: string; body: string } {
  return TEXTS[lang as Lang] ?? TEXTS.es;
}

// El trigger manda exactamente {"seq":N}; todo lo demás se ignora.
export function parseSeq(body: unknown): number | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const seq = (body as { seq?: unknown }).seq;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= 0) return null;
  return seq;
}

// Compara sin cortar en el primer byte distinto. Un secreto vacío o ausente
// nunca coincide (un deploy sin secreto no debe quedar abierto).
export function secretsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const largo = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < largo; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// En Android collapseId sólo junta mensajes en tránsito; `tag` es lo que
// reemplaza la notificación ya mostrada (en iOS lo hace collapseId).
export function buildMessages(rows: TokenRow[]): PushMessage[] {
  const vistos = new Set<string>();
  const out: PushMessage[] = [];
  for (const r of rows) {
    if (vistos.has(r.token)) continue;
    vistos.add(r.token);
    const { title, body } = textFor(r.lang);
    out.push({ to: r.token, title, body, collapseId: 'hs', tag: 'hs', channelId: 'novedades', ttl: 21600, priority: 'high' });
  }
  return out;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const errorOf = (v: Json): unknown => (isObj(v.details) ? v.details.error : undefined);

// Los tickets vienen en el mismo orden que los mensajes enviados.
export function readTickets(
  sent: { to: string }[],
  response: unknown,
): { tickets: TicketRow[]; deadTokens: string[] } {
  const out = { tickets: [] as TicketRow[], deadTokens: [] as string[] };
  if (!isObj(response) || !Array.isArray(response.data)) return out;
  response.data.forEach((t: unknown, i: number) => {
    const msg = sent[i];
    if (!msg || !isObj(t)) return;
    if (t.status === 'ok' && typeof t.id === 'string') {
      out.tickets.push({ ticket_id: t.id, token: msg.to });
    } else if (t.status === 'error' && errorOf(t) === 'DeviceNotRegistered') {
      out.deadTokens.push(msg.to);
    }
  });
  return out;
}

// Un ticket sin receipt todavía se deja para la próxima pasada (la purga de
// 24 h de la base lo borra si Expo nunca lo devuelve).
export function readReceipts(
  tickets: TicketRow[],
  response: unknown,
): { processedIds: string[]; deadTokens: string[] } {
  const out = { processedIds: [] as string[], deadTokens: [] as string[] };
  if (!isObj(response) || !isObj(response.data)) return out;
  for (const t of tickets) {
    const r = response.data[t.ticket_id];
    if (!isObj(r)) continue;
    out.processedIds.push(t.ticket_id);
    if (r.status === 'error' && errorOf(r) === 'DeviceNotRegistered') out.deadTokens.push(t.token);
  }
  return out;
}
