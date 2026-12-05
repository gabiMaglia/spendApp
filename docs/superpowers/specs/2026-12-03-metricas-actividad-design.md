# Métricas en Actividad — diseño

**Estado:** aprobado por el PO 2026-12-03 (brainstorming; opción A del artifact https://claude.ai/artifact/Sk6Dsy7uDqvt1KjRbtqEp7).
**Ticket:** T-308 (a crear).

## Problema

La app no tiene ninguna métrica ni gráfico (`docs/FEATURES.md`: «Gráficos y estadísticas: No»). El PO quiere poder responder, desde Actividad:

1. ¿En qué se va la plata? (por categoría)
2. ¿Cómo viene el mes? (en el tiempo, contra el mes anterior)
3. ¿Quién pone más? (por persona, dentro de un grupo)
4. ¿Cuánto me tocó a mí? (mi parte, no el total del grupo)

## Decisiones del PO

| Tema | Decisión |
|---|---|
| Lugar | Actividad suma un selector segmentado **Movimientos / Métricas** arriba del contenido. Movimientos es el feed de hoy, sin cambios, y es lo que se ve al entrar. |
| Monedas | **Una moneda por vez**, elegida con chips. Nunca se convierte ni se mezcla (regla 7). Los chips muestran sólo monedas con datos en el mes. |
| Moneda inicial | La del presupuesto personal si tiene datos ese mes; si no, la de más movimientos del mes. |
| Período | Mes calendario con flechas ‹ ›, como Personal. No se puede pasar del mes actual. |
| Cifra principal | **«Lo que te tocó»**: mi parte de los gastos de grupo + mis gastos personales. Se llama así a propósito: el «Gastado» de Personal es otra cuenta (lo que salió de mi bolsillo, ADR-006 d3, T-229) y no puede parecer que los dos números miden lo mismo. |
| Comparación | Contra el mes anterior en la misma moneda, en %. Si el mes anterior es 0, no se muestra comparación. |
| «Quién pone más» | Siempre de **un grupo**. Arranca en el grupo con más gasto del mes en esa moneda; se cambia con un selector. |
| Skins | Igual en Aero y Clásico, claro y oscuro: mismos bloques; la terminación (tarjeta flotante o banda plana) sale de las superficies de skin existentes. |

## Qué cuenta

**«Lo que te tocó» en el mes M y la moneda C:**

- Gastos de grupo no borrados (`isDeleted !== true`), de grupos que cuentan para mí (`gruposQueCuentan`), con `currency === C` y `date` dentro de M: suma de **mi split** (`splits` donde `mismaPersona(userId, yo)`). Si no participo del gasto, aporta 0.
- Movimientos personales de `kind === 'expense'` no borrados, en C y M: su `amount`.
- **No cuentan:** ingresos, saldados (`payment_in` / `payment_out`, pagos de grupo), arrastres (`carryover`), réplicas guardadas viejas (`group_replicated`, ya cubiertas por el gasto de grupo de origen) y gastos borrados.

**Categorías:** la del gasto de grupo (`ExpenseCategory`) o la del movimiento personal (las de gasto de `PersonalCategory`). Se ordenan de mayor a menor. Con 6 o menos se muestran todas; con 7 o más, las 5 mayores y el resto agrupado en «Otras» (así «Otras» nunca contiene una sola categoría).

**Semanas del mes:** 4 barras por día del mes: 1–7, 8–14, 15–21 y 22 al último día. En el mes actual, la barra de la semana en curso va destacada y las siguientes vacías.

**Quién pone más (grupo G, M, C):** por cada persona que aparece en los splits o pagadores de los gastos de G en M: **lo que pagó** (`expensePayers`) y **lo que le toca** (suma de sus splits). Se dibuja barra = pagó, marca = le toca. Ordenado por lo que pagó. Sólo grupos cuya moneda es C.

Montos siempre en unidades menores y formateados con `Intl.NumberFormat` según la moneda (CLP/PYG sin decimales).

## Arquitectura

**Lógica pura** — `src/algorithms/metricasDelMes.ts`, sin stores ni React:

```ts
metricasDelMes({ expenses, personalEntries, groups, archivedIds, me, mes, moneda })
  → { loQueTeToco, mesAnterior, categorias: {categoria, monto}[], semanas: number[4] }

quienPone({ expenses, groupId, mes, moneda }) → { userId, pago, leToca }[]

monedasConDatos({ ... , mes }) → CurrencyCode[]        // para los chips
monedaInicial(monedas, presupuesto) → CurrencyCode | null
gruposConGasto({ expenses, groups, archivedIds, me }, mes, moneda) → { id, name, total }[]  // el primero es el grupo inicial
```

**Hook** — `src/screens/activity/hooks/useMetricas.ts`: lee los stores, guarda mes/moneda/grupo elegidos en estado local y memoiza los cálculos.

**UI** — `src/screens/activity/metricas/`:

- `VistaMetricas.tsx`: compone barra de mes + chips + los cuatro bloques. Sólo se monta cuando el segmento es Métricas (no pesa sobre el feed ni sobre `perfVistasActividad`).
- `BloqueLoQueTeToco.tsx`, `BloqueCategorias.tsx`, `BloqueSemanas.tsx`, `BloqueQuienPone.tsx`.
- Gráficos con `View` y anchos en % (barra apilada, barras por semana, barra + marca). **Sin dependencias nuevas** ni rebuild nativo.
- Navegación de mes: reutilizar `PersonalMonthNav` si su API alcanza; si está atada a Personal, extraer la parte genérica a `src/components/` (regla de componentes reutilizables).
- Selector segmentado: el `Segmented` existente.

**Pantalla** — `app/(tabs)/activity.tsx` suma el segmento y alterna entre el feed y `VistaMetricas`. El segmento no se persiste: al entrar, Movimientos.

## Estados

- **Sin datos en el mes** (ninguna moneda): estado vacío con texto y flechas de mes activas.
- **Moneda sin grupos** (sólo gastos personales): el bloque «Quién pone más» no se muestra.
- **Grupo con una sola persona activa**: el bloque se muestra con una fila.
- **Mes actual**: la flecha › deshabilitada.

## Accesibilidad e i18n

- Cada bloque expone un `accessibilityLabel` con su lectura en texto («Lo que te tocó en noviembre: 567.600 pesos, 12% más que octubre»); los dibujos van ocultos a lectores.
- Todos los textos en `es`/`en`/`pt` bajo `activity.metrics.*`. Nombres de categoría: las claves existentes de `categories`.

## Pruebas

- `metricasDelMes`: happy path; sólo personales; sólo grupo; gasto donde no participo (0); borrados, saldados, ingresos, arrastres y `group_replicated` excluidos; otra moneda excluida; límites de mes (primer y último día, zona horaria local); mes anterior en 0 sin comparación; más de 5 categorías → «Otras»; CLP sin decimales.
- `quienPone`: varios pagadores, persona que pagó y no participa, grupo de otra moneda, mes sin gastos.
- `monedaInicial` / `grupoInicial`: con y sin presupuesto, empate.
- Componentes: qué se muestra en cada estado (vacío, sin grupos, una persona), el segmento alterna vistas, las flechas cambian el mes y › se deshabilita en el mes actual, el chip cambia la moneda.
- Sin tests de colores ni tamaños.

## Fuera de alcance

- Conversión a una moneda común.
- Períodos personalizados, año, comparación entre grupos.
- Persistir el segmento o la selección.
- Exportar métricas.
