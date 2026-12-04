import { createPushDb } from '../pushDb.ts';

// Cliente falso que anota la cadena de llamadas y resuelve con `result`.
function fakeClient(result: { data?: unknown; error?: unknown }) {
  const log: unknown[][] = [];
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'update', 'insert', 'delete', 'eq', 'gt', 'in', 'limit', 'order']) {
    chain[m] = (...a: unknown[]) => (log.push([m, ...a]), chain);
  }
  chain.then = (ok: (v: unknown) => unknown) => ok({ data: result.data ?? null, error: result.error ?? null });
  const client = { from: (t: string) => (log.push(['from', t]), chain) };
  return { client: client as never, log };
}
const now = () => Date.parse('2026-12-03T12:00:00.000Z');

describe('createPushDb', () => {
  it('los borrados por lista van en lotes de 100', async () => {
    const { client, log } = fakeClient({});
    await createPushDb(client, now).deleteTickets(Array.from({ length: 250 }, (_, i) => `i${i}`));
    expect(log.filter((l) => l[0] === 'in')).toHaveLength(3);
  });
  it('consumeSeq: una sola sentencia con seq y ventana de 2 min', async () => {
    const { client, log } = fakeClient({ data: [{ topic: 'tt', last_sent_at: 'x' }] });
    const r = await createPushDb(client, now).consumeSeq(5);
    expect(r).toEqual({ topic: 'tt' });
    expect(log).toContainEqual(['from', 'push_throttle']);
    expect(log).toContainEqual(['update', { seq: null }]);
    expect(log).toContainEqual(['eq', 'seq', 5]);
    expect(log).toContainEqual(['gt', 'last_sent_at', '2026-12-03T11:58:00.000Z']);
  });
  it('consumeSeq: sin fila devuelve null', async () => {
    const { client } = fakeClient({ data: [] });
    expect(await createPushDb(client, now).consumeSeq(5)).toBeNull();
  });
  it('consumeSeq: error de la base tira (lo calla el handler)', async () => {
    const { client } = fakeClient({ error: { message: 'x' } });
    await expect(createPushDb(client, now).consumeSeq(5)).rejects.toBeDefined();
  });
  it('tokensForTopic: sólo vigentes', async () => {
    const { client, log } = fakeClient({ data: [{ token: 'a', lang: 'es' }] });
    expect(await createPushDb(client, now).tokensForTopic('tt')).toEqual([{ token: 'a', lang: 'es' }]);
    expect(log).toContainEqual(['eq', 'topic', 'tt']);
    expect(log).toContainEqual(['gt', 'expires_at', '2026-12-03T12:00:00.000Z']);
  });
  it('insertTickets usa insert y deleteTokens/deleteTickets usan in', async () => {
    const { client, log } = fakeClient({});
    const db = createPushDb(client, now);
    await db.insertTickets([{ ticket_id: 'a', token: 't' }]);
    await db.deleteTokens(['t']);
    await db.deleteTickets(['a']);
    expect(log).toContainEqual(['insert', [{ ticket_id: 'a', token: 't' }]]);
    expect(log).toContainEqual(['in', 'token', ['t']]);
    expect(log).toContainEqual(['in', 'ticket_id', ['a']]);
  });
});
