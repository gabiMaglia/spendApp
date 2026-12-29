# Arquitectura: local-first con buzón cifrado

## Principio general

Toda la información vive en el dispositivo. La app funciona al 100 % sin internet. Los miembros de un grupo se sincronizan **sólo por internet, a través de un buzón cifrado en Supabase** que guarda sobres que no puede abrir (ADR-003). Cada publicación lleva las rebanadas del estado del grupo que cambiaron y el buzón conserva el estado completo (ADR-007, T-191); no hay delta por fecha ni conexión directa entre teléfonos (ver «Transporte»).

No hay servidor con lógica de negocio ni base de datos compartida en claro.

---

## Modelo de datos TypeScript

**La fuente de verdad es `src/types/models.ts`**; acá va el mapa, no el detalle. Toda entidad que viaja por el sobre lleva `SyncMeta` (`id` UUID de cliente, `updatedAt`, `isDeleted` tombstone) y, si tiene núcleo firmado, `CoreSigned` (`rev`, `k`, `s`).

| Entidad | Campos que deciden negocio | Notas |
|---|---|---|
| `User` | `name`, `email`, `avatar` (data URI; `null` = tombstone), `authProvider` google/apple/guest, `deletedAt` | `deletedAt` hace que cada peer muestre «Cuenta borrada» en su idioma |
| `Group` | `name`, `currency` (una por grupo), `createdById`, `miembros: {userId: {estado: in/out, at}}`, `memberIds` **derivado**, `defaultSplitMode`, `supersededByGroupId` (traspaso) | sin `leaveRequest`: la absorción se eliminó en T-228 |
| `Expense` | `groupId`, `amount` entero, `currency`, `paidById` + `payers?`, `splits[{userId, amount, isPaid}]`, `splitMode`, `category`, `date`, `createdById`, `editedById`, `deletedById`/`restoredById` (LWW, sin firma), `autoriaDisputada` | id `rec_<plantilla>_<vencimiento>` si lo materializó una recurrente |
| `Payment` | `groupId`, `fromUserId`, `toUserId`, `amount`, `currency`, `date`, `createdById` | `targetCurrency`/`exchangeRate` sin UI |
| `ExpenseComment` | `expenseId`, `authorId`, `text` | entidad propia para que dos comentarios simultáneos sobrevivan al LWW |
| `RecurringExpense` | igual que un gasto + `rule {frequency, startDate, endDate?}`, `memberIds`, `splitValues`, `lastMaterializedAt`, `isActive` | `groupId: ''` = personal |

Locales por cuenta (no viajan; el backup los cubre): `PersonalEntry` (`kind` expense/income/carryover guardados; group_replicated/payment_out/payment_in se derivan de gastos y pagos y sólo se guardan congelados al salir de un grupo, T-229), `PersonalBudget`, archivados, ajustes, contactos, alias.

Derivados en runtime, nunca persistidos: `DeudaPar`, `Balance`/`BalanceByCurrency`, `Notice`. El DER completo está en `engram/qa/auditoria-negocio-2026-09-29.md` §6.

---

## Motor de sincronización

El código está repartido en `src/sync/motor/` (cuándo sincronizar), `src/sync/nucleo/` (el protocolo) y `src/sync/adaptadores/hushsplit/applyDelta.ts` (lo que llega entra a los stores). Ver `src/sync/README.md`.

### Merge por niveles

No es un Last-Write-Wins del registro entero. `src/store/mergeLevels.ts` resuelve cada registro firmado por partes:

1. **Núcleo** (lo que decide plata y autoría): entre uno firmado y uno sin firma gana el firmado; si no, el de `rev` mayor, que sólo sube el autor y va dentro de la firma.
2. **Colaborativo** (`miembros`, `autoriaDisputada`): no se elige, se une.
3. **El resto** (`updatedAt`, `isDeleted`, nombre del grupo, URI del recibo): LWW por `updatedAt`, con tope de reloj (un valor demasiado adelantado no gana).

El merge no verifica firmas: verificar sólo sirve para marcar y medir. Los movimientos personales usan su propia regla (`mergePersonalPure.ts`) y en las recurrentes la baja gana siempre (`fusionarRecurrentes.ts`).

No hay delta por fecha: se publica el ESTADO del grupo por rebanadas (ADR-007, T-191).

### Por qué los tombstones evitan la resurrección de datos

Escenario sin tombstones:
1. Usuario A borra un gasto (offline) → lo elimina de su DB.
2. Usuario B tiene el gasto → al sincronizar, B "enseña" el gasto a A.
3. El merge lo ve como nuevo en A y lo recrea. El gasto resucita.

Con tombstones (`isDeleted: true`, `updatedAt` actualizado):
1. Usuario A marca el gasto con `isDeleted: true, updatedAt: Date.now()`.
2. Al sincronizar con B, el merge compara `updatedAt` (nivel «resto»).
3. Si `updatedAt` de A > `updatedAt` de B, el estado `isDeleted=true` gana.
4. El gasto queda marcado como borrado en ambos dispositivos. Nunca resucita.

> **Nota T-146:** El drenaje pagina (`DRAIN_FETCH_LIMIT` × `DRAIN_MAX_PAGES`), no
> avanza el cursor sobre una rebanada que falló (3 intentos, `drainFailures.ts`).
> La `ckey` de una rebanada sale del campo y del prefijo de id de su cubo (T-191).

---

## Borrado y liquidación: libres, sin acuerdo (T-186)

**DECISIÓN (2026-09-27):** hasta T-186 existía un modo «con acuerdo» — ronda de 72hs para objetar un borrado, override firmado del creador, y acuse de recibo para liquidar. Se sacó de cuajo. Ahora hay un solo comportamiento, para las dos acciones:

- **Borrar un gasto**: cualquier miembro del grupo lo borra al instante (`isDeleted: true` + `deletedById`, tombstone de siempre). Cualquier miembro lo restaura desde Actividad (`isDeleted: false` + `restoredById`). `deletedById`/`restoredById` son campos del nivel "resto" — LWW, sin firma, no una prueba — sólo para que Actividad muestre quién hizo qué.
- **Liquidar una deuda**: cualquier miembro **declara** un `Payment` y cuenta para el balance al instante. No hay acuse de quien cobra ni estado `pendiente`/`rechazado` — `src/algorithms/settlementStatus.ts` se reduce a `pagosQueCuentan(payments, group)`, que sólo filtra por grupo y por tombstone.

Lo que **no** cambió: la firma del núcleo (`recordCore`/`recordSign`), la disputa de autoría (`autoriaTrust`), y el merge por niveles. (`leaveRequest` con sus aprobaciones firmadas también se quedó en T-186, y se eliminó después en T-228.)

El mapa completo de lo que se sacó, dónde vivía cada pieza y cómo volver a traer el modo «con acuerdo» si hiciera falta está en **`docs/CONSENSO-PENDIENTE.md`** — no se repite acá para no tener dos fuentes de verdad.

---

## Invitación a grupos {#group-invitation}

Dos mecanismos:

| Método | Flujo | Archivo |
|---|---|---|
| **Contacto por QR presencial** | Cada uno escanea el QR del otro; queda un canal de contacto cifrado. Crear un grupo con un contacto le entrega la clave por ese canal (sección siguiente). | `app/contact/add.tsx`, `src/sync/contactos/` |
| **Link al grupo** | Un miembro comparte un link con el `groupId` y un token; expira a las 48 h. La clave no viaja en el link: quien lo abre manda su pública por el buzón y recibe la clave envuelta para él. | `src/sync/invitaciones/groupInvite.ts`, `app/groups/join.tsx` |

No hay invitación por username: sin directorio no hay a quién buscar.

### Clave de grupo entregada por contacto (T-136 · ADR-013)

Crear un grupo con un contacto le entrega la clave por el buzón de contacto (`sendGroupKey`), firmada y envuelta para su X25519. La firma prueba **quién** manda, no que sea miembro: «contacto» es cualquiera que haya escaneado mi QR. Por eso una clave entregada no se adopta a ciegas:

- Cada entrega válida es una **oferta** por (grupo, remitente) en `src/sync/invitaciones/groupKeyOffers.ts` (bucket cifrado `groupkeys`, scopeado por cuenta, tope de 5 remitentes por grupo, dedupe del reenvío de cada arranque).
- Al final de cada drenaje (`drainContacts`), un grupo sin clave local cuyas ofertas coinciden se **adopta solo**: es el camino normal.
- Si las ofertas difieren —entre sí, o contra una clave local que vino de contacto— **no se adopta ni se sustituye nada**. Se avisa `group_key_conflict` (un solo aviso sin leer por grupo) y el usuario elige un remitente en `GroupKeyConflictCard`. Lo mismo si un grant de invitación choca con una clave de contacto (`inviteEngine.redeem`).
- Elegir (`services/elegirClaveDeGrupo.ts`) sólo es posible si la clave local, de existir, vino de una oferta adoptada. Purga la copia local del grupo (`purgarGrupoLocalmente`), adopta la elegida, marca el grupo pendiente de drenaje y drena el topic real. No publica nada.
- Las claves de `ensureKey`, del QR y de la invitación **nunca** son sustituibles por este camino: S3-A1 sigue cerrado.

Residual (ADR-013): atar el `groupId` a su creador con firma daría un árbitro criptográfico y haría innecesaria la elección manual; un usuario engañado puede elegir mal, y el aviso aclara que el nombre del contacto no está verificado.

---

## Transporte: sólo el relay {#transporte}

**No hay capa P2P.** WebRTC se sacó en T-083, BLE y Wi-Fi local nunca se implementaron, y la pantalla de sync por QR sin internet se borró en T-193 (tag `qr-sync-antes-de-T-193`). El único camino es el buzón cifrado de Supabase: cada grupo tiene un topic derivado de su clave, cada publicación va cifrada con XChaCha20-Poly1305 (`src/sync/nucleo/envelopeCrypto.ts`) y firmada (`envelopeSign.ts`); el servidor guarda bytes que no puede abrir. No hay handshake ni `lastSyncTimestamp` por peer: hay un cursor por topic (`src/sync/motor/`).

La sync corre sola: al abrir la app, al recuperar red, por Realtime y con un poll de respaldo cada 90 s (20 s si un canal se cayó, DEC-04). Ver `src/sync/README.md` para el mapa de carpetas y `docs/ADR-007-el-estado-vive-en-el-buzon.md` para por qué el buzón conserva el estado completo.

## Avisos push

Con la app cerrada llega un push **sin contenido** («hay novedades en uno de tus grupos»): el servidor no puede saber qué cambió. El teléfono registra su token para los topics de sus grupos (`src/services/push/`), la base dispara la Edge Function `supabase/functions/push` al entrar un sobre (`supabase/013a`, `013b`), y el envío es por Expo Push (FCM en Android, APNs en iOS). El detalle de cada aviso lo arma la app, en local, después de sincronizar.

## Almacenamiento local

| Qué guarda | Dónde |
|---|---|
| Entidades (Group, Expense, Payment, User, comentarios, recurrentes) | MMKV, un bucket por store, cifrado con clave por dispositivo y scopeado por cuenta (`src/utils/secureStorage.ts`, `src/store/userScope.ts`), en memoria con Zustand |
| Personal, presupuesto, ajustes, archivados, contactos, alias | MMKV, mismos buckets scopeados |
| Claves de grupo, identidad del aparato, prenda del buzón | MMKV cifrado (`groupKeyStore`, `identityStore`) |
| Cursores de sync, diario de borrado, migraciones | MMKV |
| Foto de ticket y avatar | data URI / URI local (`expo-file-system`) |
| Cotizaciones | MMKV sin scope (son públicas) |

WatermelonDB se evaluó y se sacó el 2026-09-03: seis semanas instalado sin que nada lo importara.

## Backup y recuperación {#backup}

Archivo `.hushsplit` **v3** (`src/services/backup.ts`, T-213): JSON **en claro** con todo lo que la app persiste por cuenta, incluidas las claves de grupo, exportable e importable desde Cuenta → Respaldo mediante la hoja de compartir del sistema. Importar es **RESTORE**: lo personal, las preferencias y los grupos que están en el archivo quedan como en él; los grupos que no figuran (creados, o a los que se entró, después de exportar) se conservan enteros, junto con toda su cadena de grupos anteriores de un traspaso. Se va, como antes, el que no figura y no tiene clave en el teléfono (lo sumó otro archivo) o cuelga por su marca de traspaso de uno que sí está (un anterior existe antes que su sucesor). Un respaldo ajeno (`ownerId` de otra cuenta, o sin `ownerId`) sólo agrega grupos: no cambia lo personal ni el presupuesto (T-427), ni grupos ni perfiles del teléfono ni trae el sucesor de un grupo propio; reimportar una versión más nueva no actualiza lo que sumó la primera. El respaldo no va firmado: una marca de traspaso del archivo nunca vale si apunta a un grupo conservado (T-346, `backupConservados.ts`). Las identidades que nombra uno propio se le muestran a la persona antes de importar, y el próximo respaldo propio las reemplaza; sólo se conservan las enlazadas en ese teléfono (`alias_enlazados_v1`, T-415). Un enlace hecho antes de la 1.0.11 que no dejó prueba (un invitado sumado hace más de 30 días, o el primero de una cadena) no se distingue de uno falso: lo saca un respaldo propio anterior al enlace, y uno posterior lo devuelve. Límite conocido (T-428): como no va firmado, un archivo falso que se haga pasar por propio puede sumar grupos inventados con clave, ponerle a un grupo mío un sucesor inventado o cambiarle la clave, y restaurar el respaldo real no deshace esas dos. No hay integración con iCloud ni Google Drive. Desde el mismo lugar se exportan CSV de gastos y de movimientos personales (`csvExport.ts`).

---

## Autenticación

Google (`@react-native-google-signin/google-signin`), Apple (`expo-apple-authentication`) o **invitado** sin proveedor (`authProvider: 'guest'`). El `sub` del proveedor (o un id local para invitado) es el id de la cuenta. Para hablar con el buzón hay una sesión de Supabase Auth: de cuenta con Google o Apple, anónima (con CAPTCHA) para el invitado. La identidad criptográfica es del aparato (Ed25519/X25519, ADR-004) y se ata a la cuenta por el directorio de claves de Supabase, salvo para invitados, que quedan fuera del directorio pero sincronizan igual. Varias cuentas en el mismo teléfono se enlazan por alias (ADR-008). El detalle vive en `src/sync/sesion/` y `src/sync/confianza/`.
