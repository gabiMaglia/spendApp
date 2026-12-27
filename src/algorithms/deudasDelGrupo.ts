import type { CurrencyCode } from '@/src/constants/currencies';
import type { BalanceByCurrency, Expense, Payment } from '@/src/types/models';
import { calculateBalancesByCurrency, convertMinorAmount } from '@/src/algorithms/calculateBalances';
import { expensePayers } from '@/src/algorithms/payers';
import { netaEnElGasto } from '@/src/algorithms/marcaDeReparto';
import { idCanonico } from '@/src/store/identityAlias';

/**
 * **Deuda por par, sin compensar** (T-225, PO 2026-09-29 — enmienda ADR-006 d1).
 *
 * ADR-006 ya decía que lo que le debo a alguien y lo que me debe son dos hechos
 * distintos, pero dentro de un grupo se seguían compensando (`simplifyDebts`
 * por grupo). Con un grupo de dos personas, cuatro gastos a favor (200) y uno
 * en contra (60), la app mostraba «Te deben 140 · Debés 0»: los 60 que debía el
 * PO desaparecían. Acá cada dirección se lleva por separado y cada una baja
 * sólo con su propio pago.
 *
 * Dentro de UN gasto marcado (T-322) sí se compensa: ver `netear`.
 *
 * Invariante (test de propiedad): para cada persona, Σ lo que le deben − Σ lo
 * que debe = su neto de `calculateBalancesByCurrency`. El total no cambia; sólo
 * deja de esconder una de las dos mitades.
 *
 * Una deuda con alguien que ya no está en el roster no se cuenta: no hay a
 * quién pagársela desde el grupo (mismo criterio que el neto, que ignora ids
 * fuera del roster al acreditar).
 */
export type DeudaPar = { deudor: string; acreedor: string; currency: CurrencyCode; monto: number };

export type TotalesDeUsuario = { currency: CurrencyCode; owedToYou: number; youOwe: number };

type Monto = { userId: string; monto: number };

const total = (lista: Monto[]) => lista.reduce((s, x) => s + x.monto, 0);

/**
 * T-322: por persona, `puso − parte`. Sólo quien queda debiendo le debe a quien
 * puso de más; con un solo pagador da lo mismo que sin netear. Se respeta el
 * orden de `splits` y `payers` (viaja en el registro), así los centavos caen
 * igual en todos los teléfonos. Si las partes no suman lo pagado, no se toca.
 */
function netear(partes: Monto[], pagadores: Monto[]): { partes: Monto[]; pagadores: Monto[] } {
  if (total(partes) !== total(pagadores)) return { partes, pagadores };
  const saldo = new Map<string, number>();
  for (const p of pagadores) saldo.set(p.userId, (saldo.get(p.userId) ?? 0) + p.monto);
  for (const s of partes) saldo.set(s.userId, (saldo.get(s.userId) ?? 0) - s.monto);
  const quedan = (lista: Monto[], signo: 1 | -1) => [...new Set(lista.map(x => x.userId))]
    .map(userId => ({ userId, monto: signo * saldo.get(userId)! }))
    .filter(x => x.monto > 0);
  return { partes: quedan(partes, -1), pagadores: quedan(pagadores, 1) };
}

/**
 * Reparte las partes de un gasto entre quienes lo pagaron, en enteros, con los
 * dos márgenes EXACTOS: lo que debe cada participante suma su parte, y lo que
 * se le debe a cada pagador suma lo que puso. Primero el piso proporcional, y
 * los centavos que sobran se asignan en orden (determinístico, igual en todos
 * los teléfonos).
 */
function repartirEntrePagadores(partes: Monto[], pagadores: Monto[]): number[][] {
  const puesto = total(pagadores);
  const m = partes.map(() => pagadores.map(() => 0));
  if (puesto <= 0) return m;

  partes.forEach((s, i) => pagadores.forEach((p, j) => {
    m[i][j] = Math.floor((s.monto * p.monto) / puesto);
  }));
  const restoFila = partes.map((s, i) => s.monto - m[i].reduce((a, b) => a + b, 0));
  const restoCol = pagadores.map((p, j) => p.monto - m.reduce((a, fila) => a + fila[j], 0));
  for (let i = 0; i < partes.length; i++) {
    for (let j = 0; j < pagadores.length && restoFila[i] > 0; j++) {
      const x = Math.min(restoFila[i], restoCol[j]);
      if (x <= 0) continue;
      m[i][j] += x; restoFila[i] -= x; restoCol[j] -= x;
    }
  }
  return m;
}

export function deudasDelGrupo(
  expenses: Expense[], payments: Payment[], miembros: string[],
  /** `canon` identidad = sin alias: la deuda por cada id, como la ve otro teléfono (T-344). */
  canon: (id: string) => string = idCanonico,
): DeudaPar[] {
  const roster = new Set(miembros.map(canon));
  const deudas = new Map<string, DeudaPar>();
  const clave = (a: string, b: string, c: CurrencyCode) => `${a}|${b}|${c}`;
  const sumar = (deudor: string, acreedor: string, currency: CurrencyCode, monto: number) => {
    if (monto === 0 || deudor === acreedor || !roster.has(deudor) || !roster.has(acreedor)) return;
    const k = clave(deudor, acreedor, currency);
    const d = deudas.get(k) ?? { deudor, acreedor, currency, monto: 0 };
    d.monto += monto;
    deudas.set(k, d);
  };

  for (const e of expenses) {
    if (e.isDeleted) continue;
    // Con los ids del registro: los alias son de cada teléfono, y netear con
    // ellos cambiaría los pares entre terceros. Se canonicaliza al sumar.
    let partes = e.splits.map(s => ({ userId: s.userId, monto: s.amount }));
    let pagadores = expensePayers(e).map(p => ({ userId: p.userId, monto: p.amount }));
    if (netaEnElGasto(e.id)) ({ partes, pagadores } = netear(partes, pagadores));
    const m = repartirEntrePagadores(partes, pagadores);
    partes.forEach((s, i) => pagadores.forEach((p, j) =>
      sumar(canon(s.userId), canon(p.userId), e.currency, m[i][j])));
  }

  for (const p of payments) {
    if (p.isDeleted) continue;
    const currency = p.targetCurrency ?? p.currency;
    const monto = p.targetCurrency && p.exchangeRate
      ? convertMinorAmount(p.amount, p.currency, currency, p.exchangeRate)
      : p.amount;
    const from = canon(p.fromUserId);
    const to = canon(p.toUserId);
    if (from === to || !roster.has(from) || !roster.has(to)) continue;
    // El pago baja lo que `from` le debe a `to`. Si se pasara (la app no lo
    // permite), el excedente queda como deuda de `to` con `from`: así el neto
    // de cada uno sigue siendo el de siempre.
    const k = clave(from, to, currency);
    const debe = deudas.get(k)?.monto ?? 0;
    const baja = Math.min(debe, monto);
    if (baja > 0) deudas.get(k)!.monto -= baja;
    sumar(to, from, currency, monto - baja);
  }

  return [...deudas.values()].filter(d => d.monto > 0);
}

/** Cuánto le debe `deudor` a `acreedor` en esa moneda (0 si nada). */
export function deudaEntre(
  deudas: DeudaPar[], deudor: string, acreedor: string, currency: CurrencyCode,
  canon: (id: string) => string = idCanonico,
): number {
  const a = canon(deudor);
  const b = canon(acreedor);
  return deudas.find(d => d.deudor === a && d.acreedor === b && d.currency === currency)?.monto ?? 0;
}

/** Lo que cada uno ve: lo que le deben menos lo que debe. Siempre suma 0 (T-386). */
export function netosDeDeudas(deudas: DeudaPar[]): Map<CurrencyCode, Map<string, number>> {
  const netos = new Map<CurrencyCode, Map<string, number>>();
  for (const d of deudas) {
    const porUsuario = netos.get(d.currency) ?? new Map<string, number>();
    porUsuario.set(d.acreedor, (porUsuario.get(d.acreedor) ?? 0) + d.monto);
    porUsuario.set(d.deudor, (porUsuario.get(d.deudor) ?? 0) - d.monto);
    netos.set(d.currency, porUsuario);
  }
  return netos;
}

/**
 * Lo que se traslada: el saldo que cada uno VE entre miembros vigentes (T-386).
 * El neto del roster no sirve: si quien ya salió quedó con saldo no suma 0.
 * Sin ese caso es idéntico al neto, y se conserva su orden (decide cómo caen
 * los centavos).
 */
export function saldosVisibles(expenses: Expense[], payments: Payment[], miembros: string[]): BalanceByCurrency[] {
  const netos = netosDeDeudas(deudasDelGrupo(expenses, payments, miembros));
  return calculateBalancesByCurrency(expenses, payments, miembros).map(({ userId, balances }) => ({
    userId,
    balances: [...new Set([...balances.map(b => b.currency), ...netos.keys()])]
      .map(currency => ({ currency, amount: netos.get(currency)?.get(userId) ?? 0 }))
      .filter(b => b.amount !== 0),
  }));
}

/** Te deben / Debés de una persona, por moneda, sin compensar. Sólo monedas con algo. */
export function totalesDeUsuario(deudas: DeudaPar[], userId: string): TotalesDeUsuario[] {
  const yo = idCanonico(userId);
  const porMoneda = new Map<CurrencyCode, TotalesDeUsuario>();
  const entrada = (c: CurrencyCode) => {
    let t = porMoneda.get(c);
    if (!t) { t = { currency: c, owedToYou: 0, youOwe: 0 }; porMoneda.set(c, t); }
    return t;
  };
  for (const d of deudas) {
    if (d.acreedor === yo) entrada(d.currency).owedToYou += d.monto;
    else if (d.deudor === yo) entrada(d.currency).youOwe += d.monto;
  }
  return [...porMoneda.values()];
}
