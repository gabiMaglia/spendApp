# Métricas en Actividad — plan de implementación (T-308)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Actividad suma un segmento Movimientos / Métricas; Métricas muestra, para un mes y una moneda, «Lo que te tocó», categorías, semanas y quién pone más en un grupo.

**Architecture:** Toda la cuenta vive en dos módulos puros (`src/algorithms/metricasDelMes.ts`, `src/algorithms/quienPone.ts`) testeados a fondo. Un hook (`useMetricas`) lee los stores y guarda la selección. Cuatro bloques de UI dibujados con `View` y anchos en %, montados en el mismo `AnimatedFlashList` de Actividad como header cuando el segmento es Métricas (así el header colapsable sigue funcionando).

**Tech Stack:** Expo SDK 54, React Native 0.81, TypeScript estricto, Zustand, i18next, Jest + @testing-library/react-native.

**Spec:** `docs/superpowers/specs/2026-12-03-metricas-actividad-design.md` — leela antes de empezar.

## Global Constraints

- Sin dependencias nuevas ni cambios nativos (nada de `expo prebuild`).
- Ningún string visible hardcodeado: todo por `t()`; claves nuevas en `es.json` (primero), `en.json` y `pt.json` bajo `activity.metrics.*`.
- Montos en unidades menores; se formatean **sólo** con `formatMoney(minor, code)` de `@/src/constants/currencies`.
- Nunca se mezclan monedas ni se convierte (regla 7 de CLAUDE.md).
- Imports con alias `@/`, nunca `../`.
- Tope 400 líneas por archivo (referencia 260).
- Tests de comportamiento, nunca de colores, tamaños ni márgenes.
- Jest siempre: `npx jest <ruta> --forceExit`.
- Commits terminan con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File Structure

| Archivo | Responsabilidad |
|---|---|
| `src/algorithms/metricasDelMes.ts` (nuevo) | «Lo que te tocó», categorías, semanas, mes anterior, monedas con datos, moneda inicial |
| `src/algorithms/quienPone.ts` (nuevo) | Pagó vs le toca por persona en un grupo; grupo inicial |
| `src/screens/activity/hooks/useMetricas.ts` (nuevo) | Lee stores, guarda mes/moneda/grupo, memoiza |
| `src/components/NavegadorDeMes.tsx` (movido desde `src/screens/personal/components/PersonalMonthNav.tsx`) | Flechas de mes, compartido por Personal y Métricas |
| `src/screens/activity/metricas/*.tsx` (nuevos) | `BloqueLoQueTeToco`, `BloqueCategorias`, `BloqueSemanas`, `BloqueQuienPone`, `VistaMetricas` |
| `app/(tabs)/activity.tsx` | Segmento y alternancia de vistas |
| `src/i18n/locales/{es,en,pt}.json` | Claves `activity.metrics.*` |

---

### Task 1: Cálculos del mes (`metricasDelMes.ts`)

**Files:**
- Create: `src/algorithms/metricasDelMes.ts`
- Test: `src/algorithms/__tests__/metricasDelMes.test.ts`

**Interfaces:**
- Consumes: `gruposQueCuentan(groups, archivedIds, userId)` de `@/src/algorithms/gruposQueCuentan`; `mismaPersona(a, b)` de `@/src/store/identityAlias`; `toMonthKey(ts)` de `@/src/store/personalStore`.
- Produces:
  ```ts
  export type CategoriaMetrica = PersonalCategory | 'otras';
  export type FuentesMetricas = {
    expenses: Expense[]; personalEntries: PersonalEntry[]; groups: Group[];
    archivedIds: string[]; me: string;
  };
  export type MetricasDelMes = {
    loQueTeToco: number;            // unidades menores
    mesAnterior: number;            // mismo cálculo, mes previo
    categorias: { categoria: CategoriaMetrica; monto: number }[]; // desc, máx 6 (5 + 'otras')
    semanas: [number, number, number, number]; // días 1–7, 8–14, 15–21, 22–fin
  };
  export function mesAnteriorDe(mes: string): string;               // '2026-01' → '2025-12'
  export function metricasDelMes(f: FuentesMetricas, mes: string, moneda: CurrencyCode): MetricasDelMes;
  export function monedasConDatos(f: FuentesMetricas, mes: string): CurrencyCode[]; // por monto desc
  export function monedaInicial(monedas: CurrencyCode[], monedaPresupuesto: CurrencyCode | null): CurrencyCode | null;
  ```

- [ ] **Step 1: Write the failing test**

```ts
import {
  metricasDelMes, monedasConDatos, monedaInicial, mesAnteriorDe, type FuentesMetricas,
} from '@/src/algorithms/metricasDelMes';
import type { Expense, Group, PersonalEntry } from '@/src/types/models';

const YO = 'u_yo';
const NOV = (dia: number) => new Date(2026, 10, dia, 12, 0).getTime();
const OCT = (dia: number) => new Date(2026, 9, dia, 12, 0).getTime();

const grupo = (id: string, extra: Partial<Group> = {}): Group => ({
  id, name: id, memberIds: [YO, 'u_sofi'], miembros: {} as Group['miembros'],
  currency: 'ARS', createdAt: 0, createdById: YO, updatedAt: 0, isDeleted: false, ...extra,
} as Group);

const gasto = (id: string, extra: Partial<Expense> = {}): Expense => ({
  id, groupId: 'g1', description: id, amount: 10_000, currency: 'ARS',
  paidById: 'u_sofi', splitMode: 'equal', category: 'food',
  splits: [{ userId: YO, amount: 5_000, isPaid: false }, { userId: 'u_sofi', amount: 5_000, isPaid: false }],
  date: NOV(10), createdAt: NOV(10), createdById: 'u_sofi', updatedAt: NOV(10), isDeleted: false,
  ...extra,
} as Expense);

const personal = (id: string, extra: Partial<PersonalEntry> = {}): PersonalEntry => ({
  id, kind: 'expense', description: id, amount: 3_000, currency: 'ARS', category: 'shopping',
  date: NOV(3), createdAt: NOV(3), updatedAt: NOV(3), isDeleted: false, ...extra,
} as PersonalEntry);

const fuentes = (p: Partial<FuentesMetricas> = {}): FuentesMetricas => ({
  expenses: [], personalEntries: [], groups: [grupo('g1')], archivedIds: [], me: YO, ...p,
});

describe('mesAnteriorDe', () => {
  it('resta un mes y cruza el año', () => {
    expect(mesAnteriorDe('2026-11')).toBe('2026-10');
    expect(mesAnteriorDe('2026-01')).toBe('2025-12');
  });
});

describe('metricasDelMes', () => {
  it('suma mi split de los gastos de grupo y mis gastos personales del mes', () => {
    const m = metricasDelMes(fuentes({ expenses: [gasto('e1')], personalEntries: [personal('p1')] }), '2026-11', 'ARS');
    expect(m.loQueTeToco).toBe(8_000);
  });

  it('un gasto donde no participo aporta 0', () => {
    const ajeno = gasto('e1', { splits: [{ userId: 'u_sofi', amount: 10_000, isPaid: false }] });
    expect(metricasDelMes(fuentes({ expenses: [ajeno] }), '2026-11', 'ARS').loQueTeToco).toBe(0);
  });

  it('excluye borrados, otra moneda, otro mes, grupos archivados o ajenos', () => {
    const f = fuentes({
      groups: [grupo('g1'), grupo('g2'), grupo('g3', { memberIds: ['u_otro'] })],
      archivedIds: ['g2'],
      expenses: [
        gasto('borrado', { isDeleted: true }),
        gasto('usd', { currency: 'USD' }),
        gasto('octubre', { date: OCT(20) }),
        gasto('archivado', { groupId: 'g2' }),
        gasto('ajeno', { groupId: 'g3' }),
      ],
    });
    expect(metricasDelMes(f, '2026-11', 'ARS').loQueTeToco).toBe(0);
  });

  it('de lo personal sólo cuentan los gastos: no ingresos, saldados, arrastres ni réplicas viejas', () => {
    const f = fuentes({ personalEntries: [
      personal('in', { kind: 'income', category: 'salary' }),
      personal('out', { kind: 'payment_out' }),
      personal('pin', { kind: 'payment_in' }),
      personal('carry', { kind: 'carryover' }),
      personal('rep', { kind: 'group_replicated' }),
      personal('borrado', { isDeleted: true }),
    ] });
    expect(metricasDelMes(f, '2026-11', 'ARS').loQueTeToco).toBe(0);
  });

  it('respeta los bordes del mes en hora local', () => {
    const f = fuentes({ personalEntries: [
      personal('primero', { date: new Date(2026, 10, 1, 0, 0).getTime() }),
      personal('ultimo', { date: new Date(2026, 10, 30, 23, 59).getTime() }),
      personal('diciembre', { date: new Date(2026, 11, 1, 0, 0).getTime() }),
    ] });
    expect(metricasDelMes(f, '2026-11', 'ARS').loQueTeToco).toBe(6_000);
  });

  it('calcula el mes anterior con la misma regla', () => {
    const f = fuentes({ expenses: [gasto('nov'), gasto('oct', { date: OCT(5) })] });
    const m = metricasDelMes(f, '2026-11', 'ARS');
    expect(m.loQueTeToco).toBe(5_000);
    expect(m.mesAnterior).toBe(5_000);
  });

  it('agrupa por categoría de mayor a menor, y desde la sexta en «otras»', () => {
    const cats = ['food', 'transport', 'accommodation', 'entertainment', 'utilities', 'health', 'taxes'] as const;
    const f = fuentes({ personalEntries: cats.map((c, i) => personal(c, { category: c, amount: (7 - i) * 1_000 })) });
    const m = metricasDelMes(f, '2026-11', 'ARS');
    expect(m.categorias.map(c => c.categoria)).toEqual(['food', 'transport', 'accommodation', 'entertainment', 'utilities', 'otras']);
    expect(m.categorias[5].monto).toBe(3_000);
  });

  it('con 6 categorías o menos no hay «otras»', () => {
    const f = fuentes({ personalEntries: [personal('a', { category: 'food' }), personal('b', { category: 'health' })] });
    expect(metricasDelMes(f, '2026-11', 'ARS').categorias.map(c => c.categoria)).toEqual(['food', 'health']);
  });

  it('reparte en 4 semanas por día del mes; la última llega al fin de mes', () => {
    const f = fuentes({ personalEntries: [1, 8, 15, 22, 31].map(d => personal(`d${d}`, { date: new Date(2026, 9, d, 12).getTime() })) });
    expect(metricasDelMes(f, '2026-10', 'ARS').semanas).toEqual([3_000, 3_000, 3_000, 6_000]);
  });

  it('mes sin datos devuelve todo en 0 y sin categorías', () => {
    expect(metricasDelMes(fuentes(), '2026-11', 'ARS')).toEqual({ loQueTeToco: 0, mesAnterior: 0, categorias: [], semanas: [0, 0, 0, 0] });
  });
});

describe('monedasConDatos / monedaInicial', () => {
  it('lista las monedas con algo que me tocó en el mes, de mayor a menor monto', () => {
    const f = fuentes({ personalEntries: [
      personal('ars', { amount: 1_000 }),
      personal('eur', { currency: 'EUR', amount: 5_000 }),
      personal('usd-oct', { currency: 'USD', date: OCT(1) }),
    ] });
    expect(monedasConDatos(f, '2026-11')).toEqual(['EUR', 'ARS']);
  });

  it('arranca en la moneda del presupuesto si tiene datos; si no, en la primera', () => {
    expect(monedaInicial(['EUR', 'ARS'], 'ARS')).toBe('ARS');
    expect(monedaInicial(['EUR', 'ARS'], 'USD')).toBe('EUR');
    expect(monedaInicial(['EUR'], null)).toBe('EUR');
    expect(monedaInicial([], 'ARS')).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/algorithms/__tests__/metricasDelMes.test.ts --forceExit`
Expected: FAIL — `Cannot find module '@/src/algorithms/metricasDelMes'`.

- [ ] **Step 3: Write minimal implementation**

```ts
import { gruposQueCuentan } from '@/src/algorithms/gruposQueCuentan';
import { mismaPersona } from '@/src/store/identityAlias';
import { toMonthKey } from '@/src/store/personalStore';
import type { CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Group, PersonalCategory, PersonalEntry } from '@/src/types/models';

/**
 * Métricas de Actividad (T-308, spec 2026-12-03). «Lo que te tocó» es MI PARTE
 * de los gastos de grupo más mis gastos personales: a propósito NO es el
 * «Gastado» de Personal (lo que salió de mi bolsillo, ADR-006 d3). Una moneda
 * por vez, nunca convertida (regla 7).
 */
export type CategoriaMetrica = PersonalCategory | 'otras';

export type FuentesMetricas = {
  expenses: Expense[]; personalEntries: PersonalEntry[]; groups: Group[];
  archivedIds: string[]; me: string;
};

export type MetricasDelMes = {
  loQueTeToco: number;
  mesAnterior: number;
  categorias: { categoria: CategoriaMetrica; monto: number }[];
  semanas: [number, number, number, number];
};

const MAX_CATEGORIAS = 5;

export function mesAnteriorDe(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
}

type Aporte = { monto: number; categoria: PersonalCategory; date: number; currency: CurrencyCode };

/** Cada cosa que «me tocó», sin filtrar por mes ni moneda. */
function aportes(f: FuentesMetricas): Aporte[] {
  const grupos = new Set(gruposQueCuentan(f.groups, f.archivedIds, f.me).map(g => g.id));
  const deGrupo = f.expenses
    .filter(e => !e.isDeleted && grupos.has(e.groupId))
    .map(e => ({
      monto: e.splits.filter(s => mismaPersona(s.userId, f.me)).reduce((t, s) => t + s.amount, 0),
      categoria: e.category, date: e.date, currency: e.currency,
    }));
  // Sólo `expense`: ingresos, saldados, arrastres y réplicas viejas
  // (`group_replicated`, ya contadas por el gasto de origen) quedan afuera.
  const personales = f.personalEntries
    .filter(p => !p.isDeleted && p.kind === 'expense')
    .map(p => ({ monto: p.amount, categoria: p.category, date: p.date, currency: p.currency }));
  return [...deGrupo, ...personales].filter(a => a.monto > 0);
}

function semanaDe(ts: number): 0 | 1 | 2 | 3 {
  const dia = new Date(ts).getDate();
  return dia <= 7 ? 0 : dia <= 14 ? 1 : dia <= 21 ? 2 : 3;
}

export function metricasDelMes(f: FuentesMetricas, mes: string, moneda: CurrencyCode): MetricasDelMes {
  const todos = aportes(f).filter(a => a.currency === moneda);
  const delMes = todos.filter(a => toMonthKey(a.date) === mes);
  const anterior = mesAnteriorDe(mes);

  const porCategoria = new Map<PersonalCategory, number>();
  const semanas: [number, number, number, number] = [0, 0, 0, 0];
  for (const a of delMes) {
    porCategoria.set(a.categoria, (porCategoria.get(a.categoria) ?? 0) + a.monto);
    semanas[semanaDe(a.date)] += a.monto;
  }
  const ordenadas = [...porCategoria].map(([categoria, monto]) => ({ categoria: categoria as CategoriaMetrica, monto }))
    .sort((x, y) => y.monto - x.monto);
  const categorias = ordenadas.length > MAX_CATEGORIAS + 1
    ? [...ordenadas.slice(0, MAX_CATEGORIAS),
       { categoria: 'otras' as const, monto: ordenadas.slice(MAX_CATEGORIAS).reduce((t, c) => t + c.monto, 0) }]
    : ordenadas;

  return {
    loQueTeToco: delMes.reduce((t, a) => t + a.monto, 0),
    mesAnterior: todos.filter(a => toMonthKey(a.date) === anterior).reduce((t, a) => t + a.monto, 0),
    categorias,
    semanas,
  };
}

export function monedasConDatos(f: FuentesMetricas, mes: string): CurrencyCode[] {
  const total = new Map<CurrencyCode, number>();
  for (const a of aportes(f)) {
    if (toMonthKey(a.date) === mes) total.set(a.currency, (total.get(a.currency) ?? 0) + a.monto);
  }
  return [...total].sort((x, y) => y[1] - x[1]).map(([c]) => c);
}

export function monedaInicial(monedas: CurrencyCode[], monedaPresupuesto: CurrencyCode | null): CurrencyCode | null {
  if (monedaPresupuesto && monedas.includes(monedaPresupuesto)) return monedaPresupuesto;
  return monedas[0] ?? null;
}
```

> Nota: «desde la sexta en otras» se lee así: con 6 categorías o menos se muestran todas; con 7 o más, las 5 mayores + «otras». El test de 7 categorías y el de 2 lo fijan.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/algorithms/__tests__/metricasDelMes.test.ts --forceExit`
Expected: PASS (todos).

- [ ] **Step 5: Commit**

```bash
git add src/algorithms/metricasDelMes.ts src/algorithms/__tests__/metricasDelMes.test.ts
git commit -m "feat(T-308): cálculos puros de métricas del mes (lo que te tocó, categorías, semanas, monedas)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Quién pone más (`quienPone.ts`)

**Files:**
- Create: `src/algorithms/quienPone.ts`
- Test: `src/algorithms/__tests__/quienPone.test.ts`

**Interfaces:**
- Consumes: `expensePayers(expense): { userId: string; amount: number }[]` de `@/src/algorithms/payers`; `gruposQueCuentan`; `toMonthKey`.
- Produces:
  ```ts
  export type FilaQuienPone = { userId: string; pago: number; leToca: number };
  export function quienPone(expenses: Expense[], groupId: string, mes: string, moneda: CurrencyCode): FilaQuienPone[]; // por pago desc
  export function gruposConGasto(f: { expenses: Expense[]; groups: Group[]; archivedIds: string[]; me: string }, mes: string, moneda: CurrencyCode): { id: string; name: string; total: number }[]; // total desc, empate por nombre
  ```

- [ ] **Step 1: Write the failing test**

```ts
import { quienPone, gruposConGasto } from '@/src/algorithms/quienPone';
import type { Expense, Group } from '@/src/types/models';

const YO = 'u_yo';
const NOV = new Date(2026, 10, 10, 12).getTime();
const OCT = new Date(2026, 9, 10, 12).getTime();

const grupo = (id: string, name: string, extra: Partial<Group> = {}): Group => ({
  id, name, memberIds: [YO, 'u_sofi', 'u_martin'], miembros: {} as Group['miembros'],
  currency: 'ARS', createdAt: 0, createdById: YO, updatedAt: 0, isDeleted: false, ...extra,
} as Group);

const gasto = (id: string, extra: Partial<Expense> = {}): Expense => ({
  id, groupId: 'g1', description: id, amount: 9_000, currency: 'ARS', paidById: 'u_sofi',
  splitMode: 'equal', category: 'food',
  splits: [YO, 'u_sofi', 'u_martin'].map(userId => ({ userId, amount: 3_000, isPaid: false })),
  date: NOV, createdAt: NOV, createdById: 'u_sofi', updatedAt: NOV, isDeleted: false, ...extra,
} as Expense);

describe('quienPone', () => {
  it('por persona: lo que pagó y lo que le toca, ordenado por lo que pagó', () => {
    const filas = quienPone([gasto('a'), gasto('b', { paidById: YO, amount: 3_000,
      splits: [YO, 'u_sofi', 'u_martin'].map(userId => ({ userId, amount: 1_000, isPaid: false })) })], 'g1', '2026-11', 'ARS');
    expect(filas).toEqual([
      { userId: 'u_sofi', pago: 9_000, leToca: 4_000 },
      { userId: YO, pago: 3_000, leToca: 4_000 },
      { userId: 'u_martin', pago: 0, leToca: 4_000 },
    ]);
  });

  it('con varios pagadores reparte lo pagado entre ellos', () => {
    const e = gasto('a', { payers: [{ userId: 'u_sofi', amount: 6_000 }, { userId: YO, amount: 3_000 }] } as Partial<Expense>);
    const filas = quienPone([e], 'g1', '2026-11', 'ARS');
    expect(filas.find(f => f.userId === 'u_sofi')?.pago).toBe(6_000);
    expect(filas.find(f => f.userId === YO)?.pago).toBe(3_000);
  });

  it('quien pagó sin participar aparece con le toca 0', () => {
    const e = gasto('a', { paidById: 'u_caro' });
    expect(quienPone([e], 'g1', '2026-11', 'ARS').find(f => f.userId === 'u_caro')).toEqual({ userId: 'u_caro', pago: 9_000, leToca: 0 });
  });

  it('ignora otro grupo, otro mes, otra moneda y borrados', () => {
    const filas = quienPone([
      gasto('otro', { groupId: 'g2' }), gasto('oct', { date: OCT }),
      gasto('usd', { currency: 'USD' }), gasto('borrado', { isDeleted: true }),
    ], 'g1', '2026-11', 'ARS');
    expect(filas).toEqual([]);
  });
});

describe('gruposConGasto', () => {
  it('lista mis grupos con gasto en el mes y la moneda, de mayor a menor', () => {
    const f = {
      groups: [grupo('g1', 'Bariloche'), grupo('g2', 'Asado'), grupo('g3', 'Río', { currency: 'BRL' }), grupo('g4', 'Ajeno', { memberIds: ['u_x'] })],
      archivedIds: [], me: YO,
      expenses: [gasto('a'), gasto('b', { groupId: 'g2', amount: 20_000 }), gasto('c', { groupId: 'g3', currency: 'BRL' }), gasto('d', { groupId: 'g4' })],
    };
    expect(gruposConGasto(f, '2026-11', 'ARS')).toEqual([
      { id: 'g2', name: 'Asado', total: 20_000 },
      { id: 'g1', name: 'Bariloche', total: 9_000 },
    ]);
  });

  it('empate: por nombre', () => {
    const f = { groups: [grupo('g1', 'Zeta'), grupo('g2', 'Alfa')], archivedIds: [], me: YO,
      expenses: [gasto('a'), gasto('b', { groupId: 'g2' })] };
    expect(gruposConGasto(f, '2026-11', 'ARS').map(g => g.name)).toEqual(['Alfa', 'Zeta']);
  });

  it('sin gastos: lista vacía', () => {
    expect(gruposConGasto({ groups: [grupo('g1', 'B')], archivedIds: [], me: YO, expenses: [] }, '2026-11', 'ARS')).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/algorithms/__tests__/quienPone.test.ts --forceExit`
Expected: FAIL — módulo inexistente.

- [ ] **Step 3: Write minimal implementation**

```ts
import { expensePayers } from '@/src/algorithms/payers';
import { gruposQueCuentan } from '@/src/algorithms/gruposQueCuentan';
import { toMonthKey } from '@/src/store/personalStore';
import type { CurrencyCode } from '@/src/constants/currencies';
import type { Expense, Group } from '@/src/types/models';

/** «Quién pone más» de Métricas (T-308): siempre dentro de UN grupo. */
export type FilaQuienPone = { userId: string; pago: number; leToca: number };

const delMes = (e: Expense, mes: string, moneda: CurrencyCode) =>
  !e.isDeleted && e.currency === moneda && toMonthKey(e.date) === mes;

export function quienPone(expenses: Expense[], groupId: string, mes: string, moneda: CurrencyCode): FilaQuienPone[] {
  const filas = new Map<string, FilaQuienPone>();
  const fila = (userId: string) => {
    let f = filas.get(userId);
    if (!f) { f = { userId, pago: 0, leToca: 0 }; filas.set(userId, f); }
    return f;
  };
  for (const e of expenses) {
    if (e.groupId !== groupId || !delMes(e, mes, moneda)) continue;
    for (const p of expensePayers(e)) fila(p.userId).pago += p.amount;
    for (const s of e.splits) fila(s.userId).leToca += s.amount;
  }
  return [...filas.values()].sort((a, b) => b.pago - a.pago);
}

export function gruposConGasto(
  f: { expenses: Expense[]; groups: Group[]; archivedIds: string[]; me: string },
  mes: string, moneda: CurrencyCode,
): { id: string; name: string; total: number }[] {
  return gruposQueCuentan(f.groups, f.archivedIds, f.me)
    .filter(g => g.currency === moneda)
    .map(g => ({
      id: g.id, name: g.name,
      total: f.expenses.filter(e => e.groupId === g.id && delMes(e, mes, moneda)).reduce((t, e) => t + e.amount, 0),
    }))
    .filter(g => g.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/algorithms/__tests__/quienPone.test.ts --forceExit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/algorithms/quienPone.ts src/algorithms/__tests__/quienPone.test.ts
git commit -m "feat(T-308): quién pone más por grupo y grupos con gasto del mes

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Hook `useMetricas`

**Files:**
- Create: `src/screens/activity/hooks/useMetricas.ts`
- Test: `src/screens/activity/hooks/__tests__/useMetricas.test.ts`

**Interfaces:**
- Consumes: Task 1 y Task 2; stores `useExpenseStore(s => s.expenses)`, `usePersonalStore(s => s.entries)`, `usePersonalStore(s => s.budget)`, `useGroupStore(s => s.groups)`, `useArchiveStore(s => s.archivedIds)`, `useAuthStore(s => s.currentUser)`; `currentMonthKey()` de `@/src/store/personalStore`.
- Produces:
  ```ts
  export type EstadoMetricas = {
    mes: string; setMes: (m: string) => void; esMesActual: boolean;
    monedas: CurrencyCode[]; moneda: CurrencyCode | null; setMoneda: (c: CurrencyCode) => void;
    metricas: MetricasDelMes | null;                 // null si no hay moneda
    grupos: { id: string; name: string; total: number }[];
    grupoId: string | null; setGrupoId: (id: string) => void;
    filasQuienPone: FilaQuienPone[];
  };
  export function useMetricas(): EstadoMetricas;
  ```
- Reglas: la moneda elegida a mano se respeta mientras siga en `monedas`; si no, cae a `monedaInicial(monedas, budget.currency)`. Igual con el grupo: el elegido se respeta si sigue en `grupos`; si no, `grupos[0]?.id ?? null`.

- [ ] **Step 1: Write the failing test**

```ts
import { renderHook, act } from '@testing-library/react-native';
import { useMetricas } from '@/src/screens/activity/hooks/useMetricas';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore, currentMonthKey } from '@/src/store/personalStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import type { Group, PersonalEntry } from '@/src/types/models';

const YO = 'u_yo';
const hoy = Date.now();
const personal = (id: string, currency: string, amount: number): PersonalEntry => ({
  id, kind: 'expense', description: id, amount, currency, category: 'food',
  date: hoy, createdAt: hoy, updatedAt: hoy, isDeleted: false,
} as PersonalEntry);

beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: YO } as never });
  useGroupStore.setState({ groups: [] as Group[] });
  useArchiveStore.setState({ archivedIds: [] });
  useExpenseStore.setState({ expenses: [] });
  usePersonalStore.setState({
    entries: [personal('a', 'EUR', 9_000), personal('b', 'ARS', 1_000)],
    budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false },
  });
});

describe('useMetricas', () => {
  it('arranca en el mes actual y en la moneda del presupuesto', () => {
    const { result } = renderHook(() => useMetricas());
    expect(result.current.mes).toBe(currentMonthKey());
    expect(result.current.esMesActual).toBe(true);
    expect(result.current.monedas).toEqual(['EUR', 'ARS']);
    expect(result.current.moneda).toBe('ARS');
    expect(result.current.metricas?.loQueTeToco).toBe(1_000);
  });

  it('cambiar de moneda recalcula', () => {
    const { result } = renderHook(() => useMetricas());
    act(() => result.current.setMoneda('EUR'));
    expect(result.current.metricas?.loQueTeToco).toBe(9_000);
  });

  it('un mes sin datos: sin moneda y sin métricas', () => {
    const { result } = renderHook(() => useMetricas());
    act(() => result.current.setMes('2001-01'));
    expect(result.current.esMesActual).toBe(false);
    expect(result.current.moneda).toBeNull();
    expect(result.current.metricas).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/screens/activity/hooks/__tests__/useMetricas.test.ts --forceExit`
Expected: FAIL — módulo inexistente.

- [ ] **Step 3: Write minimal implementation**

```ts
import { useMemo, useState } from 'react';
import { metricasDelMes, monedasConDatos, monedaInicial, type MetricasDelMes } from '@/src/algorithms/metricasDelMes';
import { quienPone, gruposConGasto, type FilaQuienPone } from '@/src/algorithms/quienPone';
import { useExpenseStore } from '@/src/store/expenseStore';
import { usePersonalStore, currentMonthKey } from '@/src/store/personalStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import type { CurrencyCode } from '@/src/constants/currencies';

export type EstadoMetricas = {
  mes: string; setMes: (m: string) => void; esMesActual: boolean;
  monedas: CurrencyCode[]; moneda: CurrencyCode | null; setMoneda: (c: CurrencyCode) => void;
  metricas: MetricasDelMes | null;
  grupos: { id: string; name: string; total: number }[];
  grupoId: string | null; setGrupoId: (id: string) => void;
  filasQuienPone: FilaQuienPone[];
};

/** Estado de la vista Métricas (T-308). La selección es local: no se persiste. */
export function useMetricas(): EstadoMetricas {
  const expenses = useExpenseStore(s => s.expenses);
  const personalEntries = usePersonalStore(s => s.entries);
  const budget = usePersonalStore(s => s.budget);
  const groups = useGroupStore(s => s.groups);
  const archivedIds = useArchiveStore(s => s.archivedIds);
  const me = useAuthStore(s => s.currentUser?.id ?? '');

  const [mes, setMes] = useState(currentMonthKey);
  const [monedaElegida, setMoneda] = useState<CurrencyCode | null>(null);
  const [grupoElegido, setGrupoId] = useState<string | null>(null);

  const fuentes = useMemo(
    () => ({ expenses, personalEntries, groups, archivedIds, me }),
    [expenses, personalEntries, groups, archivedIds, me],
  );
  const monedas = useMemo(() => monedasConDatos(fuentes, mes), [fuentes, mes]);
  const moneda = monedaElegida && monedas.includes(monedaElegida)
    ? monedaElegida
    : monedaInicial(monedas, budget?.currency ?? null);

  const metricas = useMemo(() => (moneda ? metricasDelMes(fuentes, mes, moneda) : null), [fuentes, mes, moneda]);
  const grupos = useMemo(() => (moneda ? gruposConGasto(fuentes, mes, moneda) : []), [fuentes, mes, moneda]);
  const grupoId = grupoElegido && grupos.some(g => g.id === grupoElegido) ? grupoElegido : (grupos[0]?.id ?? null);
  const filasQuienPone = useMemo(
    () => (moneda && grupoId ? quienPone(expenses, grupoId, mes, moneda) : []),
    [expenses, grupoId, mes, moneda],
  );

  return {
    mes, setMes, esMesActual: mes === currentMonthKey(),
    monedas, moneda, setMoneda, metricas, grupos, grupoId, setGrupoId, filasQuienPone,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest src/screens/activity/hooks/__tests__/useMetricas.test.ts --forceExit`
Expected: PASS. Si algún store tiene otro nombre de campo (por ejemplo `budget` no expone `currency`), corregir el hook, no el test.

- [ ] **Step 5: Commit**

```bash
git add src/screens/activity/hooks/useMetricas.ts src/screens/activity/hooks/__tests__/useMetricas.test.ts
git commit -m "feat(T-308): hook useMetricas (mes, moneda y grupo elegidos)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `NavegadorDeMes` compartido

**Files:**
- Move: `src/screens/personal/components/PersonalMonthNav.tsx` → `src/components/NavegadorDeMes.tsx` (`git mv`), componente renombrado a `NavegadorDeMes`, misma API (`activeMonth`, `atCurrentMonth`, `onChangeMonth`) más `testID?: string` (default `'month-nav'`, el actual).
- Modify: `app/(tabs)/index.tsx:32,132` (import y uso).
- Test: los tests existentes que importen `PersonalMonthNav` (buscar con `grep -rn PersonalMonthNav src app`) pasan a importar `NavegadorDeMes`.

**Interfaces:**
- Produces: `export function NavegadorDeMes({ activeMonth, atCurrentMonth, onChangeMonth, testID }: { activeMonth: string; atCurrentMonth: boolean; onChangeMonth: (month: string) => void; testID?: string })`.

- [ ] **Step 1:** `git mv src/screens/personal/components/PersonalMonthNav.tsx src/components/NavegadorDeMes.tsx`, renombrar el export a `NavegadorDeMes`, agregar la prop `testID` con default `'month-nav'` y pasarla al `MarmolPill`; los dos `Pressable` llevan `testID={\`${testID}-anterior\`}` y `testID={\`${testID}-siguiente\`}`, y el de siguiente `accessibilityRole="button"` + `accessibilityState={{ disabled: atCurrentMonth }}` (Task 6 lo usa en sus tests). Actualizar la cabecera del comentario: ahora lo usan Personal y Métricas.
- [ ] **Step 2:** Actualizar `app/(tabs)/index.tsx` y todo test o archivo que lo importe (`grep -rn "PersonalMonthNav" src app`).
- [ ] **Step 3:** Run: `npx jest src/screens/personal src/screens/__tests__ --forceExit` y `npx tsc --noEmit 2>&1 | grep -v '^engram/'`. Expected: todo verde, sin errores de tipos.
- [ ] **Step 4: Commit**

```bash
git add -A src/components/NavegadorDeMes.tsx src/screens/personal app/\(tabs\)/index.tsx
git commit -m "refactor(T-308): el navegador de mes pasa a src/components para compartirlo con Métricas

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Bloques de Métricas + textos

**Files:**
- Create: `src/screens/activity/metricas/BloqueLoQueTeToco.tsx`, `BloqueCategorias.tsx`, `BloqueSemanas.tsx`, `BloqueQuienPone.tsx`
- Modify: `src/i18n/locales/es.json`, `en.json`, `pt.json` (objeto `activity.metrics`)
- Test: `src/screens/activity/metricas/__tests__/bloques.test.tsx`

**Interfaces:**
- Consumes: `MetricasDelMes`, `CategoriaMetrica` (Task 1); `FilaQuienPone` (Task 2); `formatMoney`; `Panel` de `@/src/components/skin/Panel` y `Band` de `@/src/components/Band` (patrón de `src/screens/personal/components/MovimientosList.tsx:38-39`: `<Panel><Band noTop>…</Band></Panel>`, que da tarjeta en Aero y banda plana en Clásico); `useColors()` de `@/src/skins/useSkin`; `Typography` de `@/src/constants/typography`.
- Produces:
  ```tsx
  BloqueLoQueTeToco({ monto, mesAnterior, moneda, nombreMes }: { monto: number; mesAnterior: number; moneda: CurrencyCode; nombreMes: string })
  BloqueCategorias({ categorias, moneda }: { categorias: MetricasDelMes['categorias']; moneda: CurrencyCode })
  BloqueSemanas({ semanas, moneda, semanaActual }: { semanas: MetricasDelMes['semanas']; moneda: CurrencyCode; semanaActual: 0|1|2|3|null })
  BloqueQuienPone({ filas, grupos, grupoId, onElegirGrupo, nombreDe, moneda }: { filas: FilaQuienPone[]; grupos: { id: string; name: string }[]; grupoId: string; onElegirGrupo: (id: string) => void; nombreDe: (userId: string) => string; moneda: CurrencyCode })
  ```

**Textos (`es.json`, dentro de `activity`):**

```json
"metrics": {
  "tab_feed": "Movimientos",
  "tab_metrics": "Métricas",
  "your_share": "Lo que te tocó",
  "vs_previous": "{{pct}}% vs {{mes}}",
  "where_it_went": "En qué se fue",
  "others": "Otras",
  "by_week": "Cómo viene el mes",
  "week_label": "S{{n}}",
  "who_pays": "Quién pone más",
  "paid_vs_share": "Barra: lo que pagó · línea: lo que le toca",
  "empty_title": "Sin movimientos este mes",
  "empty_body": "Cuando cargues gastos, acá vas a ver en qué se fue la plata.",
  "a11y_share": "Lo que te tocó en {{mes}}: {{monto}}",
  "a11y_share_delta": "Lo que te tocó en {{mes}}: {{monto}}, {{pct}}% {{dir}} que {{mesAnterior}}",
  "a11y_more": "más",
  "a11y_less": "menos",
  "a11y_category": "{{categoria}}: {{monto}}",
  "a11y_week": "Semana {{n}}: {{monto}}",
  "a11y_person": "{{nombre}} pagó {{pago}}, le toca {{leToca}}"
}
```

`en.json`: `"Activity"`, `"Metrics"`, `"Your share"`, `"{{pct}}% vs {{mes}}"`, `"Where it went"`, `"Others"`, `"How the month is going"`, `"W{{n}}"`, `"Who pays more"`, `"Bar: what they paid · line: their share"`, `"No activity this month"`, `"Once you add expenses, you'll see where the money went."`, `"Your share in {{mes}}: {{monto}}"`, `"Your share in {{mes}}: {{monto}}, {{pct}}% {{dir}} than {{mesAnterior}}"`, `"more"`, `"less"`, `"{{categoria}}: {{monto}}"`, `"Week {{n}}: {{monto}}"`, `"{{nombre}} paid {{pago}}, their share is {{leToca}}"` (mismas claves; `tab_feed` = `"Activity"`).

`pt.json`: `"Movimentos"`, `"Métricas"`, `"Sua parte"`, `"{{pct}}% vs {{mes}}"`, `"Para onde foi"`, `"Outras"`, `"Como vai o mês"`, `"S{{n}}"`, `"Quem paga mais"`, `"Barra: o que pagou · linha: a parte dele"`, `"Sem movimentos neste mês"`, `"Quando você adicionar gastos, vai ver aqui para onde foi o dinheiro."`, `"Sua parte em {{mes}}: {{monto}}"`, `"Sua parte em {{mes}}: {{monto}}, {{pct}}% {{dir}} que {{mesAnterior}}"`, `"a mais"`, `"a menos"`, `"{{categoria}}: {{monto}}"`, `"Semana {{n}}: {{monto}}"`, `"{{nombre}} pagou {{pago}}, a parte dele é {{leToca}}"`.

Nombres de categoría: claves existentes `categories.<id>`; `'otras'` usa `activity.metrics.others`.

**Comportamiento por bloque:**
- `BloqueLoQueTeToco`: monto grande (`formatMoney`), y si `mesAnterior > 0` la variación `Math.round((monto - mesAnterior) / mesAnterior * 100)` con ▲ (sube) o ▼ (baja). Con `mesAnterior === 0` no muestra comparación (testID `metricas-delta` ausente). `accessibilityLabel` con `a11y_share` o `a11y_share_delta`.
- `BloqueCategorias`: barra apilada (una `View` por categoría con `width: \`${pct}%\``) + leyenda: punto, nombre, monto. Colores por posición desde los tokens (`c.brand.primary`, `c.brand.accent`, `c.semantic.positive`, `c.semantic.negative`, `c.textTertiary`, `c.border`). Fila testID `metricas-cat-<categoria>`. La barra va `accessibilityElementsHidden` / `importantForAccessibility="no-hide-descendants"`; cada fila de leyenda tiene `accessibilityLabel` `a11y_category`.
- `BloqueSemanas`: 4 barras con alto proporcional al máximo (si todo es 0, alto 0); la `semanaActual` con `c.brand.primary`, el resto con `c.brand.primarySoft`. Debajo `week_label`. Cada barra testID `metricas-semana-<n>` y `accessibilityLabel` `a11y_week`.
- `BloqueQuienPone`: fila de chips con los grupos (reutilizar `Segmented` de `@/src/components/band/Segmented` con `variant="tabs"` y `scroll` si hay más de uno; con uno solo, el nombre como texto). Por persona: nombre, barra de lo pagado (ancho = pago / max(pago, leToca de todas) %) y marca vertical en leToca. Fila testID `metricas-persona-<userId>`, `accessibilityLabel` `a11y_person`. La nota `paid_vs_share` debajo.

- [ ] **Step 1: Write the failing test**

```tsx
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { BloqueLoQueTeToco } from '@/src/screens/activity/metricas/BloqueLoQueTeToco';
import { BloqueCategorias } from '@/src/screens/activity/metricas/BloqueCategorias';
import { BloqueSemanas } from '@/src/screens/activity/metricas/BloqueSemanas';
import { BloqueQuienPone } from '@/src/screens/activity/metricas/BloqueQuienPone';

describe('BloqueLoQueTeToco', () => {
  it('muestra la variación contra el mes anterior', () => {
    const { getByTestId } = render(<BloqueLoQueTeToco monto={11_200} mesAnterior={10_000} moneda="ARS" nombreMes="octubre" />);
    expect(getByTestId('metricas-delta')).toBeTruthy();
    expect(getByTestId('metricas-delta').props.accessibilityLabel ?? '').not.toBeNull();
  });

  it('sin mes anterior no muestra comparación', () => {
    const { queryByTestId } = render(<BloqueLoQueTeToco monto={11_200} mesAnterior={0} moneda="ARS" nombreMes="octubre" />);
    expect(queryByTestId('metricas-delta')).toBeNull();
  });
});

describe('BloqueCategorias', () => {
  it('una fila por categoría, en el orden recibido, con «otras» incluida', () => {
    const { getAllByTestId } = render(<BloqueCategorias moneda="ARS" categorias={[
      { categoria: 'food', monto: 5_000 }, { categoria: 'otras', monto: 1_000 },
    ]} />);
    expect(getAllByTestId(/^metricas-cat-/).map(n => n.props.testID)).toEqual(['metricas-cat-food', 'metricas-cat-otras']);
  });
});

describe('BloqueSemanas', () => {
  it('dibuja las 4 semanas aunque estén en 0', () => {
    const { getAllByTestId } = render(<BloqueSemanas moneda="ARS" semanas={[0, 0, 0, 0]} semanaActual={null} />);
    expect(getAllByTestId(/^metricas-semana-/)).toHaveLength(4);
  });
});

describe('BloqueQuienPone', () => {
  const filas = [{ userId: 'u_sofi', pago: 9_000, leToca: 3_000 }, { userId: 'u_yo', pago: 0, leToca: 3_000 }];
  const grupos = [{ id: 'g1', name: 'Bariloche' }, { id: 'g2', name: 'Asado' }];

  it('una fila por persona con su nombre', () => {
    const { getByTestId, getByText } = render(
      <BloqueQuienPone filas={filas} grupos={grupos} grupoId="g1" onElegirGrupo={jest.fn()} nombreDe={id => (id === 'u_sofi' ? 'Sofi' : 'Vos')} moneda="ARS" />);
    expect(getByTestId('metricas-persona-u_sofi')).toBeTruthy();
    expect(getByText('Sofi')).toBeTruthy();
  });

  it('tocar otro grupo avisa cuál', () => {
    const onElegir = jest.fn();
    const { getByText } = render(
      <BloqueQuienPone filas={filas} grupos={grupos} grupoId="g1" onElegirGrupo={onElegir} nombreDe={() => 'x'} moneda="ARS" />);
    fireEvent.press(getByText('Asado'));
    expect(onElegir).toHaveBeenCalledWith('g2');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/screens/activity/metricas --forceExit`
Expected: FAIL — módulos inexistentes.

- [ ] **Step 3: Implement** los cuatro componentes con el comportamiento de arriba y las claves en los tres JSON (es primero). Cada componente envuelto en `<Panel><Band noTop>…</Band></Panel>`; el título de bloque con `Typography` y `c.textTertiary`. Sin estilos hardcodeados de color: todo desde `useColors()`. Cada archivo < 260 líneas.
- [ ] **Step 4: Run** `npx jest src/screens/activity/metricas src/i18n --forceExit` → PASS. Si existe un test de paridad de claves i18n, también tiene que pasar.
- [ ] **Step 5: Commit**

```bash
git add src/screens/activity/metricas src/i18n/locales
git commit -m "feat(T-308): bloques de Métricas (lo que te tocó, categorías, semanas, quién pone más) en es/en/pt

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: `VistaMetricas` y segmento en Actividad

**Files:**
- Create: `src/screens/activity/metricas/VistaMetricas.tsx`
- Modify: `app/(tabs)/activity.tsx`
- Test: `src/screens/activity/metricas/__tests__/VistaMetricas.test.tsx` y el test de pantalla de Actividad existente (buscar con `grep -rln "activity" src/screens/__tests__ app`) — agregar un caso.

**Interfaces:**
- Consumes: `useMetricas()` (Task 3), `NavegadorDeMes` (Task 4), bloques (Task 5), `Segmented`, `monthLabel` de `@/src/screens/personal/utils/monthLabel`, `useUserStore(s => s.getUserName)`, `mismaPersona` + `t('common.you')` para el nombre propio.
- Produces: `export function VistaMetricas(): JSX.Element`.

**Comportamiento:**
- `VistaMetricas`: arriba `NavegadorDeMes` (testID `metricas-mes`) con `atCurrentMonth={esMesActual}`. Debajo, si `monedas.length > 1`, chips de moneda (`Segmented` `variant="tabs"`, testID por opción del propio componente); con una sola moneda no se muestran chips.
- Si `moneda === null`: estado vacío (testID `metricas-vacio`) con `empty_title` y `empty_body`; las flechas siguen activas.
- Si hay moneda: `BloqueLoQueTeToco` (`nombreMes` = `monthLabel(mesAnteriorDe(mes))` para la comparación), `BloqueCategorias`, `BloqueSemanas` (`semanaActual` = semana de hoy si `esMesActual`, si no `null`), y `BloqueQuienPone` **sólo si** `grupoId` no es null.
- `activity.tsx`:
  - Estado local `const [vista, setVista] = useState<'feed' | 'metricas'>('feed')`.
  - En `ListHeaderComponent`, primero `Segmented` con `tab_feed` / `tab_metrics` (testID `actividad-vista`), después:
    - `vista === 'feed'`: lo de hoy (`ActivityFilterTabs` + `ActivitySearchBar`).
    - `vista === 'metricas'`: `<VistaMetricas />`.
  - Con `vista === 'metricas'`: `data={[]}`, `ListFooterComponent={null}`, `ListEmptyComponent={null}`. Así el scroll y el header colapsable siguen siendo los del mismo `AnimatedFlashList`.
  - `useMarcarActividadVista` y el contador «sin ver» no cambian.

- [ ] **Step 1: Write the failing test**

```tsx
import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import { VistaMetricas } from '@/src/screens/activity/metricas/VistaMetricas';
import { usePersonalStore } from '@/src/store/personalStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useArchiveStore } from '@/src/store/archiveStore';
import { useAuthStore } from '@/src/store/authStore';
import type { PersonalEntry } from '@/src/types/models';

const hoy = Date.now();
const entrada = (currency: string): PersonalEntry => ({
  id: currency, kind: 'expense', description: currency, amount: 1_000, currency, category: 'food',
  date: hoy, createdAt: hoy, updatedAt: hoy, isDeleted: false,
} as PersonalEntry);

beforeEach(() => {
  useAuthStore.setState({ currentUser: { id: 'u_yo' } as never });
  useGroupStore.setState({ groups: [] });
  useArchiveStore.setState({ archivedIds: [] });
  useExpenseStore.setState({ expenses: [] });
});

describe('VistaMetricas', () => {
  it('sin datos en el mes muestra el estado vacío', () => {
    usePersonalStore.setState({ entries: [], budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false } });
    const { getByTestId } = render(<VistaMetricas />);
    expect(getByTestId('metricas-vacio')).toBeTruthy();
  });

  it('con datos muestra los bloques; sin grupos no hay «quién pone más»', () => {
    usePersonalStore.setState({ entries: [entrada('ARS')], budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false } });
    const { queryByTestId, getAllByTestId } = render(<VistaMetricas />);
    expect(queryByTestId('metricas-vacio')).toBeNull();
    expect(getAllByTestId(/^metricas-semana-/)).toHaveLength(4);
    expect(queryByTestId(/^metricas-persona-/)).toBeNull();
  });

  it('en el mes actual la flecha › está deshabilitada; al volver un mes se habilita', () => {
    usePersonalStore.setState({ entries: [entrada('ARS')], budget: { currency: 'ARS', monthlyAmount: 0, includeOwedToMe: false } });
    const { getByTestId } = render(<VistaMetricas />);
    // NavegadorDeMes: el segundo Pressable es «siguiente»; exponer testIDs
    // `<testID>-anterior` / `<testID>-siguiente` en Task 4 si hace falta para esto.
    expect(getByTestId('metricas-mes-siguiente').props.accessibilityState?.disabled).toBe(true);
    fireEvent.press(getByTestId('metricas-mes-anterior'));
    expect(getByTestId('metricas-mes-siguiente').props.accessibilityState?.disabled).toBe(false);
  });
});
```

> Este test usa `metricas-mes-anterior` / `metricas-mes-siguiente`: en Task 4, `NavegadorDeMes` pone `testID={\`${testID}-anterior\`}` y `\`${testID}-siguiente\`` en sus dos `Pressable` y `accessibilityState={{ disabled: atCurrentMonth }}` en el de siguiente. Si Task 4 ya se hizo sin eso, agregarlo acá.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest src/screens/activity/metricas/__tests__/VistaMetricas.test.tsx --forceExit`
Expected: FAIL — módulo inexistente.

- [ ] **Step 3: Implement** `VistaMetricas` y los cambios de `activity.tsx` según «Comportamiento». En el test de pantalla de Actividad, agregar: «tocar Métricas oculta el filtro de grupos y muestra la vista de métricas; volver a Movimientos la oculta».
- [ ] **Step 4: Run** `npx jest src/screens/activity app src/screens/__tests__ --forceExit`, `npx tsc --noEmit 2>&1 | grep -v '^engram/'`, `npm run lint`. Expected: verde, sin errores de tipos ni de lint nuevos. Correr también `perfVistasActividad` y `perfTabs` (`npx jest perf --forceExit`): el feed no puede pasar su tope (450).
- [ ] **Step 5: Commit**

```bash
git add src/screens/activity app/\(tabs\)/activity.tsx src/screens/__tests__
git commit -m "feat(T-308): segmento Movimientos/Métricas en Actividad

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Cierre

- [ ] Suite completa: `npx jest --forceExit --testPathIgnorePatterns=engram --testPathIgnorePatterns=integration` → verde.
- [ ] `docs/FEATURES.md`: la fila «Gráficos y estadísticas» pasa a «Sí (Métricas en Actividad: una moneda por vez, sin conversión)».
- [ ] Commit `docs(T-308): FEATURES con Métricas`.
- [ ] Reporte final: archivos tocados, tests agregados, resultado de perf.
