import { handlePush, handleReceipts, type PushDb, type ExpoPort } from '../handlers.ts';

const SECRET = 's3cret';

function fakes(over: Partial<PushDb> = {}, expo: Partial<ExpoPort> = {}) {
  const db: jest.Mocked<PushDb> = {
    consumeSeq: jest.fn(async () => ({ topic: 'topic1' })),
    tokensForTopic: jest.fn(async () => [{ token: 'ExponentPushToken[aaaaaaaaaaaa]', lang: 'es' }]),
    insertTickets: jest.fn(async () => {}),
    deleteTokens: jest.fn(async () => {}),
    listTickets: jest.fn(async () => []),
    deleteTickets: jest.fn(async () => {}),
    ...over,
  } as never;
  const ex: jest.Mocked<ExpoPort> = {
    send: jest.fn(async () => ({ tickets: [{ ticket_id: 't1', token: 'ExponentPushToken[aaaaaaaaaaaa]' }], deadTokens: [] })),
    receipts: jest.fn(async () => ({ processedIds: [], deadTokens: [] })),
    ...expo,
  } as never;
  return { db, ex, deps: { secret: SECRET, db, expo: ex } };
}
const req = (body: unknown, secret: string | null = SECRET) => ({ method: 'POST', secret, body });

describe('handlePush', () => {
  it('flujo feliz: consume el seq, manda y guarda tickets', async () => {
    const { db, ex, deps } = fakes();
    const r = await handlePush(req({ seq: 7 }), deps);
    expect(r.status).toBe(204);
    await r.work;
    expect(db.consumeSeq).toHaveBeenCalledWith(7);
    expect(db.tokensForTopic).toHaveBeenCalledWith('topic1');
    expect(ex.send).toHaveBeenCalledTimes(1);
    expect(db.insertTickets).toHaveBeenCalledWith([{ ticket_id: 't1', token: 'ExponentPushToken[aaaaaaaaaaaa]' }]);
  });
  it('secreto malo: 401 y no toca nada', async () => {
    const { db, deps } = fakes();
    const r = await handlePush(req({ seq: 7 }, 'otro'), deps);
    expect(r.status).toBe(401);
    expect(db.consumeSeq).not.toHaveBeenCalled();
  });
  it('sin secreto configurado en la función: nunca autoriza', async () => {
    const { db, deps } = fakes();
    const r = await handlePush(req({ seq: 7 }, ''), { ...deps, secret: '' });
    expect(r.status).toBe(401);
    expect(db.consumeSeq).not.toHaveBeenCalled();
  });
  it('método distinto de POST: 204 sin hacer nada', async () => {
    const { db, deps } = fakes();
    const r = await handlePush({ method: 'GET', secret: SECRET, body: { seq: 1 } }, deps);
    expect(r.status).toBe(204);
    expect(db.consumeSeq).not.toHaveBeenCalled();
  });
  it('cuerpo sin seq entero: 204 sin consumir', async () => {
    const { db, deps } = fakes();
    for (const b of [{}, { seq: 'a' }, null]) {
      expect((await handlePush(req(b), deps)).status).toBe(204);
    }
    expect(db.consumeSeq).not.toHaveBeenCalled();
  });
  it('seq ya consumido o vencido: 204 sin mandar', async () => {
    const { db, ex, deps } = fakes({ consumeSeq: jest.fn(async () => null) });
    const r = await handlePush(req({ seq: 7 }), deps);
    expect(r.status).toBe(204);
    await r.work;
    expect(db.tokensForTopic).not.toHaveBeenCalled();
    expect(ex.send).not.toHaveBeenCalled();
  });
  it('sin tokens: no llama a Expo', async () => {
    const { ex, deps } = fakes({ tokensForTopic: jest.fn(async () => []) });
    await (await handlePush(req({ seq: 7 }), deps)).work;
    expect(ex.send).not.toHaveBeenCalled();
  });
  it('borra tokens que Expo declara muertos', async () => {
    const { db, deps } = fakes({}, { send: jest.fn(async () => ({ tickets: [], deadTokens: ['ExponentPushToken[dead0000000]'] })) });
    await (await handlePush(req({ seq: 7 }), deps)).work;
    expect(db.deleteTokens).toHaveBeenCalledWith(['ExponentPushToken[dead0000000]']);
    expect(db.insertTickets).not.toHaveBeenCalled();
  });
  it('si algo falla adentro, no tira (204 siempre)', async () => {
    const { deps } = fakes({ consumeSeq: jest.fn(async () => { throw new Error('db'); }) });
    const r = await handlePush(req({ seq: 7 }), deps);
    expect(r.status).toBe(204);
    await expect(r.work).resolves.toBeUndefined();
  });
});

describe('handleReceipts', () => {
  const tickets = [{ ticket_id: 'a', token: 'T1' }, { ticket_id: 'b', token: 'T2' }];
  it('borra tokens muertos y tickets procesados', async () => {
    const { db, deps } = fakes(
      { listTickets: jest.fn(async () => tickets) },
      { receipts: jest.fn(async () => ({ processedIds: ['a'], deadTokens: ['T1'] })) },
    );
    const r = await handleReceipts(req({}), deps);
    expect(r.status).toBe(204);
    await r.work;
    expect(db.deleteTokens).toHaveBeenCalledWith(['T1']);
    expect(db.deleteTickets).toHaveBeenCalledWith(['a']);
  });
  it('secreto malo: 401', async () => {
    const { db, deps } = fakes();
    expect((await handleReceipts(req({}, 'x'), deps)).status).toBe(401);
    expect(db.listTickets).not.toHaveBeenCalled();
  });
  it('sin tickets pendientes no llama a Expo', async () => {
    const { ex, deps } = fakes();
    await (await handleReceipts(req({}), deps)).work;
    expect(ex.receipts).not.toHaveBeenCalled();
  });
  it('si falla algo no tira', async () => {
    const { deps } = fakes({ listTickets: jest.fn(async () => { throw new Error('x'); }) });
    const r = await handleReceipts(req({}), deps);
    await expect(r.work).resolves.toBeUndefined();
  });
});
