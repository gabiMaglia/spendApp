import type { CurrencyCode, AppLang } from '@/src/constants/currencies';
import { getCurrency } from '@/src/constants/currencies';
import { expensePayers } from '@/src/algorithms/payers';
import { pagosQueCuentan } from '@/src/algorithms/settlementStatus';
import { esGastoDeTraspaso } from '@/src/algorithms/traspaso';
import { unirMovimientos } from '@/src/algorithms/unirMovimientos';
import { descripcionDeEntrada } from '@/src/screens/personal/utils/descripcionDeEntrada';
import type { Expense, Group, Payment, PersonalEntry, PersonalEntryKind } from '@/src/types/models';

/**
 * Export a CSV para mirar los números en Excel o Google Sheets (T-323). No se
 * puede restaurar: para eso está el respaldo `.hushsplit`. Sólo salen registros
 * guardados, nunca los que las pantallas calculan.
 *
 * El formato sigue al idioma de la app: en es/pt, «;» y coma decimal (con «,»
 * de separador, Excel en esos idiomas deja todo en una columna); en inglés, «,»
 * y punto. Montos sin símbolo ni miles, para que la planilla los sume. BOM
 * porque sin él Excel rompe los acentos.
 */

const BOM = '\uFEFF';

export type Traductor = (clave: string, params?: Record<string, string>) => string;
type Comunes = { userName: (id: string) => string; t: Traductor; lang: AppLang };

const formatoDe = (lang: AppLang) =>
  lang === 'en' ? { sep: ',', decimal: '.' } : { sep: ';', decimal: ',' };

// Dónde podría empezar una celda y lo que la volvería fórmula. No alcanza con el
// principio del texto ni con entrecomillar: si la planilla usa otro separador que
// el nuestro, las comillas quedan en el medio de la celda y no protegen, así que
// en «x,=HYPERLINK(…)» la coma sí abre una celda. Incluye espacios y comillas
// antes del signo, y los signos de ancho completo.
const POSIBLE_FORMULA = /(^[^\S\t\r\n]*|[,;\t\r\n](?:[^\S\t\r\n]|")*)(?=[=+\-@＝＋－＠])/g;

export function csvField(value: unknown, sep = ','): string {
  let s = value === null || value === undefined ? '' : String(value);
  // Texto ajeno que la planilla ejecutaría como fórmula. Un negativo no lo es.
  if (!/^-\d+([.,]\d+)?$/.test(s)) {
    s = s.replace(POSIBLE_FORMULA, (_, antes: string) => {
      const corte = /^[,;\t\r\n]/.test(antes) ? 1 : 0;
      return `${antes.slice(0, corte)}'${antes.slice(corte)}`;
    });
    if (/^[\t\r\n]/.test(s)) s = `'${s}`;
  }
  if (s.includes('"') || /[\n\r\t;]/.test(s) || (s.includes(',') && !/^-?\d+,\d+$/.test(s)) || s.includes(sep)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function toCsv(rows: unknown[][], sep = ','): string {
  return BOM + rows.map(r => r.map(c => csvField(c, sep)).join(sep)).join('\r\n');
}

/** Desde el entero en menor unidad, sin pasar por flotantes. */
export function montoPlano(minor: number, code: CurrencyCode, decimal: string): string {
  const { decimals } = getCurrency(code);
  const signo = minor < 0 ? '-' : '';
  const digitos = String(Math.abs(minor)).padStart(decimals + 1, '0');
  if (decimals === 0) return signo + digitos;
  return `${signo}${digitos.slice(0, -decimals)}${decimal}${digitos.slice(-decimals)}`;
}

/** La fecha del calendario del teléfono, `AAAA-MM-DD`. */
function fechaIso(ts: number): string {
  const d = new Date(ts);
  const dos = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

// Claves enteras: el guard de claves muertas no sigue las armadas por partes.
const COLUMNAS = [
  'csv.col_date', 'csv.col_type', 'csv.col_group', 'csv.col_description',
  'csv.col_category', 'csv.col_currency', 'csv.col_amount',
];

function archivo(encabezado: string[], filas: { date: number; celdas: string[] }[], sep: string) {
  if (filas.length === 0) return null;
  const ordenadas = [...filas].sort((a, b) => a.date - b.date);
  return toCsv([encabezado, ...ordenadas.map(f => f.celdas)], sep);
}

// El traspaso de saldo entre grupos no es un consumo (T-311).
const tipoDeGasto = (e: Expense, groups: readonly Group[]) =>
  (esGastoDeTraspaso(e, groups) ? 'csv.type_transfer' : 'csv.type_expense');

/** Gastos y pagos de los grupos. `null` si no hay nada que exportar. */
export function expensesToCsv({
  expenses, payments, groups, userName, t, lang,
}: Comunes & { expenses: readonly Expense[]; payments: readonly Payment[]; groups: readonly Group[] }): string | null {
  const { sep, decimal } = formatoDe(lang);
  const nombreDeGrupo = (id: string) => groups.find(g => g.id === id)?.name ?? '';
  const partes = (lista: readonly { userId: string; amount: number }[], code: CurrencyCode) =>
    lista.map(p => `${userName(p.userId)}: ${montoPlano(p.amount, code, decimal)}`).join(' · ');

  const gastos = expenses.filter(e => !e.isDeleted).map(e => ({
    date: e.date,
    celdas: [
      fechaIso(e.date), t(tipoDeGasto(e, groups)), nombreDeGrupo(e.groupId), e.description,
      t(`categories.${e.category}`), e.currency, montoPlano(e.amount, e.currency, decimal),
      partes(expensePayers(e), e.currency), t(`expense.split_mode_${e.splitMode}`),
      partes(e.splits, e.currency), e.note ?? '',
    ],
  }));

  const pagos = groups.flatMap(g => pagosQueCuentan(payments, g)).map(p => ({
    date: p.date,
    celdas: [
      fechaIso(p.date), t('csv.type_payment'), nombreDeGrupo(p.groupId),
      t('csv.payment_description', { from: userName(p.fromUserId), to: userName(p.toUserId) }),
      '', p.currency, montoPlano(p.amount, p.currency, decimal),
      partes([{ userId: p.fromUserId, amount: p.amount }], p.currency), '',
      partes([{ userId: p.toUserId, amount: p.amount }], p.currency), p.note ?? '',
    ],
  }));

  const encabezado = [
    ...COLUMNAS, 'csv.col_paid_by', 'csv.col_split_mode', 'csv.col_shares', 'csv.col_note',
  ].map(c => t(c));
  return archivo(encabezado, [...gastos, ...pagos], sep);
}

const ROTULO: Record<PersonalEntryKind, string> = {
  expense:          'personal.kind_expense',
  income:           'personal.kind_income',
  group_replicated: 'personal.kind_group',
  carryover:        'personal.kind_carryover',
  payment_out:      'personal.kind_payment_out',
  payment_in:       'personal.kind_payment_in',
};

/** Con el signo que muestra Personal, así la columna se puede sumar. */
function montoConSigno(e: PersonalEntry): number {
  const entra = e.kind === 'income' || e.kind === 'payment_in'
    || (e.kind === 'carryover' && e.isPositiveCarryover === true);
  return entra ? e.amount : -e.amount;
}

/** Movimientos personales guardados. `null` si no hay nada que exportar. */
export function personalToCsv({ entries, userName, t, lang }: Comunes & { entries: readonly PersonalEntry[] }): string | null {
  const { sep, decimal } = formatoDe(lang);
  const descripcion = (e: PersonalEntry) => {
    const name = e.counterpartId ? userName(e.counterpartId) : '';
    if (e.kind === 'payment_out') return t('personal.payment_out_to', { name });
    if (e.kind === 'payment_in') return t('personal.payment_in_from', { name });
    return descripcionDeEntrada(e, t, lang);
  };
  const filas = unirMovimientos(entries, []).map(e => ({
    date: e.date,
    celdas: [
      fechaIso(e.date), t(ROTULO[e.kind]), e.sourceGroupName ?? '', descripcion(e),
      t(`categories.${e.category}`), e.currency, montoPlano(montoConSigno(e), e.currency, decimal),
    ],
  }));
  return archivo(COLUMNAS.map(c => t(c)), filas, sep);
}

export function csvFileName(prefix: string, now: number = Date.now()): string {
  return `hushsplit-${prefix}-${fechaIso(now)}.csv`;
}
