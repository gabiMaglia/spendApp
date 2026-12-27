# Algoritmos: reparto, deuda, saldo y salida

**Describe lo que corre hoy** (reescrito 2026-09-29 tras la auditoría de negocio, `engram/qa/auditoria-negocio-2026-09-29.md`). Cada sección nombra el archivo real; si el código y este documento difieren, gana el código y hay que corregir acá.

Reglas transversales:

- **Todos los montos son enteros en la menor unidad de su moneda** (ADR-002): 1.234,56 ARS es `123456`; 1.500 CLP es `1500`. Nada de floats, nada de `Math.round(x*100)/100`, nada de epsilon. «Saldado» es `=== 0`.
- **Las monedas nunca se mezclan.** Cada grupo tiene UNA moneda (se elige al crearlo, `app/groups/new.tsx`) y todos sus gastos y pagos van en ella. Los totales convertidos que muestran Personal, Grupos y Amigos son valores de pantalla (`src/services/fx.ts`, `fxTotals.ts`) y nunca entran a un registro.
- **Los ids de persona entran por `idCanonico()`** (T-048): quien enlazó dos cuentas tiene registros con las dos identidades y el cálculo las colapsa al entrar, no al comparar.
- **Determinismo entre teléfonos:** todo resto de una división se reparte con un criterio fijo (userId ascendente, o el orden de la matriz), para que dos dispositivos que calculan por separado lleguen al mismo número.

---

## 1 · Dividir un gasto — `src/algorithms/buildSplits.ts`

`buildSplits(total, memberIds, mode, values?)` (`mode`: `equal`, `shares` o `custom`) devuelve `Split[]` cuya suma es EXACTAMENTE `total`.

| Modo | `values` | Cómo reparte el resto |
|---|---|---|
| `equal` | — | `floor(total/n)` a todos; las `total − base·n` unidades sobrantes van de a 1 a los primeros por userId ascendente |
| `shares` | partes enteras ≥ 0 por miembro | `floor(total·sh/Σsh)`; resto de a 1 por userId ascendente, saltando a quien tiene 0 partes |
| `custom` | un monto por miembro **menos el último** | el último recibe `total − Σ otros` |

La pantalla Nuevo gasto (`src/screens/expense/repartoDeGasto.ts`) expone sólo `equal` y `percentage` (con «mismo %» y «% a medida»; el último miembro recibe `100 − Σ`). Los porcentajes no pasan por `buildSplits`: los resuelve `splitsPorPorcentajes` (`recurringSplits.ts`), que comparten la pantalla y las plantillas recurrentes. `shares` y `custom` se usan al editar un gasto guardado y al materializar plantillas.

### Editar un gasto — `repartoEnEdicion.ts` (T-310)

Lo que el usuario no tocó, no cambia. Participan los del `split` guardado, no los miembros actuales del grupo.

| Qué se tocó | Qué se guarda |
|---|---|
| Nada de monto ni reparto | `splits`, `splitMode`, `paidById` y `payers` tal cual, en los cuatro modos |
| El monto | `equal`: partes iguales entre los mismos · `percentage`: sus mismos % (dos decimales, el último guardado recibe el resto) · `custom` / `shares`: proporcional a las partes guardadas (`buildSplits` con `shares`), suma exacta, mismo modo |
| El reparto | `equal`: entre los participantes, más los miembros nuevos que se sumen con su botón (T-328; sacarlos a todos recupera lo guardado) · `percentage`: participantes y, en 0 %, los miembros nuevos (quien queda en 0 no se guarda) |

`custom` y `shares` no se tipean en la pantalla: se muestran con su nombre y volver a elegirlos recupera lo guardado. No se puede cambiar de grupo al editar.

## 2 · Varios pagadores — `src/algorithms/payers.ts`

Un gasto lleva `paidById` (pagador principal, siempre) y opcionalmente `payers: [{userId, amount}]` cuya suma es exactamente `amount`. **Nadie lee esos campos directo:** `expensePayers(expense)` normaliza las dos formas (sin `payers` ⇒ un pagador que puso el total). `primaryPayerId` es el que más puso, con desempate por userId menor. `normalizePayers` descarta los que pusieron 0 y devuelve `payers: undefined` cuando queda uno solo (la clave va SIEMPRE, porque al editar se aplica con spread).

Al editar (`src/screens/expense/pagadores.ts`, T-310) el desglose se precarga; sin cambios se guarda tal cual, si cambia el total la suma tiene que volver a dar exacta, y pasar a un solo pagador es una acción explícita. Quien puso plata y ya no está en el grupo sigue en la lista.

## 3 · Deuda por par, sin compensar — `src/algorithms/deudasDelGrupo.ts`

Es la **definición de deuda** del producto (ADR-006, enmienda T-225): dentro de cada grupo, por moneda, **lo que A le debe a B y lo que B le debe a A son dos números distintos** y ninguno achica al otro.

```
deudasDelGrupo(expenses, payments, memberIds) → DeudaPar[]  // {deudor, acreedor, currency, monto > 0}
```

1. Por cada gasto vivo: cada participante del `split` le debe su parte a quien pagó. Con varios pagadores, la parte de cada participante se reparte entre los pagadores **en proporción a lo que puso cada uno**, en enteros y con los dos márgenes exactos (`repartirEntrePagadores`: filas = partes, columnas = lo pagado; primero el piso `floor(parte·pago/total)`, después los centavos sobrantes en orden de matriz). Un participante que también pagó no se debe a sí mismo.

   **Neteo dentro del gasto (T-322, sólo gastos marcados).** Si el id lleva la marca, antes de repartir se calcula por persona `puso − parte`: sólo quien queda debiendo le debe a quien puso de más (100 pagados 50 y 50, a medias → nadie debe). Con un solo pagador da lo mismo. Si las partes no suman lo pagado, no se netea. Entre gastos distintos sigue sin compensarse.
   - La marca (`marcaDeReparto.ts`) va en el id: `n1_<uuid>` en todo gasto cargado a mano; las cuotas la heredan (`rec_de_n1_<uuid>_<vencimiento>`). No es un campo nuevo porque rompería la firma en 1.0.7 y 1.0.9. El id no cambia al editar, restaurar ni traspasar, así que un gasto conserva su regla de por vida.
   - Lo anterior a la marca se calcula como siempre: netearlo reabriría pares ya saldados.
   - Se netea con los ids del registro y se canonicaliza después: los alias son de cada teléfono y no pueden cambiar los pares entre terceros.
   - **1.0.7 / 1.0.9** (no conocen la marca) ven las deudas cruzadas del mismo gasto (A debe 25 a B y B debe 25 a A). Si el viejo paga sus 25, los dos ven «B debe 25 a A»; cuando B los devuelve, todo en cero.
   - ⚠️ Mientras convivan versiones, **los pares pueden no coincidir entre teléfonos, aunque nadie salga del grupo**; el neto de cada persona coincide siempre. Ej.: 90 en tercios, A puso 60 y B 30. El nuevo muestra C→A 30; el viejo, A→B 10, B→A 20, C→A 20 y C→B 10.
     - C salda desde el viejo (20 a A, 10 a B): el viejo lo da por saldado; el nuevo muestra C→A 10 y B→C 10, con C en neto 0. Desde un teléfono nuevo, C no puede salir sin dos pagos que se anulan.
     - C salda desde el nuevo (30 a A): el viejo muestra A→C 10 y C→B 10.
     - Si además alguien sale: quien en el nuevo no debe nada puede salir aunque el viejo lo muestre con deudas cruzadas, y el viejo deja de contarlas (punto 3). B sale: el nuevo muestra C→A 30, el viejo C→A 20 (el neto de C sigue en −30 en los dos: en el viejo, los pares dejan de sumarlo).
   - Se resuelve actualizando todos los teléfonos: pasan a ver los mismos pares. Los que hayan quedado de pagos hechos entretanto se cierran con pagos.
2. Por cada pago vivo A→B: **baja sólo lo que A le debe a B**. Si el pago excede esa deuda, el excedente queda como deuda de B con A (como en Splitwise: pagar de más invierte la deuda).
3. Una deuda con alguien que **no está en el roster** no se cuenta. ⚠️ Es el hallazgo H-1 de la auditoría: si alguien saliera con deuda viva, las deudas que los demás tenían «a través» de esa persona desaparecerían del par mientras el neto (§4) las conserva. Por eso nadie sale con deuda viva (§7).

Helpers: `deudaEntre(deudas, deudor, acreedor, currency)`, `totalesDeUsuario(deudas, userId)` → `[{currency, owedToYou, youOwe}]`.

**Invariante con test de propiedad** (`deudasDelGrupo.test.ts`, 40 escenarios; `repartoNeteado.test.ts`, 200 con gastos marcados y sin marcar): para cada persona, `owedToYou − youOwe` = su neto de §4.

## 4 · Neto por persona — `src/algorithms/calculateBalances.ts`

`calculateBalancesByCurrency(expenses, payments, memberIds)` devuelve, por persona y moneda, `Σ lo que puso − Σ su parte + Σ pagos hechos − Σ pagos recibidos`. Positivo = le deben, negativo = debe. Sólo cuenta a quienes están en `memberIds`; los ids ajenos se ignoran al acreditar.

El neto **ya no define cuánto debe nadie**. Sirve para:
- el «Balance de grupo» debajo del timeline del detalle;
- la tarjeta de cada amigo en Amigos (neto de esa persona sumando grupos);
- el traspaso (§8).

`calculateBalances(expenses, memberIds)` es la versión mono-moneda y sin pagos; ninguna pantalla la llama.

## 5 · Qué pagos y qué grupos cuentan

- `pagosQueCuentan(payments, group)` (`settlementStatus.ts`): del grupo y sin tombstone. Es la **única puerta** de los pagos al balance; un test escanea el árbol para que nadie filtre `payments` a mano.
- `gruposQueCuentan(groups, archivedIds, userId)` (`gruposQueCuentan.ts`): no borrados, no archivados, donde soy miembro (con identidad vieja incluida). Lo usan los casilleros de Grupos/Personal/Amigos y Saldar desde Amigos.

## 6 · Saldar

**Reglas (ADR-006 d1/d2 + T-225):** saldar es direccional («yo no te debo más», lo que vos me debés queda intacto); se salda a una persona.

| Desde | Monto | Registros | Archivo |
|---|---|---|---|
| Detalle de grupo, «de a uno» | prellenado con `deudaEntre(from, to)`; parcial permitido; tope = esa deuda (`topeDelSaldo`) | 1 `Payment` | `useDeudaDelPar.ts`, `useGuardarSaldo.ts` |
| Detalle de grupo, «Todo» | `Σ lo que debo en el grupo`; si el monto no cubre, `repartoParejo` reparte de a 1 unidad de mayor a menor acreedor, nunca más de lo debido a cada uno | 1 `Payment` por acreedor | `repartoSaldo.ts` |
| Amigos | la **totalidad** de lo que le debo a esa persona, sin parcial | 1 `Payment` por grupo compartido (y por moneda) | `saldoSinCompensar.ts`, `useSaldoConAmigo.ts` |

Cualquier miembro puede registrar un pago, incluso en nombre de otro («De:»), y cuenta al instante: no hay acuse (T-186). No hay simplificación de deudas: nada propone ni aplica transferencias entre terceros.

`Payment.targetCurrency`/`exchangeRate` se leen en los cálculos pero **no tienen UI**: hoy un pago va siempre en la moneda del grupo.

## 7 · Salir, expulsar y borrar la cuenta

**Regla (decisión del PO 2026-09-29, auditoría H-1):** no se sale ni se expulsa a nadie mientras haya **cualquier deuda viva en cualquier dirección** con quien se va, como Splitwise («settle up first») y Tricount. No existe absorción de saldo: nadie se hace cargo de la deuda de otro.

- **Salir** (`useAccionesDeGrupo.handleLeave`): si `deudasDelGrupo` tiene alguna entrada donde soy deudor o acreedor → bloqueado con modal que lista, por persona, cuánto me deben y cuánto debo (`cuentasPorPersona`) y ofrece Saldar. Sin deuda → `salirDelGrupo` (baja en el roster, publicar, marcar pendiente de drenaje, purgar copia local).
- **Expulsar** (sólo el creador, `expulsarDelGrupo.ts`): mismo predicado sobre las deudas del expulsado con cualquiera; bloqueado si hay alguna, con el mismo modal.
- **Borrar la cuenta** (`deleteAccount.ts`, `salidasAlBorrar.ts`): sale sola de los grupos donde no tiene deuda viva en ninguna dirección (mismo predicado); donde la tiene queda como «Cuenta borrada» con sus importes intactos.
- **Borrar el grupo** (creador, `MenuDeGrupo`): tombstone para todos; el modal lista los saldos abiertos antes de confirmar.

Roster: `miembros: {userId: {estado, at}}` se une por clave (gana el `at` mayor) y `memberIds` es derivado (`roster.ts`). Irse no borra los gastos de quien se fue: siguen ahí para los demás.

**Cambios sobre quien ya salió (T-388, `saldoSinCobrar.ts`).** La edición y el borrado siguen libres. Antes de editar plata, borrar o restaurar un gasto que cambie, para algún miembro, la diferencia entre su neto y lo que muestran sus deudas (`dejaSinExplicar`; el monto, el pagador o el reparto de alguien que ya no está; los centavos del redondeo no cuentan), se avisa que esa diferencia no se va a poder cobrar ni pagar. Si el gasto o el roster cambian con el aviso abierto, no se escribe nada. Límite: sólo avisa en el teléfono que hace el cambio; los pagos no avisan.

## 8 · Traspaso a grupo nuevo — `groupCarryOver.ts`, `groupTraspaso.ts`

Un grupo avisa a los 350 gastos y a los 450 no acepta uno más cargado a mano (`groupLimits.ts`, techo del sobre); las cuotas recurrentes se siguen creando y nada lo archiva solo (T-369). Traspasar crea un grupo nuevo con el mismo roster y **un `Expense` de traspaso por moneda con saldo**: los acreedores netos como `payers`, los deudores netos como `splits`. El viejo queda archivado de forma irrevocable y sus recurrentes pasan al nuevo como plantillas nuevas (§9). Traslada **lo que cada uno ve** (`saldosVisibles`, T-386): lo que le deben menos lo que debe contando sólo pares entre miembros vigentes, que siempre suma 0. Con saldos sanos es el neto de siempre. Si alguien que ya salió quedó con saldo (una edición o un borrado posterior), esa diferencia no se traslada. El gasto de traspaso compensa por persona: con tres o más, los pares pueden quedar repartidos distinto que en el viejo, pero el total de cada uno no cambia. Si los saldos no cerraran, el traspaso se cancela antes de escribir.

  Los `tra_` descuadrados que creó una 1.0.9 no se migran: `splits` no suma `amount`, la 1.0.9 los muestra según `splits` (deuda de más o de menos); desde esta versión el saldo pendiente, derivado en lectura, corrige la diferencia en el teléfono que tiene el grupo viejo.

**Cada teléfono archiva el suyo (T-311, `archivarTraspasados.ts`).** El archivado no viaja; viaja `supersededByGroupId` (una vez puesta, el merge no la borra) y traspasar publica también el grupo viejo. Se archiva por `limit` en cuanto el sucesor está en el teléfono (vivo y soy miembro). Se evalúa tras cada merge del sync, al hidratar la sesión (repara los traspasos de la 1.0.9 y anteriores) y tras restaurar un respaldo. La marca de un traspaso viejo la vuelve a publicar, una vez y sin timbre, sólo quien ya tenía el grupo archivado por `limit`.

**Saldo pendiente (`libroDeDeudas.ts`).** El gasto de traspaso copia lo que sabía quien traspasó. Lo que ese teléfono no tenía, o se carga después en el viejo, se deriva **en lectura**: residuo = lo que se ve en el grupo viejo (sin quien ya había salido al traspasar, salvo que haya entrado en lo trasladado) − lo que los gastos de traspaso dejan a la vista (así un `tra_` descuadrado de la 1.0.9 no tapa lo que llega tarde, y el grupo nuevo muestra lo mismo que el viejo), por persona y moneda, sumado al nuevo como un gasto **virtual** (`res_<grupoViejo>_<MONEDA>`) que no se guarda, no se publica ni se firma. Se calcula con los ids de los registros, sin los alias de quien mira, así dos teléfonos reparten los mismos pares (T-355). Se salda con un pago normal en el grupo nuevo. Si un pago llegado tarde deja lo trasladado y el residuo en sentidos opuestos, se cancelan con dos pagos virtuales. `libroDeDeudas` es la única entrada para calcular deuda o saldo (guard en `libroDeDeudas.guard.test.ts`); el grupo traspasado devuelve un libro vacío y no se puede salir de él (su copia explica el saldo del nuevo). El gasto virtual no entra en Personal, Métricas, feed, límite de 450, respaldo ni CSV; el detalle del grupo nuevo lo muestra como «Saldo pendiente de <grupo anterior>». Un gasto de traspaso borrado a propósito sigue contando como trasladado.

**Cuotas heredadas (T-345, `cuotasHeredadas.ts`).** Quien no se enteró del traspaso puede crear en el viejo una cuota que el nuevo también crea. No cuenta (deudas, Métricas ni Personal; sí se ve en el grupo viejo y en el CSV, es historial) la cuota `rec_` del viejo que vence DESPUÉS del `createdAt` del nuevo y cuya plantilla tiene heredera: una plantilla EN el grupo nuevo (`groupId`), de id `<plantillaVieja>~<azar>`, borrada o no. La parte al azar impide ocupar ese id desde el viejo, y lo que entra por el viejo no puede declararse del nuevo. Sin heredera (traspasos de la 1.0.9, que conservaban el id, o una plantilla que quien traspasó no tenía) se cuenta como siempre. Al salir del grupo nuevo se va la heredera: las cuotas del viejo que no se contaban quedan anuladas en Personal (un `rep_` borrado, T-366). La que llega del buzón DESPUÉS de salir no se cuenta si Personal ya tiene congelada la de un grupo sucesor con el mismo origen y vencimiento (T-370, `yaContadaPorHeredera`); si no la tiene, cuenta. Los sucesores que ya no están se siguen por los pares vistos (`sucesoresVistos`), así vale saliendo de dos traspasos seguidos.

El corte y lo materializado al traspasar usan el mismo reloj (`syncedNow`). Si el teléfono ya tiene una cuota posterior (otro reloj adelantado), el alta del nuevo se corre hasta ella, sólo si es una cuota que la regla da de verdad, no está borrada y no pasa de ahora + 48 h (`MARGEN_DE_CUOTA_MS`).

Cuando el grupo nuevo ya no está para mí (salí o se borró) el viejo tampoco muestra deudas y se puede salir: para salir del nuevo hubo que saldar todo. El cartel de saldo pendiente muestra, por par y moneda, lo menor entre lo pendiente y la deuda de hoy. Lo pagado en el grupo nuevo cubre primero lo trasladado y después lo pendiente, así un gasto nuevo no resucita un cartel ya pagado (T-335). La marca de «sucesor visto» es por par `viejo:sucesor` y se une al enlazar cuentas.

Límites conocidos:
- **Viejo a medio bajar:** el residuo se calcula contra lo que haya. Si el completo da «B le debe 100 a A» y sólo bajó un gasto de 400 a medias pagado por B, se ve «A le debe 200 a B» hasta que termina de bajar (o se reintenta la rebanada retenida); saldar en esa ventana puede salir al revés.
- **Quien no es miembro del nuevo:** si alguien entra al viejo después del traspaso (desde la 1.0.9) y carga un gasto de 900 a tercios, sin traspaso C cobraría 600; en el nuevo sólo queda la deuda entre A y B, y la de C desaparece sin aviso.

No cubre: dos traspasos simultáneos del mismo grupo (se duplica), y un teléfono del grupo nuevo que no tiene el viejo ve sólo lo trasladado.

**El gasto de traspaso (`traspaso.ts · esGastoDeTraspaso`)** tiene id `tra_<grupoNuevo>_<MONEDA>`; los anteriores (id UUID) se reconocen por estar en un grupo sucesor y haber nacido junto con él. Cuenta para las deudas y para nada más: Personal y Métricas lo ignoran, y la app no lo deja editar. Métricas suma además los gastos de los traspasados con sucesor presente, cada uno en su mes (`gruposDeConsumo`; las deudas siguen con `gruposQueCuentan`).

## 9 · Recurrentes — `recurrence.ts`, `materializeRecurring.ts`

Plantillas con `frequency` semanal/quincenal/mensual/anual ancladas a `startDate` (el 31 cae al 28 en febrero y vuelve al 31). Al abrir la app se materializan TODOS los vencimientos posteriores a `lastMaterializedAt` (recuperación tras meses cerrada), con id determinista `rec_<plantilla>_<vencimiento>` y `updatedAt` = vencimiento (un borrado siempre le gana a una regeneración). Las cuotas se escriben a disco antes que `lastMaterializedAt`: un corte las repite (mismo id), no las pierde (T-366). Una plantilla sin grupo produce `PersonalEntry`; con grupo produce `Expense`.

**Calendario local para lo visible, identidad UTC (T-263):** la `date`/`createdAt` del gasto es el vencimiento en calendario local del aparato (`occurrenceAt`; semanal/quincenal suman días de calendario, no 24 h, así un cambio de horario no corre la cuota). La IDENTIDAD sigue la fórmula UTC original (`occurrenceAtUtc`): el id `rec_<plantilla>_<instante>`, el `updatedAt` derivado, `lastMaterializedAt` y qué `n` están vencidos se miden con ella. Motivo: cada aparato materializa y el merge colapsa por id, así que debe ser idéntico en todo huso y versión (e idéntico a los ids ya emitidos). `dueSlots` devuelve `{n, at, legacy}`. No cambiar `occurrenceAtUtc`.

**Hora de las plantillas nuevas (T-350, `anclaDeRecurrencia`):** se anclan a las 13:00 local del día del gasto, y `lastMaterializedAt` arranca en ese mismo instante. Así el día local y el UTC coinciden (UTC-10 a UTC+13). Las plantillas anteriores conservan su hora.

**Miembros que ya no están (T-262):** `applyDueRecurring` pasa el roster vigente de cada grupo. La plantilla congela `memberIds`, así que al materializar: si todos siguen, igual que siempre; si alguien salió o fue expulsado, se reparte sólo entre los vigentes (en partes iguales si el reparto era % / porciones / a medida, porque dejan de sumar) y se anota `miembros`; si el pagador (o alguno del desglose) ya no está, o no queda nadie, NO se materializa, la plantilla no avanza y se anota `omitido` (visible en el registro de errores). Un grupo ausente del store no se filtra. Al volver el pagador se crean de golpe todas las cuotas atrasadas (catch-up), lo que puede cruzar el tope de 450 gastos; el grupo no se archiva (T-369).

**Administrar (T-312, pantalla «Recurrentes»):**

- **Quién puede.** Pausar y reanudar: sólo quien creó la plantilla (`mismaPersona`, para quien enlazó cuentas). Cancelar: cualquier miembro, también si el creador ya no está. Motivo: `isActive` es del núcleo firmado; el cambio de un no-autor sale con la firma vieja y el mismo `rev`, el desempate canónico elige `true` y la pausa no llega a ningún teléfono. Un campo nuevo sin firma no sirve: los teléfonos 1.0.7/1.0.9 lo ignoran y siguen generando. `isDeleted` está fuera de la firma. A quien no puede pausar se le muestra el estado y «Cancelar», avisando que es para todo el grupo.
- **La app nunca borra sola un gasto.** Cancelar o pausar sólo frena lo que falta crear.
- **Antes de pausar o cancelar** se materializa lo ya vencido (`applyDueRecurring`): sin eso, la cuota que venció con la app abierta se perdía.
- **Cancelar** es lápida (`isDeleted`). **No tiene vuelta:** `fusionarRecurrentes` (sync y enlace de cuentas) hace que la baja gane siempre.
- **Reanudar** pone `lastMaterializedAt` en el momento actual: las cuotas del tiempo pausado no se crean. `lastMaterializedAt` no retrocede al mergear.
- En los dos casos, si la copia a corregir es la más nueva (un teléfono sin enterarse), se sube `updatedAt` y el grupo se republica para que los teléfonos viejos la acepten.
- **Límite aceptado — la cuota de más:** un teléfono que todavía no recibió la pausa o la cancelación puede crear cuotas. Quedan como gastos comunes que cualquiera borra. No se anulan solas: decidirlo automáticamente exigía datos sin firma capaces de borrar historial.
- **Traspaso (T-331).** Sólo actúa el teléfono que traspasa. Primero materializa lo vencido (entra en el saldo trasladado); después, por cada plantilla viva del grupo viejo que tiene, crea en el nuevo una **plantilla nueva** (id `<plantillaVieja>~<azar>`, creada y firmada por él; mismo calendario, reparto, pagador, pausa y `lastMaterializedAt`) y cancela la vieja. La nueva conserva la regla de reparto de la vieja (T-322, que sigue en el prefijo del id). Los demás, 1.0.9 incluida, reciben la baja por el grupo viejo y el alta por el nuevo como cualquier registro; si la baja llega antes, dejan de generar hasta que llega el alta y ahí se ponen al día. Mover la plantilla con el mismo id no servía: los demás descartaban el cambio de grupo. **Con una 1.0.9:** si abre la app después de un vencimiento sin haber sincronizado, su copia queda más nueva que la baja y genera en el grupo viejo una cuota de más por plantilla y por período, hasta que publique algo en ese grupo (si nunca publica, no para). Los teléfonos nuevos no las suman (T-345, abajo en §8); en la 1.0.9 se borran a mano.
  - Si la había creado otro, ahora quien puede pausarla o reanudarla es quien traspasó; cancelarla, cualquiera.
  - Límites: lo cancelado o pausado en el viejo por alguien que no se había enterado no llega al nuevo (se repite ahí); una plantilla que quien traspasó todavía no tenía queda en el viejo, donde se puede cancelar; una cuota que otro genere en el viejo antes de enterarse se cuenta además de la del nuevo (T-345). Los traspasos hechos hasta la 1.0.9 quedan como estaban.
  - **Corte a mitad de guardar (T-352, `completarTraspasoCortado`):** antes de traspasar se anota en el acto qué plantillas había. Al arrancar, si el grupo nuevo llegó a disco se terminan de pasar; si no, vuelven al viejo.
  - **Lo que quien traspasa no leyó (T-396).** Antes de traspasar se lee el grupo hasta el final, con tope de 8 s; sin red se traspasa igual. Lo que llegue después (o se cree luego en el viejo) se ofrece en el detalle del grupo nuevo, sólo en el teléfono que traspasó (lista local `traspasos_propios_v1`: la marca del grupo viaja sin firma), si la creó un miembro del nuevo y es de su moneda. Nada se muda solo. «Pasar a este grupo»: genera en el viejo lo vencido hasta el alta del nuevo (mismo id en todos los teléfonos), crea la heredera desde ahí y cancela la vieja; las cuotas posteriores que alguien haya generado en el viejo dejan de contar (T-345). No llega: traspasos hechos en otro teléfono, antes de esta versión o tras reinstalar; la vieja se cancela desde «Recurrentes».
  - Toda cuota generada de un grupo publica ese grupo, sin timbre (T-396): sin eso, la de un grupo ya traspasado quedaba sólo en el teléfono que la creó.
- **Primer gasto:** la plantilla nueva lleva id `de_<id del gasto o entrada>`, así el cargado a mano también ofrece «Dejar de repetir». Las creadas antes no lo tienen.
- **Grupo borrado** (PLA-8): no materializa ni avanza la plantilla, y no se lista. Si el grupo vuelve a estar vivo (una edición concurrente le gana a la baja), se ponen al día las cuotas pendientes, igual que al desarchivar.

## 10 · Personal y presupuesto — `personalMonth.ts`, `entryOrigin.ts`

Movimientos `expense` / `income` (manuales, editables), `group_replicated` (derivado de un gasto de grupo que pagué yo: **lo que salió de mi bolsillo**, ADR-006 d3) y `carryover` (sobrante o excedido del mes anterior, generado al cruzar de mes). Gastado = `expense + group + carryover negativo`; disponible = `presupuesto + income + carryover positivo (+ lo que me deben si el usuario lo prende, sólo en el mes actual)`. Los derivados no se editan. El gasto de traspaso (§8) no genera movimiento: la plata ya salió cuando se pagaron los gastos originales.

Desde T-229 los movimientos de grupo **no se guardan**: `movimientosDerivados` los calcula de gastos y pagos —lo que puse en cada gasto (`group_replicated`, id `rep_<gasto>`), lo que pagué al saldar (`payment_out`, gastado) y lo que me pagaron (`payment_in`, ingreso), ids `pay_<pago>`— sin mirar el estado del grupo. `useMovimientosPersonales` los une con los guardados (dedupe por id, gana el derivado). Salir de un grupo congela sus derivados en `personalStore` antes de purgar (`purgarGrupoLocalmente`).

**Moneda del presupuesto** (T-313). `PersonalBudget` guarda su moneda: la de pantalla al crearlo o editar el monto. Cambiar la moneda de pantalla no lo reescribe, se convierte para mostrarlo; sin cotización se avisa y no hay «disponible». Los guardados hasta la 1.0.9 decían ARS siempre: `presupuestoConMoneda` los pasa una vez (marca `currencyChosen`) a la moneda de pantalla conservando el número tipeado (en CLP/PYG divide por 100), al hidratar la cuenta y al restaurar un respaldo.

**Arrastre** (`cerrarMeses`). Cierra mes por mes desde el último visto (`lastSeen_v1`, que se guarda desde la primera apertura) hasta el anterior al actual, con un `carryover` por mes: el sobrante de uno entra en el siguiente. Se calcula en la moneda del presupuesto, con la cotización del cierre (excepción a la regla 7) y el presupuesto de hoy. Lo que me deben no entra. Un mes que ya tiene arrastre no se reabre; si falta una cotización se frena en ese mes y se retoma desde ahí; sin presupuesto configurado no se arrastra. No hay tope de meses. El texto «Saldo de …» se traduce al mostrar (`descripcionDeEntrada`).

**Antes de cerrar** (T-387): (1) lo recurrente vencido se genera primero, también al volver a primer plano otro día (`ponerRecurrentesAlDia`, una vez por día); (2) se espera la lectura del buzón de ese momento, al abrir y al volver, termine bien o mal, con un tope de 8 s (`trasLaProximaLectura`). Límite: lo que llega después no entra en el arrastre ya guardado; no se recalcula porque la persona pudo editarlo o borrarlo.

## 11 · Conversión para mostrar — `services/fx.ts`

Cotizaciones de `open.er-api.com` (base USD, 9 monedas, cache con techo de 24 h). `convertMinor` devuelve `null` cuando no puede convertir y la pantalla lo informa (`unconverted`), nunca suma 0. Con una sola moneda en uso no sale a la red.
