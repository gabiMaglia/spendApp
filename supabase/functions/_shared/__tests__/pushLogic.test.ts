import {
  buildMessages,
  chunk,
  parseSeq,
  readReceipts,
  readTickets,
  secretsEqual,
  textFor,
} from '../pushLogic.ts';

describe('parseSeq', () => {
  it('acepta un entero positivo', () => {
    expect(parseSeq({ seq: 42 })).toBe(42);
  });
  it.each([null, undefined, {}, { seq: '42' }, { seq: 1.5 }, { seq: -1 }, { seq: 0 }, { seq: null }, [], 'x', { seq: Number.MAX_SAFE_INTEGER + 2 }])(
    'rechaza %p',
    (body) => {
      expect(parseSeq(body)).toBeNull();
    },
  );
});

describe('secretsEqual', () => {
  it('iguales', () => expect(secretsEqual('abc123', 'abc123')).toBe(true));
  it('distintos del mismo largo', () => expect(secretsEqual('abc123', 'abc124')).toBe(false));
  it('distinto largo', () => {
    expect(secretsEqual('abc', 'abcd')).toBe(false);
    expect(secretsEqual('abcd', 'abc')).toBe(false);
  });
  it('nunca es verdadero si falta uno o es vacío', () => {
    expect(secretsEqual(null, 'x')).toBe(false);
    expect(secretsEqual('x', undefined)).toBe(false);
    expect(secretsEqual('', '')).toBe(false);
    expect(secretsEqual(undefined, undefined)).toBe(false);
  });
});

describe('textFor', () => {
  it('devuelve un texto distinto por idioma y cae a es', () => {
    const es = textFor('es');
    expect(textFor('en').body).not.toBe(es.body);
    expect(textFor('pt').body).not.toBe(es.body);
    expect(textFor('fr' as never)).toEqual(es);
  });
});

describe('buildMessages', () => {
  const rows = [
    { token: 'ExponentPushToken[aaaaaaaaaaaa]', lang: 'en' },
    { token: 'ExponentPushToken[bbbbbbbbbbbb]', lang: 'pt' },
    { token: 'ExponentPushToken[aaaaaaaaaaaa]', lang: 'en' },
  ];
  it('un mensaje por token, sin duplicar, con las opciones fijas', () => {
    const m = buildMessages(rows);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({
      to: 'ExponentPushToken[aaaaaaaaaaaa]',
      collapseId: 'hs',
      tag: 'hs',
      channelId: 'novedades',
      ttl: 21600,
      priority: 'high',
    });
    expect(m[0].body).toBe(textFor('en').body);
    expect(m[1].body).toBe(textFor('pt').body);
  });
  it('no lleva data ni nada del gasto', () => {
    const m = buildMessages(rows)[0] as unknown as Record<string, unknown>;
    expect(Object.keys(m).sort()).toEqual(['body', 'channelId', 'collapseId', 'priority', 'tag', 'title', 'to', 'ttl']);
  });
  it('lista vacía', () => expect(buildMessages([])).toEqual([]));
});

describe('chunk', () => {
  it('parte en lotes del tamaño pedido', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 100)).toEqual([]);
  });
});

describe('readTickets', () => {
  const msgs = [{ to: 'T1' }, { to: 'T2' }, { to: 'T3' }];
  it('empareja por posición, guarda ids ok y marca DeviceNotRegistered', () => {
    const r = readTickets(msgs, {
      data: [
        { status: 'ok', id: 'id-1' },
        { status: 'error', message: 'x', details: { error: 'DeviceNotRegistered' } },
        { status: 'error', message: 'y', details: { error: 'MessageRateExceeded' } },
      ],
    });
    expect(r.tickets).toEqual([{ ticket_id: 'id-1', token: 'T1' }]);
    expect(r.deadTokens).toEqual(['T2']);
  });
  it('respuesta mal formada o con errors no da nada', () => {
    expect(readTickets(msgs, { errors: [{}] })).toEqual({ tickets: [], deadTokens: [] });
    expect(readTickets(msgs, null)).toEqual({ tickets: [], deadTokens: [] });
    expect(readTickets(msgs, { data: 'x' })).toEqual({ tickets: [], deadTokens: [] });
  });
  it('ignora lo que sobre del lado de data', () => {
    const r = readTickets([{ to: 'T1' }], { data: [{ status: 'ok', id: 'a' }, { status: 'ok', id: 'b' }] });
    expect(r.tickets).toEqual([{ ticket_id: 'a', token: 'T1' }]);
  });
});

describe('readReceipts', () => {
  const tickets = [
    { ticket_id: 'a', token: 'T1' },
    { ticket_id: 'b', token: 'T2' },
    { ticket_id: 'c', token: 'T3' },
    { ticket_id: 'd', token: 'T4' },
  ];
  it('procesa ok y errores; deja los que Expo aún no tiene', () => {
    const r = readReceipts(tickets, {
      data: {
        a: { status: 'ok' },
        b: { status: 'error', details: { error: 'DeviceNotRegistered' } },
        c: { status: 'error', details: { error: 'MessageTooBig' } },
      },
    });
    expect(r.processedIds.sort()).toEqual(['a', 'b', 'c']);
    expect(r.deadTokens).toEqual(['T2']);
  });
  it('sin data no procesa nada', () => {
    expect(readReceipts(tickets, { errors: [{}] })).toEqual({ processedIds: [], deadTokens: [] });
    expect(readReceipts(tickets, undefined)).toEqual({ processedIds: [], deadTokens: [] });
  });
});
