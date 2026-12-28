# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

---

## Proyecto: HushSplit (antes SplitP2P) — Clon de Splitwise Serverless

App móvil de división de gastos (Expo / React Native) que funciona **sin backend propio**: toda la lógica corre en el dispositivo y el servidor es un **buzón tonto** que no puede abrir lo que guarda (ADR-003). Dos usuarios se sincronizan a través de ese buzón, con el sobre cifrado de punta a punta. **Ojo con la frase vieja «se sincronizan directamente entre sí»: era falsa** — el WebRTC que la sostenía nunca estuvo enchufado y se sacó en T-083. Ver `docs/ARCHITECTURE.md` para el diseño completo y `docs/FEATURES.md` para el roadmap de features.

### Stack elegido

| Capa | Tecnología |
|---|---|
| Framework | Expo SDK 54 + Expo Router v6 |
| Lenguaje | TypeScript estricto |
| Almacenamiento local | MMKV (rápido, sincrónico) + Zustand. **WatermelonDB se evaluó y se sacó el 2026-09-03** (decisión del PO): estuvo instalado seis semanas sin que nada lo importara. Si vuelve, es por una necesidad medida de queries reactivas, no por el plan viejo |
| OCR | **No existe.** La foto del ticket se guarda local, sin lectura |
| Sincronización | **Relay cifrado (Supabase)** — es el único camino real. **WebRTC se SACÓ el 2026-09-08 (T-083)**: existía en el repo pero no se llegaba a él desde ninguna pantalla, y arrastraba ocho permisos de Android más dos cadenas del `Info.plist`. **BLE está PLANEADO, no implementado.** La pantalla de sync por QR sin internet (T-085, inalcanzable desde ninguna otra) se borró en T-193 — tag `qr-sync-antes-de-T-193` si hiciera falta recuperarla |
| Autenticación | `@react-native-google-signin` (Google) + `expo-apple-authentication` (Apple) + modo invitado; la sesión del buzón es Supabase Auth |
| Estado global | Zustand |
| i18n | `expo-localization` + `i18next` + `react-i18next` |
| Notificaciones | `expo-notifications`: locales post-sync, más push **sin contenido** (Expo Push; FCM en Android, APNs en iOS; Edge Function de Supabase, ADR-018) |
| UI | React Native StyleSheet + skins (`useColors`, `src/skins/`): Aero y Clásico, en claro y oscuro |
| Iconos | Ionicons (`@expo/vector-icons`) |

---

## Comandos

```bash
npx expo start           # Dev server (elige plataforma desde el menú)
npx expo start --ios
npx expo start --android
npx expo start --web
npm run lint             # ESLint vía expo lint
npm test                 # Jest
npm run test:watch       # Jest en modo watch
npm run test:coverage    # Jest con reporte de cobertura
npm test -- --testPathPattern=NombreDelTest   # un test específico
```

> Ejecutar `npx expo run:ios` o `npx expo run:android` para levantar con dev client.

---

## Internacionalización (i18n)

- Idioma por defecto: **español**.
- Idiomas soportados: español (`es`), inglés (`en`), portugués (`pt`).
- La preferencia del usuario se guarda en MMKV y se aplica al iniciar la app. Si no hay preferencia, se usa el idioma del dispositivo (`expo-localization`). Si el dispositivo no está en ninguno de los tres, se cae a español.
- **Ningún string visible al usuario va hardcodeado en JSX.** Todo pasa por `t('clave')` de i18next.
- Estructura de archivos:
  ```
  src/i18n/
    index.ts          ← configuración de i18next
    locales/
      es.json         ← español (fuente de verdad — crear primero)
      en.json
      pt.json
  ```
- Las claves se organizan por dominio: `expense.create`, `group.invite`, `balance.owes`, etc.
- En tests: mockear i18next para que devuelva la clave como string (`t('x') → 'x'`). Los tests nunca dependen de strings traducidos.

## Monedas soportadas

```typescript
// src/constants/currencies.ts
export const SUPPORTED_CURRENCIES = [
  { code: 'USD', symbol: '$',   name: 'Dólar estadounidense', decimals: 2 },
  { code: 'EUR', symbol: '€',   name: 'Euro',                 decimals: 2 },
  { code: 'ARS', symbol: '$',   name: 'Peso argentino',       decimals: 2 },
  { code: 'BRL', symbol: 'R$',  name: 'Real brasilero',       decimals: 2 },
  { code: 'CLP', symbol: '$',   name: 'Peso chileno',         decimals: 0 },
  { code: 'BOB', symbol: 'Bs.', name: 'Boliviano',            decimals: 2 },
  { code: 'PYG', symbol: '₲',   name: 'Guaraní paraguayo',    decimals: 0 },
  { code: 'UYU', symbol: '$U',  name: 'Peso uruguayo',        decimals: 2 },
  { code: 'PEN', symbol: 'S/',  name: 'Sol peruano',          decimals: 2 },
] as const;

export type CurrencyCode = typeof SUPPORTED_CURRENCIES[number]['code'];
```

- El formateo de montos **siempre** usa `Intl.NumberFormat` con el `code` ISO y los `decimals` correspondientes. Nunca formatear a mano.
- CLP y PYG no usan decimales — el input numérico debe bloquearlo cuando se seleccionan.
- Los balances multi-moneda se muestran agrupados por código (nunca convertidos implícitamente).

---

## Reglas de código obligatorias

### Componentes reutilizables
Toda pieza de UI que se use más de una vez — o que represente una unidad de UI con lógica propia — **debe ser un componente separado** en `src/components/` o `components/`. Nunca duplicar JSX entre pantallas. Si algo se repite dos veces, se extrae.

### Testing con Jest — reglas estrictas
**Todo módulo de lógica y todo componente con comportamiento propio debe tener un test.**

Qué se testea:
- Lógica de negocio: `deudasDelGrupo`, `calculateBalances`, `mergeByIdLevels`, `pagosQueCuentan`, `buildSplits`, `requiresRewardedAd`, etc.
- Comportamiento de componentes: qué se renderiza según props, qué pasa al tocar un botón, qué muestra en estado vacío/error/loading.
- Hooks con lógica: retorno correcto según estado, side effects.

Qué **no** se testea:
- Tamaños (`width`, `height`, `fontSize`)
- Colores (`backgroundColor`, `color`)
- Márgenes y paddings
- Estilos visuales en general

Estructura de tests:
```
src/algorithms/__tests__/calculateBalances.test.ts
src/algorithms/__tests__/deudasDelGrupo.test.ts
src/sync/nucleo/__tests__/manifest.test.ts
src/components/__tests__/PayerSplitter.test.tsx
```

Cada test debe cubrir:
1. El caso feliz (happy path)
2. Edge cases relevantes (lista vacía, valores 0, un solo miembro, etc.)
3. Comportamiento ante inputs inválidos cuando corresponda

---

## Arquitectura de código

### Routing (`app/`)

- `_layout.tsx` — Stack raíz, envuelve en `ThemeProvider`. Requiere auth antes de mostrar tabs.
- `(tabs)/_layout.tsx` — Navegador de tabs inferior.

**Pantallas reales** (la lógica de cada una vive en `src/screens/<pantalla>/`, tope 400 líneas por archivo):
```
app/
  auth/index.tsx, verify.tsx     ← Google / Apple / invitado
  (tabs)/index.tsx               ← Personal (presupuesto, Te deben / Debés)
  (tabs)/groups.tsx, friends.tsx, activity.tsx, user.tsx
  groups/[id].tsx, new.tsx, join.tsx
  expense/new.tsx, [id].tsx
  settle/new.tsx                 ← Saldar (en grupo o con un amigo)
  contact/add.tsx, claim.tsx     ← Contactos por QR
  personal/movimientos.tsx, recurrentes.tsx
  settings/borrar-cuenta.tsx
  debug/identity.tsx, relay.tsx
```

### Estructura de módulos

```
src/
  sync/             ← Sync cifrado por buzón tonto — ver src/sync/README.md
    nucleo/         ← Protocolo puro (sobre, cubos, manifiesto)
    puertos/        ← Tipos: lo que el núcleo/motor pide, la app provee
    motor/          ← Cuándo y en qué orden se sincroniza un grupo
    adaptadores/    ← supabase/ (transporte) y hushsplit/ (documento)
    sesion/, confianza/, contactos/, invitaciones/, avisos/  ← capa de producto
  store/            ← Stores de Zustand (groups, expenses, payments, personal…)
  algorithms/       ← deudasDelGrupo(), calculateBalances(), buildSplits()
  skins/            ← Aero y Clásico: colores y medidas
  services/         ← fx (cotizaciones para mostrar), backup, csvExport, deleteAccount, salirDelGrupo, expulsarDelGrupo, materializeRecurring, syncNotices…
  screens/          ← lógica y componentes de cada pantalla de app/ (tope 400 líneas por archivo)
  components/       ← Componentes reutilizables de UI
```

### Path alias

`@/` mapea a la raíz del repo. Nunca usar rutas relativas con `../`.

### Theming

- Los colores y medidas salen del skin activo (`src/skins/`, `useColors()` de `@/src/skins/useSkin`). Nada de colores sueltos en pantallas.
- Todo cambio visual se revisa en los dos skins (Aero y Clásico), en claro y en oscuro.
- Texto y contenedores: `Text`/`View` de React Native y los componentes de `src/components/`.

### Iconos

Ionicons de `@expo/vector-icons`, en todas las plataformas.

### Archivos platform-specific

Expo resuelve `.ios.tsx` / `.web.ts` automáticamente. Seguir ese patrón para comportamiento específico por plataforma.

---

## Reglas de negocio críticas

1. **Tombstones obligatorios**: Nunca hacer DELETE físico. Siempre `isDeleted: true` + `updatedAt` actualizado.
2. **Borrado libre, con tombstone y restauración**: cualquier miembro del grupo edita, borra y restaura cualquier gasto al instante (tombstone `isDeleted` + `deletedById`/`restoredById`, campos del "resto" sin firma). No hay ronda de 72hs, ni votos, ni override de creador: el modo «con acuerdo» se sacó de cuajo en **T-186**. Ver `docs/CONSENSO-PENDIENTE.md` (mapa de lo que se sacó y cómo volver a traerlo si hiciera falta).
3. **Borrar ≠ liquidar, pero las dos son libres**: son dos acciones con lógica distinta, y desde T-186 ninguna de las dos pide acuerdo de nadie. Un saldado que declara quien paga cuenta al instante — no hay acuse de quien cobra (T-064, revertido) ni rechazo que lo devuelva a la deuda. Ver `docs/CONSENSO-PENDIENTE.md`.
4. **Last-Write-Wins por `updatedAt`**: En conflictos de merge, gana el registro con mayor timestamp.
5. **IDs generados en cliente**: Todos los `id` son UUIDs generados en el dispositivo, nunca en servidor.
6. **Sin monetización**: lanzamiento gratis, sin anuncios ni Pro (PO 2026-09-03). `tierStore.ts` conserva el contador de 4 gastos de grupo por día con `ADS_DISPONIBLES = false` y `PRO_DISPONIBLE = false`; no bloquea nada y la UI no ofrece Pro.
7. **Multi-moneda**: cada grupo tiene UNA moneda (elegida al crearlo) y todos sus gastos y pagos van en ella. Los balances se muestran por currency code y nunca se mezclan; los totales convertidos de Personal/Grupos/Amigos son de pantalla (`src/services/fx.ts`) y nunca entran a un registro. No hay conversión al liquidar (`Payment.targetCurrency` existe en el modelo sin UI). **Excepción (PO 2026-11-04): el arrastre mensual personal convierte a la moneda del presupuesto con la cotización disponible al cierre** (`calcularArrastre`; sin cotización se pospone).
8. **Sync por grupo, con ESTADO — no con delta por fecha**: al sincronizar se publica el estado **completo** del grupo, filtrado por `groupId` (`buildGroupPayload`). **NO hay filtro por `updatedAt > lastSyncTimestamp`, y no debe haberlo.** Esta regla decía lo contrario hasta el 2026-08-31 y era falsa desde hacía tiempo: mandó a dos tickets por el camino equivocado antes de que alguien fuera a verificarla. El sobre lleva estado a propósito, y **tres** mecanismos dependen de eso — la compactación del buzón (`supabase/004_compaction.sql:10-14` advierte textual que volverla incremental la convierte en «pérdida de datos silenciosa»), el TTL de 30 días, y el descarte barato de sobres. Es además lo que satisface la promesa de que quien entra tarde a un grupo ve **todo** el historial, sin tener que entregarle claves viejas (`engram/02_architecture.md:659`). El costo de esto es real y está abierto en **T-058**: el sobre crece O(gastos) y ya se pasa del tope en un grupo ordinario. Cada publicación aporta sólo las rebanadas que cambiaron; el buzón sigue conteniendo el estado completo (T-191).
9. **Invitación en 2 formas**: contacto por QR presencial (y la clave del grupo viaja por el canal de contacto, ADR-013) y deep link al grupo que expira a las 48 h. No hay username ni directorio.
10. **Sync automática**: Al abrir la app, al recuperar internet, poll de respaldo cada 90s con Realtime conectado (20s si algún canal se cayó, DEC-04), **siempre por el relay**. (Los STUN/TURN de Google y Open Relay eran de WebRTC y se fueron con T-083.)

---

## Documentación de referencia

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Motor de sync, protocolo, modelo de datos TypeScript
- [docs/FEATURES.md](docs/FEATURES.md) — Lo que existe hoy y lo que no (sin ads, sin Pro, sin OCR)
- [docs/ALGORITHMS.md](docs/ALGORITHMS.md) — Reparto, deuda por par sin compensar, saldar, salir, traspaso, recurrentes
