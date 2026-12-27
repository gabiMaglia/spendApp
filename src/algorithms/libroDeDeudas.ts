import { calculateBalancesByCurrency } from '@/src/algorithms/calculateBalances';
import { cuotaHeredada } from '@/src/algorithms/cuotasHeredadas';
import { deudasDelGrupo, deudaEntre, netosDeDeudas, type DeudaPar } from '@/src/algorithms/deudasDelGrupo';
import { gastoDeSaldos } from '@/src/algorithms/groupCarryOver';
import { expensePayers } from '@/src/algorithms/payers';
import { pagosQueCuentan } from '@/src/algorithms/settlementStatus';
import { esGastoDeTraspaso } from '@/src/algorithms/traspaso';
import { useArchiveStore, vioSucesor } from '@/src/store/archiveStore';
import { esYo } from '@/src/store/identityAlias';
import type { CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Group, Payment } from '@/src/types/models';

/**
 * **El único lugar que arma «lo que vale para las deudas» de un grupo** (T-311).
 *
 * Un traspaso copia el saldo del grupo viejo al nuevo en el momento en que se
 * hace, con lo que sabía ESE teléfono. Lo que llega después al viejo (o no
 * había llegado) se deriva acá, en lectura: residuo = saldo del viejo − lo
 * trasladado, sumado al nuevo como un gasto VIRTUAL que nunca se guarda, se
 * publica ni se firma. Escribirlo desde varios teléfonos con vistas distintas
 * rebotaría.
 *
 * Nada que calcule deuda o saldo lee gastos o pagos de un grupo por su cuenta
 * (guard en `libroDeDeudas.test.ts`).
 */
export type DatosDeDeuda = {
  groups: readonly Group[];
  expenses: readonly Expense[];
  payments: readonly Payment[];
};

export type Libro = { expenses: Expense[]; payments: Payment[] };

export type SaldoPendiente = { grupoAnterior: Group; deudas: DeudaPar[] };

const VACIO: Libro = { expenses: [], payments: [] };

/** Traspasado y con el grupo nuevo en este teléfono: sus deudas viven allá. */
export function estaTraspasado(group: Group, groups: readonly Group[]): boolean {
  const vistos = new Set([group.id]);
  let actual = group;
  while (actual.supersededByGroupId) {
    const siguiente = groups.find(g => g.id === actual.supersededByGroupId);
    if (!siguiente || siguiente.isDeleted || !siguiente.memberIds.some(esYo)) break;
    // Una marca en círculo (cliente modificado) no puede vaciar los dos.
    if (vistos.has(siguiente.id)) return false;
    vistos.add(siguiente.id);
    actual = siguiente;
  }
  return actual !== group;
}

/**
 * Traspasado, con el nuevo ya fuera (salí o se borró). Para salir hubo que
 * saldar todo, saldo pendiente incluido: el viejo no debe nada y se puede salir.
 */
function quedoAtras(group: Group, groups: readonly Group[]): boolean {
  if (!group.supersededByGroupId || useArchiveStore.getState().archiveReason(group.id) !== 'limit') return false;
  const nuevo = groups.find(g => g.id === group.supersededByGroupId);
  // Sin copia del nuevo puede ser que todavía no haya llegado: ahí sigue contando.
  return nuevo ? nuevo.isDeleted || !nuevo.memberIds.some(esYo) : vioSucesor(group.id, group.supersededByGroupId);
}

const predecesores = (group: Group, groups: readonly Group[]) =>
  groups.filter(g => g.supersededByGroupId === group.id && g.id !== group.id);

/** El grupo y sus anteriores: lo que hay que mirar para sus deudas. */
export function familiaDeTraspaso(group: Group, groups: readonly Group[]): Group[] {
  const familia = [group];
  for (let i = 0; i < familia.length; i++) {
    for (const v of predecesores(familia[i]!, groups)) {
      if (!familia.includes(v)) familia.push(v);
    }
  }
  return familia;
}

/** Todos los que aparecen: el roster de hoy no alcanza para un saldo que ya pasó. */
function participantes({ expenses, payments }: Libro): string[] {
  const ids = new Set<string>();
  for (const e of expenses) {
    for (const p of expensePayers(e)) ids.add(p.userId);
    for (const s of e.splits) ids.add(s.userId);
  }
  for (const p of payments) { ids.add(p.fromUserId); ids.add(p.toUserId); }
  return [...ids];
}

type Saldos = Map<CurrencyCode, Map<string, number>>;

/**
 * El residuo se calcula con los ids de los registros, sin mis alias (T-355): así
 * dos teléfonos reparten el mismo saldo en los mismos pares. Quien lo lee
 * canonicaliza al sumar, como con cualquier gasto.
 */
const sinAlias = (id: string) => id;

function restarSaldos(saldos: Saldos, libro: Libro, ids: string[]): void {
  for (const u of calculateBalancesByCurrency(libro.expenses, libro.payments, ids, sinAlias)) {
    for (const { currency, amount } of u.balances) {
      const porUsuario = saldos.get(currency) ?? new Map<string, number>();
      porUsuario.set(u.userId, (porUsuario.get(u.userId) ?? 0) - amount);
      saldos.set(currency, porUsuario);
    }
  }
}

/**
 * Lo que la gente veía en un grupo anterior (T-386): sin quien ya no estaba al
 * traspasar, salvo que igual haya entrado en lo trasladado.
 */
function sumarVisible(saldos: Saldos, anterior: Group, libro: Libro, nuevo: Group, trasladados: string[]): void {
  const roster = participantes(libro).filter(id => {
    const marca = anterior.miembros?.[id];
    return trasladados.includes(id) || !(marca?.estado === 'out' && marca.at < nuevo.createdAt);
  });
  for (const [currency, netos] of netosDeDeudas(deudasDelGrupo(libro.expenses, libro.payments, roster, sinAlias))) {
    const porUsuario = saldos.get(currency) ?? new Map<string, number>();
    for (const [userId, amount] of netos) porUsuario.set(userId, (porUsuario.get(userId) ?? 0) + amount);
    saldos.set(currency, porUsuario);
  }
}

type Armado = Libro & { pendientes: { grupoAnterior: Group; virtual: Expense[]; pagos: Payment[] } | null };

function armar(group: Group, datos: DatosDeDeuda, vistos: Set<string>): Armado {
  const base: Armado = {
    expenses: datos.expenses.filter(e => e.groupId === group.id),
    payments: pagosQueCuentan(datos.payments, group),
    pendientes: null,
  };

  const anteriores: { grupo: Group; libro: Libro }[] = [];
  for (const grupo of predecesores(group, datos.groups)) {
    if (vistos.has(grupo.id)) continue;
    const libro = armar(grupo, datos, new Set([...vistos, group.id]));
    // Sin ningún registro del anterior (todavía no bajó, o no soy de ese grupo)
    // no hay contra qué comparar: el residuo anularía lo trasladado.
    if (libro.expenses.length === 0 && libro.payments.length === 0) continue;
    const expenses = libro.expenses.filter(e => !cuotaHeredada(e, datos.groups));
    anteriores.push({ grupo, libro: { expenses, payments: libro.payments } });
  }
  if (anteriores.length === 0) return base;

  const viejo: Libro = {
    expenses: anteriores.flatMap(a => a.libro.expenses),
    payments: anteriores.flatMap(a => a.libro.payments),
  };
  // Los borrados cuentan como trasladados: borrarlo no resucita la deuda.
  const traslado: Libro = {
    expenses: base.expenses.filter(e => esGastoDeTraspaso(e, datos.groups)).map(e => ({ ...e, isDeleted: false })),
    payments: [],
  };
  const ids = [...new Set([...participantes(viejo), ...participantes(traslado)])];

  const residuo: Saldos = new Map();
  const trasladados = participantes(traslado);
  for (const a of anteriores) sumarVisible(residuo, a.grupo, a.libro, group, trasladados);
  restarSaldos(residuo, traslado, ids);

  const [primero] = anteriores;
  const virtual: Expense[] = [];
  for (const [currency, porUsuario] of residuo) {
    const gasto = gastoDeSaldos(
      [...porUsuario].map(([userId, amount]) => ({ userId, amount })).sort((a, b) => a.userId.localeCompare(b.userId)),
      { id: `res_${primero!.grupo.id}_${currency}`, groupId: group.id, currency, description: '',
        at: group.createdAt, createdById: group.createdById },
    );
    if (gasto) virtual.push(gasto);
  }
  if (virtual.length === 0) return base;

  const trasladoVivo = base.expenses.filter(e => !e.isDeleted && esGastoDeTraspaso(e, datos.groups));
  const pagos = cancelaciones(group, ids, viejo, trasladoVivo, virtual);
  return {
    expenses: [...base.expenses, ...virtual],
    // Van primero: tienen que caer sobre lo trasladado antes que un pago real.
    payments: [...pagos, ...base.payments],
    pendientes: { grupoAnterior: primero!.grupo, virtual, pagos },
  };
}

/**
 * Un pago que llega tarde al viejo deja «lo trasladado» y «el residuo» en
 * sentidos opuestos, y el que pagó vería de nuevo su deuda. Se cancela sólo lo
 * que el grupo viejo no respalda en ninguno de los dos sentidos, con dos pagos
 * virtuales opuestos: el neto de nadie cambia.
 */
function cancelaciones(
  group: Group, ids: string[], viejo: Libro, traslado: Expense[], virtual: Expense[],
): Payment[] {
  const respaldado = deudasDelGrupo(viejo.expenses, viejo.payments, ids, sinAlias);
  const trasladadas = deudasDelGrupo(traslado, [], ids, sinAlias);
  const pendientes = deudasDelGrupo(virtual, [], ids, sinAlias);

  const pagos: Payment[] = [];
  for (const t of trasladadas) {
    const sobraTraslado = t.monto - deudaEntre(respaldado, t.deudor, t.acreedor, t.currency, sinAlias);
    const sobraResiduo = deudaEntre(pendientes, t.acreedor, t.deudor, t.currency, sinAlias)
      - deudaEntre(respaldado, t.acreedor, t.deudor, t.currency, sinAlias);
    const amount = Math.min(sobraTraslado, sobraResiduo);
    if (amount <= 0) continue;
    for (const [fromUserId, toUserId] of [[t.deudor, t.acreedor], [t.acreedor, t.deudor]] as const) {
      pagos.push({
        id: `res_${group.id}_${t.currency}_${fromUserId}_${toUserId}`, groupId: group.id,
        fromUserId, toUserId, amount, currency: t.currency, date: group.createdAt,
        createdAt: group.createdAt, updatedAt: group.createdAt, createdById: group.createdById, isDeleted: false,
      });
    }
  }
  return pagos;
}

export function libroDeDeudas(group: Group | undefined, datos: DatosDeDeuda): Libro {
  if (!group || estaTraspasado(group, datos.groups) || quedoAtras(group, datos.groups)) return VACIO;
  const { expenses, payments } = armar(group, datos, new Set());
  return { expenses, payments };
}

/** Lo que el grupo anterior suma de más, para mostrarlo. `null` si no hay nada. */
export function saldoPendiente(group: Group, datos: DatosDeDeuda): SaldoPendiente | null {
  if (estaTraspasado(group, datos.groups)) return null;
  const { expenses, payments, pendientes } = armar(group, datos, new Set());
  if (!pendientes) return null;
  // Nunca más que la deuda de hoy. Y lo pagado acá cubre primero lo trasladado
  // y después lo pendiente, que es lo más viejo: así un gasto nuevo no
  // resucita un cartel ya pagado (T-335).
  const actuales = deudasDelGrupo(expenses, payments, group.memberIds);
  const propios = datos.expenses.filter(e => e.groupId === group.id);
  const trasladadas = deudasDelGrupo(
    propios.filter(e => !e.isDeleted && esGastoDeTraspaso(e, datos.groups)), [], group.memberIds);
  const pagos = pagosQueCuentan(datos.payments, group);
  const pagado = (d: DeudaPar) => pagos
    .filter(p => !p.isDeleted && p.fromUserId === d.deudor && p.toUserId === d.acreedor && p.currency === d.currency)
    .reduce((n, p) => n + p.amount, 0);
  const sinPagar = (d: DeudaPar) =>
    d.monto - Math.max(0, pagado(d) - deudaEntre(trasladadas, d.deudor, d.acreedor, d.currency));
  const deudas = deudasDelGrupo(pendientes.virtual, pendientes.pagos, group.memberIds)
    .map(d => ({ ...d, monto: Math.min(sinPagar(d), deudaEntre(actuales, d.deudor, d.acreedor, d.currency)) }))
    .filter(d => d.monto > 0);
  return deudas.length > 0 ? { grupoAnterior: pendientes.grupoAnterior, deudas } : null;
}
