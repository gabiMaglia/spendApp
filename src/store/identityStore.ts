import * as Crypto from 'expo-crypto';
import { syncedNow } from '@/src/utils/syncedClock';
import { sha256 } from '@noble/hashes/sha2.js';
import { createSecureStorage } from '@/src/utils/secureStorage';
import { readScoped, writeScoped } from '@/src/store/userScope';
import { toHex, utf8Bytes } from '@/src/sync/nucleo/hexBytes';
import { BUZON_TTL_MS, generateIdentity, generateWrapKeypair, type GroupInvite } from '@/src/sync/invitaciones/groupInvite';
import type { ContactInvite } from '@/src/sync/contactos/contactInvite';

/**
 * Identidad criptográfica de ESTE dispositivo y las invitaciones que emitió.
 *
 * Las privadas viven en el storage cifrado y **no se scopean por cuenta**: son
 * del aparato, no de la persona. Si se scopearan, cambiar de cuenta generaría
 * una identidad nueva y los sobres dirigidos a la anterior quedarían sin poder
 * abrirse.
 *
 * Las invitaciones emitidas se guardan porque **el token es lo único que permite
 * abrir el reclamo del invitado**. Si se pierde, la invitación queda muerta:
 * llega un sobre que nadie puede leer.
 */

const storage = createSecureStorage('groupkeys');
const K_IDENTITY = 'identity_v1';
const K_OWNER    = 'owner_secret_v1';
const K_WRAP     = 'wrapkeys_v1';
// Exportadas para que `accountLink.ts` registre la MISMA base con `ranura()`
// (T-098 · SEC L-4): es la única forma permitida de armar una clave scopeada
// ahí, y tiene que ser la base real o la fusión y la purga leerían otra cosa.
export const K_INVITES = 'invites_v1';
export const K_PENDING = 'pending_joins_v1';
export const K_USED_JOINS = 'used_joins_v1';
export const K_CONTACT_INVITES = 'contact_invites_v1';
export const K_CONTACT_PENDING = 'contact_pending_claims_v1';

type Keypair = { privateKey: string; publicKey: string };

function readJson<T>(key: string, fallback: T): T {
  const raw = storage.getString(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/**
 * Invitaciones y joins pendientes SÍ son de la cuenta (T-098 · SEC L-4): con otra cuenta
 * activa se leían los buzones de invitación de la anterior. Las privadas de arriba
 * siguen siendo del aparato, a propósito.
 */
function readScopedJson<T>(key: string, fallback: T): T {
  const raw = readScoped(storage, key);
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/** Par Ed25519 para firmar. Se crea una vez y se reusa siempre. */
export function ensureIdentity(): Keypair {
  const existing = readJson<Keypair | null>(K_IDENTITY, null);
  if (existing?.privateKey) return existing;

  const fresh = generateIdentity();
  storage.set(K_IDENTITY, JSON.stringify(fresh));
  return fresh;
}

/** Par X25519 para recibir claves envueltas. Separado del de firma. */
export function ensureWrapKeypair(): Keypair {
  const existing = readJson<Keypair | null>(K_WRAP, null);
  if (existing?.privateKey) return existing;

  const fresh = generateWrapKeypair();
  storage.set(K_WRAP, JSON.stringify(fresh));
  return fresh;
}

export type Prenda = { secret: string; proof: string };

/**
 * Prenda de escritura del buzón (ADR-009 D-1, T-088).
 *
 * `secret`: 32 bytes aleatorios en hex. **Nunca sale del aparato** salvo en la
 * llamada de borrado, que es rara y explícita.
 * `proof`: `sha256(secret)` — es lo único que viaja, en cada publicación.
 *
 * El servidor guarda `sha256(proof)`. Así ni quien lee la tabla ni quien viera
 * el cuerpo de un INSERT obtiene con qué borrar: para eso hace falta el
 * preimagen, que no viaja nunca.
 *
 * El `proof` se calcula UNA vez y se persiste: el camino de publicación tiene
 * debounce de 1,5 s y poll de 20 s, y no se le agrega un hash por sobre.
 *
 * Vive acá y no scopeado por cuenta por la misma razón que las privadas: es del
 * aparato. Al destruir la identidad (T-074) se borra **después** de purgar el
 * buzón, nunca antes: sin el secreto los sobres quedan sólo a merced del TTL.
 */
export function ensureOwnerPledge(): Prenda {
  const existing = readJson<Prenda | null>(K_OWNER, null);
  if (existing?.secret && existing.proof) return existing;

  const secret = toHex(Crypto.getRandomBytes(32));
  const fresh: Prenda = { secret, proof: toHex(sha256(utf8Bytes(secret))) };
  storage.set(K_OWNER, JSON.stringify(fresh));
  return fresh;
}

/**
 * Destruye la identidad de ESTE aparato: firma, envoltura, prenda del buzón e
 * invitaciones (T-074 fase 4).
 *
 * ⚠️ **Sólo se llama cuando la cuenta borrada era la última Y el buzón ya se
 * purgó.** Con otra cuenta enlazada viva, borrar esto la dejaría sin poder
 * firmar y —peor— sin poder purgar SUS propios sobres nunca más: la prenda no
 * se puede regenerar (ADR-009 §4·A). Con purga pendiente, es lo único que puede
 * terminarla.
 *
 * No borra `device_id`: es el filtro de relectura del relay, no dato de nadie,
 * y regenerarlo sólo haría que la app se reprocese sus propios sobres una vez.
 */
export function destruirIdentidadDelAparato(): void {
  for (const k of [K_IDENTITY, K_OWNER, K_WRAP]) {
    storage.delete(k);
  }
  // Invitaciones y joins pendientes son de la CUENTA (T-098 · SEC L-4): no hay un
  // "delete" scopeado en `userScope`, así que se vacían en el scope activo.
  for (const k of [K_INVITES, K_PENDING, K_USED_JOINS, K_CONTACT_INVITES, K_CONTACT_PENDING]) {
    writeScoped(storage, k, '[]');
  }
}

/**
 * T-250: descarta firma, envoltura y prenda del buzón de un aparato que resultó
 * ser un clon/restauración. A diferencia de `destruirIdentidadDelAparato` no
 * toca invitaciones ni purga nada: el aparato original sigue vivo con las suyas
 * y estas se regeneran solas (`ensure*`) en el próximo uso.
 */
export function olvidarIdentidadDelAparato(): void {
  for (const k of [K_IDENTITY, K_OWNER, K_WRAP]) storage.delete(k);
}

export function saveInvite(invite: GroupInvite): void {
  const all = readScopedJson<GroupInvite[]>(K_INVITES, []);
  // Se purgan las vencidas al guardar: sin esto la lista crece para siempre.
  const vivas = all.filter(i => i.expiresAt > syncedNow() && i.token !== invite.token);
  writeScoped(storage, K_INVITES, JSON.stringify([...vivas, invite]));
}

export function listInvites(): GroupInvite[] {
  return readScopedJson<GroupInvite[]>(K_INVITES, []).filter(i => i.expiresAt > syncedNow());
}

/** T-314: una invitación vence antes que sus sobres, que viven 30 días en el buzón. */
function tokensConSobreVivo(keys: string[]): string[] {
  const limite = Date.now() - BUZON_TTL_MS;
  return keys.flatMap(k => readScopedJson<{ token: string; expiresAt: number }[]>(k, [])
    .filter(i => i.expiresAt > limite).map(i => i.token));
}

export function tokensDeInvitacionGuardados(): string[] {
  return tokensConSobreVivo([K_INVITES, K_PENDING]);
}

/** Recupera el token de una invitación emitida, para abrir el reclamo. */
export function findInviteToken(groupId: string, token: string): GroupInvite | undefined {
  return listInvites().find(i => i.groupId === groupId && i.token === token);
}

/**
 * Marca quién canjeó una invitación (T-096): un solo uso, un solo destinatario.
 *
 * `wrapPublicKey` (T-151 · SEC-06) ata el canje a la wrap del primer
 * reclamante: es lo que permite distinguir «el mismo reclamante reintentando
 * porque la entrega anterior no salió» de «otro reclamando como él».
 */
export function markInviteClaimed(
  groupId: string,
  token: string,
  userId: string,
  wrapPublicKey?: string,
): void {
  const invite = findInviteToken(groupId, token);
  if (!invite) return;
  saveInvite({ ...invite, claimedBy: userId, claimedWrapKey: wrapPublicKey });
}

/**
 * Invitaciones que ACEPTAMOS y todavía no se completaron.
 *
 * Se persisten porque la entrega de la clave depende de que el que invitó abra
 * la app, y eso puede pasar horas después. Sin esto, cerrar la app antes de que
 * conteste dejaría el ingreso a medias para siempre, sin nada que lo reintente.
 */
export function savePendingJoin(invite: GroupInvite): void {
  // `firstAttemptAt` se preserva de una entrada previa con el MISMO token
  // (T-172, ítem 2 — ronda 2/5): un reclamo repetido (reintento manual, o el
  // mismo link tocado dos veces) no puede correr el ancla de tiempo hacia
  // adelante, o el aviso de demora nunca dispararía mientras el invitado siga
  // insistiendo.
  guardarPendiente<GroupInvite>(K_PENDING, invite, previa => ({ firstAttemptAt: previa?.firstAttemptAt ?? Date.now() }));
}

type Pendiente = { token: string; expiresAt: number; claimUnsent?: boolean; claimSentBy?: string };

function escribirPendientes(key: string, all: Pendiente[]): void {
  writeScoped(storage, key, JSON.stringify(all));
}

/**
 * T-356: un pedido que salió puede recibir la clave después de vencido el link.
 * Se lo sigue esperando mientras el buzón conserva sobres (30 días).
 */
function esperaClave(i: Pendiente): boolean {
  return Boolean(i.claimSentBy) && i.expiresAt > syncedNow() - BUZON_TTL_MS;
}

/**
 * T-316: se guarda justo antes de mandar, así que queda «sin enviar» salvo que
 * ya haya salido alguna vez (incluye las de versiones anteriores, sin marca, en
 * cuanto se reintentan). Las vencidas sin enviar se conservan hasta que se
 * avise (`sacarVencidosSinEnviar`).
 */
function guardarPendiente<T extends Pendiente>(key: string, invite: T, extra?: (previa?: T) => Partial<T>): void {
  const all = readScopedJson<T[]>(key, []);
  const previa = all.find(i => i.token === invite.token);
  const vivas = all.filter(i => (i.expiresAt > syncedNow() || i.claimUnsent || esperaClave(i)) && i.token !== invite.token);
  const marca = { claimUnsent: !previa?.claimSentBy, claimSentBy: previa?.claimSentBy };
  escribirPendientes(key, [...vivas, { ...invite, ...marca, ...extra?.(previa) }]);
}

function marcarEnviado(key: string, token: string, userId: string): void {
  escribirPendientes(key, readScopedJson<Pendiente[]>(key, []).map(i =>
    i.token === token ? { ...i, claimUnsent: false, claimSentBy: userId } : i));
}

function sacarVencidosSinEnviar<T extends Pendiente>(key: string): T[] {
  const all = readScopedJson<T[]>(key, []);
  const vencidas = all.filter(i => i.claimUnsent && i.expiresAt <= syncedNow());
  if (vencidas.length > 0) escribirPendientes(key, all.filter(i => !vencidas.includes(i)));
  return vencidas;
}

export const marcarJoinEnviado = (token: string, userId: string) => marcarEnviado(K_PENDING, token, userId);
export const marcarContactoEnviado = (token: string, userId: string) => marcarEnviado(K_CONTACT_PENDING, token, userId);
export const sacarJoinsVencidosSinEnviar = () => sacarVencidosSinEnviar<GroupInvite>(K_PENDING);
export const sacarContactosVencidosSinEnviar = () => sacarVencidosSinEnviar<ContactInvite>(K_CONTACT_PENDING);

export function listPendingJoins(): GroupInvite[] {
  return readScopedJson<(GroupInvite & Pendiente)[]>(K_PENDING, [])
    .filter(i => i.expiresAt > syncedNow() || esperaClave(i));
}

/** Se llama al adoptar la clave: el ingreso ya no está pendiente. */
export function removePendingJoin(token: string): void {
  const all = readScopedJson<GroupInvite[]>(K_PENDING, []);
  writeScoped(storage, K_PENDING, JSON.stringify(all.filter(i => i.token !== token)));
}

/** T-356: los pedidos viejos de un grupo traerían de vuelta a quien salió. */
export function removePendingJoinsDeGrupo(groupId: string): void {
  const all = readScopedJson<GroupInvite[]>(K_PENDING, []);
  writeScoped(storage, K_PENDING, JSON.stringify(all.filter(i => i.groupId !== groupId)));
}

type JoinUsado = GroupInvite & { bajaPrevia?: number };

/**
 * T-354: links con los que este teléfono ya recibió la clave; no sirven para
 * volver. `bajaPrevia` es la baja propia que mostraba la copia al canjear: sólo
 * una posterior gasta el link, sin comparar relojes de teléfonos distintos.
 */
export function marcarJoinUsado(invite: GroupInvite, bajaPrevia: number): void {
  const vivas = readScopedJson<JoinUsado[]>(K_USED_JOINS, [])
    .filter(i => i.expiresAt > syncedNow() && i.token !== invite.token);
  writeScoped(storage, K_USED_JOINS, JSON.stringify([...vivas, { ...invite, bajaPrevia }]));
}

export function joinYaUsado(token: string): boolean {
  return readScopedJson<JoinUsado[]>(K_USED_JOINS, []).some(i => i.token === token);
}

export function bajaAlCanjear(token: string): number {
  return readScopedJson<JoinUsado[]>(K_USED_JOINS, []).find(i => i.token === token)?.bajaPrevia ?? 0;
}

/**
 * Milisegundos transcurridos desde el PRIMER reclamo de este `token` (T-172,
 * ítem 2 — ronda 2/5). `null` si `token` no es (o ya dejó de ser) un join
 * pendiente de este dispositivo — por ejemplo, quien invita procesando su
 * PROPIA invitación, o un join que ya se resolvió y se borró con
 * `removePendingJoin`. Sin llamadas de por medio a propósito: cuenta tiempo
 * real, no cuántas veces `processInvite` volvió a mirar el buzón.
 */
export function msDesdePrimerReclamo(token: string, now: number = Date.now()): number | null {
  const all = readScopedJson<GroupInvite[]>(K_PENDING, []);
  const entry = all.find(i => i.token === token);
  if (!entry) return null;
  return now - (entry.firstAttemptAt ?? now);
}

export function saveContactInvite(invite: ContactInvite): void {
  const all = readScopedJson<ContactInvite[]>(K_CONTACT_INVITES, []);
  const vivas = all.filter(i => i.expiresAt > Date.now() && i.token !== invite.token);
  writeScoped(storage, K_CONTACT_INVITES, JSON.stringify([...vivas, invite]));
}

export function listContactInvites(): ContactInvite[] {
  return readScopedJson<ContactInvite[]>(K_CONTACT_INVITES, []).filter(i => i.expiresAt > Date.now());
}

export function tokensDeContactoGuardados(): string[] {
  return tokensConSobreVivo([K_CONTACT_INVITES, K_CONTACT_PENDING]);
}

export function findContactInviteToken(token: string): ContactInvite | undefined {
  return listContactInvites().find(i => i.token === token);
}

/** Marca quién canjeó un link de contacto (T-096): un solo uso, un solo destinatario. */
export function markContactInviteClaimed(token: string, userId: string): void {
  const invite = findContactInviteToken(token);
  if (!invite) return;
  saveContactInvite({ ...invite, claimedBy: userId });
}

/** T-416: esa entrega ya está en el buzón del link; no hace falta repetirla. */
export function marcarContactoEntregado(token: string, huella: string): void {
  const invite = findContactInviteToken(token);
  if (!invite || invite.entregas?.includes(huella)) return;
  saveContactInvite({ ...invite, entregas: [...(invite.entregas ?? []), huella] });
}

export function savePendingContactClaim(invite: ContactInvite): void {
  guardarPendiente<ContactInvite>(K_CONTACT_PENDING, invite);
}

export function listPendingContactClaims(): ContactInvite[] {
  return readScopedJson<ContactInvite[]>(K_CONTACT_PENDING, []).filter(i => i.expiresAt > Date.now());
}

export function removePendingContactClaim(token: string): void {
  const all = readScopedJson<ContactInvite[]>(K_CONTACT_PENDING, []);
  writeScoped(storage, K_CONTACT_PENDING, JSON.stringify(all.filter(i => i.token !== token)));
}
