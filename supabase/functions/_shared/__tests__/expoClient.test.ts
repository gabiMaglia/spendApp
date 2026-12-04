import { createExpoClient } from '../expoClient.ts';

const res = (status: number, json: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => json });

function setup(responses: (ReturnType<typeof res> | Error)[]) {
  const calls: { url: string; init: { headers: Record<string, string>; body: string } }[] = [];
  const sleeps: number[] = [];
  const fetchFn = jest.fn(async (url: string, init: never) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return r ?? res(200, { data: [] });
  });
  const client = createExpoClient({
    fetch: fetchFn as never,
    baseUrl: 'http://expo.test/api',
    accessToken: 'tok',
    sleep: async (ms) => void sleeps.push(ms),
  });
  return { client, calls, sleeps, fetchFn };
}

const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ to: `T${i}` }));

describe('send', () => {
  it('lotes de 100 y manda Authorization', async () => {
    const { client, calls } = setup([
      res(200, { data: msgs(100).map((_, i) => ({ status: 'ok', id: `a${i}` })) }),
      res(200, { data: msgs(50).map((_, i) => ({ status: 'ok', id: `b${i}` })) }),
    ]);
    const out = await client.send(msgs(150) as never);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('http://expo.test/api/send');
    expect(JSON.parse(calls[0].init.body)).toHaveLength(100);
    expect(JSON.parse(calls[1].init.body)).toHaveLength(50);
    expect(calls[0].init.headers.Authorization).toBe('Bearer tok');
    expect(out.tickets).toHaveLength(150);
  });
  it('reintenta con backoff ante 429 y 5xx', async () => {
    const { client, sleeps, fetchFn } = setup([res(429, {}), res(503, {}), res(200, { data: [{ status: 'ok', id: 'x' }] })]);
    const out = await client.send(msgs(1) as never);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([500, 1000]);
    expect(out.tickets).toEqual([{ ticket_id: 'x', token: 'T0' }]);
  });
  it('reintenta ante error de red y se rinde tras 4 intentos sin tirar', async () => {
    const { client, fetchFn } = setup([new Error('r'), new Error('r'), new Error('r'), new Error('r')]);
    const out = await client.send(msgs(1) as never);
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(out).toEqual({ tickets: [], deadTokens: [] });
  });
  it('un 4xx no se reintenta', async () => {
    const { client, fetchFn } = setup([res(400, { errors: [{}] })]);
    await client.send(msgs(1) as never);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
  it('un lote caído no frena a los otros', async () => {
    const { client } = setup([res(400, {}), res(200, { data: [{ status: 'ok', id: 'z' }] })]);
    const out = await client.send(msgs(101) as never);
    expect(out.tickets).toEqual([{ ticket_id: 'z', token: 'T100' }]);
  });
  it('sin access token no manda Authorization', async () => {
    const calls: Record<string, string>[] = [];
    const c = createExpoClient({
      fetch: (async (_u: string, i: { headers: Record<string, string> }) => (calls.push(i.headers), res(200, { data: [] }))) as never,
      baseUrl: 'http://x',
      sleep: async () => {},
    });
    await c.send(msgs(1) as never);
    expect(calls[0].Authorization).toBeUndefined();
  });
});

describe('receipts', () => {
  it('consulta por lotes de 1000 y junta procesados y tokens muertos', async () => {
    const { client, calls } = setup([
      res(200, { data: { t1: { status: 'ok' } } }),
      res(200, { data: { t1001: { status: 'error', details: { error: 'DeviceNotRegistered' } } } }),
    ]);
    const tickets = Array.from({ length: 1001 }, (_, i) => ({ ticket_id: `t${i + 1}`, token: `K${i + 1}` }));
    const out = await client.receipts(tickets);
    expect(calls[0].url).toBe('http://expo.test/api/getReceipts');
    expect(JSON.parse(calls[0].init.body).ids).toHaveLength(1000);
    expect(out.processedIds.sort()).toEqual(['t1', 't1001']);
    expect(out.deadTokens).toEqual(['K1001']);
  });
});
