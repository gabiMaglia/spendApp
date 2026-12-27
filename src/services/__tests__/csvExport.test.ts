import {
  csvField, toCsv, expensesToCsv, personalToCsv, csvFileName, montoPlano,
} from '../csvExport';
import type { Expense, Group, Payment, PersonalEntry } from '@/src/types/models';
import { monthLabel } from '@/src/utils/monthLabel';

// Mediodía local: las fechas del CSV son las del calendario del teléfono.
const DAY = new Date(2026, 7, 16, 12).getTime();

const NOMBRES: Record<string, string> = { ua: 'Ana', ub: 'Bob', mal: '=HYPERLINK("x")' };
const userName = (id: string) => NOMBRES[id] ?? id;
/** Devuelve la clave (y los parámetros) para ver qué se tradujo. */
const t = (k: string, o?: Record<string, string>) => (o ? `${k}(${Object.values(o).join('>')})` : k);
const groups = [{ id: 'g1', name: 'Viaje' } as Group];

const expense = (over: Partial<Expense> = {}): Expense => ({
  id: 'e1', groupId: 'g1', description: 'Cena', amount: 10000, currency: 'ARS',
  paidById: 'ua', splitMode: 'equal',
  splits: [{ userId: 'ua', amount: 5000, isPaid: false }, { userId: 'ub', amount: 5000, isPaid: false }],
  category: 'food', date: DAY, createdAt: DAY, createdById: 'ua', updatedAt: DAY, isDeleted: false,
  ...over,
});
const payment = (over: Partial<Payment> = {}): Payment => ({
  id: 'y1', groupId: 'g1', fromUserId: 'ub', toUserId: 'ua', amount: 2550, currency: 'ARS',
  date: DAY, createdAt: DAY, createdById: 'ub', updatedAt: DAY, isDeleted: false, ...over,
});
const entry = (over: Partial<PersonalEntry> = {}): PersonalEntry => ({
  id: 'p1', kind: 'expense', description: 'Café', amount: 500, currency: 'ARS',
  category: 'food', date: DAY, createdAt: DAY, updatedAt: DAY, isDeleted: false, ...over,
});

const grupos = (p: { expenses?: Expense[]; payments?: Payment[]; lang?: 'es' | 'en' | 'pt' }) =>
  expensesToCsv({ expenses: p.expenses ?? [], payments: p.payments ?? [], groups, userName, t, lang: p.lang ?? 'es' });
const personal = (entries: PersonalEntry[], lang: 'es' | 'en' | 'pt' = 'es') =>
  personalToCsv({ entries, userName, t, lang });
const filas = (csv: string | null) => csv!.slice(1).split('\r\n');

describe('csvField y toCsv', () => {
  it('entrecomilla todo lo que algún separador partiría', () => {
    expect(csvField('a;b')).toBe('"a;b"');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('a\tb')).toBe('"a\tb"');
    expect(csvField('a\nb')).toBe('"a\nb"');
    expect(csvField('El "Bodegón"')).toBe('"El ""Bodegón"""');
    expect(csvField(undefined)).toBe('');
  });

  it.each(['=1+1', '+5491100', '-2+3', '@SUM(A1)'])('neutraliza la fórmula %s', f => {
    expect(csvField(f)).toBe(`'${f}`);
  });

  it('neutraliza tab y retorno al principio', () => {
    expect(csvField('\t=1')).toBe(`"'\t'=1"`);
    expect(csvField('\r=1')).toBe(`"'\r'=1"`);
  });

  // Lector tolerante, como una planilla: parte por SU separador, y las comillas
  // sólo valen si la celda empieza con ellas.
  const celdasSegun = (csv: string, sep: string): string[] => {
    const out: string[] = [];
    let i = 0;
    while (i <= csv.length) {
      let v = '';
      if (csv[i] === '"') {
        for (i++; i < csv.length; i++) {
          if (csv[i] !== '"') v += csv[i];
          else if (csv[i + 1] === '"') { v += '"'; i++; } else { i++; break; }
        }
      }
      while (i < csv.length && csv[i] !== sep && csv[i] !== '\n' && csv[i] !== '\r') v += csv[i++];
      out.push(v);
      i++;
    }
    return out;
  };

  it.each([
    'x,=HYPERLINK(A1),y', 'x;=HYPERLINK(A1);y', 'x\t=1+1', 'x\n=1+1', 'x\r=1+1',
    'x, =1+1', 'x,"=1+1",y', 'x;"=1+1";y', 'x,\u00A0@SUM(A1)', ' =1+1', '\u00A0=1+1', '＝1+1', 'x,＝1+1',
    '\t=1+1', '\r\n=1+1', 'x,,=1', 'x,;=1',
  ])('ninguna celda arranca como fórmula, abra la planilla con el separador que abra: %j', texto => {
    for (const nuestro of [',', ';']) {
      const csv = toCsv([['a', texto, 'b']], nuestro).slice(1);
      for (const suyo of [',', ';', '\t']) {
        for (const celda of celdasSegun(csv, suyo)) expect(celda.trim()).not.toMatch(/^[=+\-@＝＋－＠]/);
      }
    }
  });

  it('un texto común con comas y guiones queda igual', () => {
    for (const s of ['Pan, leche y café', 'Ida - vuelta', 'Super 3x2 = oferta', 'ana@mail']) {
      expect(csvField(s).replace(/^"|"$/g, '')).toBe(s);
    }
  });

  it('un número negativo sigue siendo un número', () => {
    expect(csvField('-500')).toBe('-500');
    expect(csvField('-5,50', ';')).toBe('-5,50');
  });

  it('BOM, CRLF y el separador pedido', () => {
    const out = toCsv([['á', 'b'], ['1', '2']], ';');
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out.endsWith('á;b\r\n1;2')).toBe(true);
  });
});

describe('montoPlano', () => {
  it('es exacto, sin miles ni símbolo, con los decimales de la moneda', () => {
    expect(montoPlano(123456789, 'ARS', ',')).toBe('1234567,89');
    expect(montoPlano(5, 'USD', '.')).toBe('0.05');
    expect(montoPlano(-5, 'EUR', ',')).toBe('-0,05');
    expect(montoPlano(1500, 'CLP', ',')).toBe('1500');
    expect(montoPlano(100, 'PYG', '.')).toBe('100');
  });
});

describe('expensesToCsv', () => {
  it('en es/pt separa con «;» y coma decimal; en inglés, «,» y punto', () => {
    const es = filas(grupos({ expenses: [expense({ amount: 1050 })] }));
    expect(es[0].split(';')[0]).toBe('csv.col_date');
    expect(es[1]).toContain(';10,50;');
    expect(filas(grupos({ expenses: [expense({ amount: 1050 })], lang: 'pt' }))[1]).toContain(';10,50;');
    expect(filas(grupos({ expenses: [expense({ amount: 1050 })], lang: 'en' }))[1]).toContain(',10.50,');
  });

  it('una fila: fecha ISO local, tipo, grupo, moneda, categoría y reparto legible', () => {
    expect(filas(grupos({ expenses: [expense()] }))[1]).toBe(
      '2026-08-16;csv.type_expense;Viaje;Cena;categories.food;ARS;100,00;"Ana: 100,00";'
      + 'expense.split_mode_equal;"Ana: 50,00 · Bob: 50,00";',
    );
  });

  it('varios pagadores salen con su parte', () => {
    const out = grupos({ expenses: [expense({ payers: [{ userId: 'ua', amount: 6000 }, { userId: 'ub', amount: 4000 }] })] });
    expect(out).toContain('Ana: 60,00 · Bob: 40,00');
  });

  it('un pago entre miembros no se rotula como gasto', () => {
    expect(filas(grupos({ payments: [payment()] }))[1]).toBe(
      '2026-08-16;csv.type_payment;Viaje;csv.payment_description(Bob>Ana);;ARS;25,50;"Bob: 25,50";;"Ana: 25,50";',
    );
  });

  it('el gasto de traspaso tiene su propio tipo', () => {
    const out = grupos({ expenses: [expense({ id: 'tra_g1_ARS' })] });
    expect(out).toContain(';csv.type_transfer;');
    expect(out).not.toContain('csv.type_expense');
  });

  it('no mezcla monedas: cada fila lleva la suya', () => {
    const out = filas(grupos({ expenses: [expense(), expense({ id: 'e2', currency: 'CLP', amount: 900 })] }));
    expect(out[1]).toContain(';ARS;100,00;');
    expect(out[2]).toContain(';CLP;900;');
  });

  it('deja afuera los borrados y ordena por fecha', () => {
    const out = filas(grupos({
      expenses: [
        expense({ description: 'Tarde', date: DAY + 86400000 }),
        expense({ id: 'e2', description: 'Borrado', isDeleted: true }),
      ],
      payments: [payment({ note: 'Temprano' }), payment({ id: 'y2', note: 'Anulado', isDeleted: true })],
    }));
    expect(out).toHaveLength(3);
    expect(out[1]).toContain('Temprano');
    expect(out[2]).toContain('Tarde');
  });

  it('un nombre o descripción ajenos no se ejecutan', () => {
    const out = grupos({
      expenses: [expense({ description: '@cmd', paidById: 'mal', note: '=1+1' })],
    });
    expect(out).toContain(";'@cmd;");
    expect(out).toContain(`"'=HYPERLINK(""x""): 100,00"`);
    expect(out).toContain(";'=1+1");
  });

  it('sin registros no hay archivo', () => {
    expect(grupos({})).toBeNull();
    expect(grupos({ expenses: [expense({ isDeleted: true })] })).toBeNull();
  });
});

describe('personalToCsv', () => {
  it('el arrastre sale en el idioma de la exportación, no en el que se guardó (PLA-11)', () => {
    const e = entry({ kind: 'carryover', description: `Saldo de ${monthLabel('2026-07', 'es')}` });
    const fila = filas(personal([e], 'en'))[1].split(',');
    expect(fila[3]).toBe(`personal.carryover_description(${monthLabel('2026-07', 'en')})`);
  });

  it.each([
    [entry(), 'personal.kind_expense', '-5,00'],
    [entry({ kind: 'income' }), 'personal.kind_income', '5,00'],
    [entry({ kind: 'carryover', isPositiveCarryover: true }), 'personal.kind_carryover', '5,00'],
    [entry({ kind: 'carryover' }), 'personal.kind_carryover', '-5,00'],
    [entry({ id: 'rep_e9', kind: 'group_replicated' }), 'personal.kind_group', '-5,00'],
    [entry({ kind: 'payment_in' }), 'personal.kind_payment_in', '5,00'],
    [entry({ kind: 'payment_out' }), 'personal.kind_payment_out', '-5,00'],
  ])('rotula y firma %#', (e, tipo, monto) => {
    const fila = filas(personal([e]))[1].split(';');
    expect(fila[1]).toBe(tipo);
    expect(fila[6]).toBe(monto);
  });

  it('un cobro congelado, sin texto, se nombra por la contraparte', () => {
    const out = personal([entry({ kind: 'payment_in', description: '', counterpartId: 'ub', sourceGroupName: 'Viaje' })]);
    expect(filas(out)[1]).toContain(';Viaje;personal.payment_in_from(Bob);');
  });

  it('no exporta borrados ni réplicas viejas', () => {
    expect(personal([
      entry({ isDeleted: true }), entry({ id: 'uuid-viejo', kind: 'group_replicated' }),
    ])).toBeNull();
  });
});

describe('csvFileName', () => {
  it('prefijo y fecha local', () => {
    expect(csvFileName('gastos', new Date(2026, 7, 16, 23, 30).getTime())).toBe('hushsplit-gastos-2026-08-16.csv');
  });
});
