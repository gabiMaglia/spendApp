import type {
  Group, Expense, Payment, User, PersonalEntry, PersonalBudget,
  RecurringExpense, ExpenseComment,
} from '@/src/types/models';
import type { GroupKeyRecord } from '@/src/store/groupKeyStore';
import type { ArchiveReason } from '@/src/store/archiveStore';
import type { LanguageChoice } from '@/src/store/langStore';
import type { SkinId } from '@/src/skins/registry';
import type { CurrencyCode } from '@/src/constants/currencies';
import type { PeerInfo } from '@/src/sync/contactos/contactPeers';
import { sinFotoInvalida } from './avatarSize';

/** El formato del archivo `.hushsplit`: qué trae y qué se acepta al leerlo. */

/** Tag INTERNO del archivo; no es marca. Queda «splitp2p» a propósito: cambiarlo dejaría sin abrir los backups ya exportados. */
export const BACKUP_FORMAT = 'splitp2p-backup' as const;
/**
 * v2 (T-188b, decisión PO 2026-09-27): el archivo pasa a llevar `ownerId` y
 * `groupKeys` — EN CLARO, como todo el resto del archivo (T-124 SEC L-F ya
 * documentó que el backup no va cifrado). Un archivo v1 se sigue leyendo
 * (`parseBackup` acepta 1 y 2): simplemente no trae claves, y `applyBackup`
 * restaura los datos igual, sin re-entrar a ningún grupo ni adoptar nada.
 *
 * v3 (T-213, decisión PO 2026-09-28): el backup pasa a cubrir TODO lo que la
 * app persiste por cuenta — `archived`, `settings`, `contacts` y `aliases`.
 * Un archivo v1/v2 se sigue leyendo igual (`parseBackup` acepta 1, 2 y 3):
 * simplemente no trae estos campos, y `applyBackup` los trata como ausentes
 * (no toca esos stores). Ver `INCLUIDOS_BACKUP`/`EXCLUIDOS_BACKUP` más abajo
 * para el mapa completo de qué se exporta y qué se deja afuera, y por qué.
 */
export const BACKUP_VERSION = 3 as const;
const VERSIONES_SOPORTADAS = [1, 2, 3] as const;

export interface BackupFile {
  format:          typeof BACKUP_FORMAT;
  version:         typeof BACKUP_VERSION | 1 | 2;
  exportedAt:      number;
  groups:          Group[];
  expenses:        Expense[];
  payments:        Payment[];
  users:           User[];
  personalEntries: PersonalEntry[];
  personalBudget:  PersonalBudget;
  /** Opcionales: los backups hechos antes de estas features no los traen. */
  recurring?:      RecurringExpense[];
  comments?:       ExpenseComment[];
  /** T-188b: de quién es este archivo. Ausente en v1. */
  ownerId?:        string;
  /**
   * T-188b: las claves de cifrado de cada grupo, en claro. Sin esto restaurar
   * en OTRO teléfono deja los grupos legibles pero SIN forma de sincronizar
   * (no hay con qué derivar el topic ni descifrar lo que llegue). Ausente en
   * v1 — esos backups no las llevaban.
   */
  groupKeys?:      GroupKeyRecord[];
  /**
   * T-213: grupos archivados (ids + motivo de cada uno). Ausente en v1/v2.
   * `applyBackup` sólo lo restaura para un backup PROPIO (`esYo(ownerId)`,
   * QA defecto 3): es una preferencia del DUEÑO del archivo, no un dato del
   * grupo — un backup ajeno no debe imponer qué archivó la otra cuenta.
   */
  archived?: {
    ids:     string[];
    reasons: Record<string, ArchiveReason>;
  };
  /**
   * T-235: personas bloqueadas. Preferencia del DUEÑO (como `archived`): sólo
   * se restaura desde un backup propio. Ausente en backups anteriores.
   */
  bloqueados?: string[];
  /**
   * T-213: preferencias persistidas de la cuenta — sólo lo que el usuario
   * eligió, nunca estado efímero. `reduceAnimations` queda AFUERA a
   * propósito: es un heurístico de gama del DISPOSITIVO
   * (`esDispositivoDeGamaBaja`), no una preferencia de la cuenta — llevarlo a
   * un teléfono distinto le impondría una elección pensada para otro
   * hardware. Ausente en v1/v2. Mismo gate que `archived` (sólo backup
   * propio, QA defecto 3).
   */
  settings?: {
    displayCurrency:   CurrencyCode;
    language:          LanguageChoice;
    skin:              SkinId;
    notifExpenses:     boolean;
    notifDeletions:    boolean;
    notifInvites:      boolean;
    notifSettlements:  boolean;
    /** Ausente si nunca se cargó algo personal, o en respaldos anteriores a T-390. */
    lastPersonalCurrency?: CurrencyCode;
  };
  /**
   * T-213: el canal de contactos completo — el secreto PROPIO, en claro
   * (igual que `groupKeys`; `export_warning_body` ya avisa), más los peers y
   * el acuse de tarjeta enviada. Sin esto, un teléfono nuevo deja de poder
   * sincronizar con los contactos ya agregados hasta volver a escanear su
   * QR — el mismo caso que `groupKeys` sin claves. Ausente en v1/v2.
   */
  contacts?: {
    secret:    string | null;
    peers:     Record<string, PeerInfo>;
    cardSent:  Record<string, string>;
  };
  /**
   * T-213: identidades viejas de la misma persona (`identityAlias.ts`).
   * Ausente en v1/v2.
   */
  aliases?: string[];
}

const ARRAY_KEYS = ['groups', 'expenses', 'payments', 'users', 'personalEntries'] as const;

const esRegistro = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const esListaDeRegistros = (v: unknown): boolean => Array.isArray(v) && v.every(esRegistro);
const esListaDeTextos = (v: unknown): boolean => Array.isArray(v) && v.every(x => typeof x === 'string');

/**
 * La forma de lo que no es una lista suelta. Se valida lo que `applyBackup`
 * recorre, no cada valor: una moneda o un skin desconocidos caen a su default.
 */
const FORMAS_OPCIONALES: Record<string, (v: unknown) => boolean> = {
  recurring: esListaDeRegistros,
  comments:  esListaDeRegistros,
  groupKeys: esListaDeRegistros,
  aliases:   esListaDeTextos,
  settings:  esRegistro,
  archived:  v => esRegistro(v) && esListaDeTextos(v.ids) && esRegistro(v.reasons),
  contacts:  v => esRegistro(v)
    && (v.secret === null || typeof v.secret === 'string')
    && esRegistro(v.peers) && Object.values(v.peers).every(esRegistro)
    && esRegistro(v.cardSent),
};

/**
 * Parsea y VALIDA el contenido de un archivo `.hushsplit`. Lanza `Error` con
 * mensaje claro si el JSON es inválido, el formato/versión no coincide, o falta
 * alguna colección. No aplica nada — solo devuelve el `BackupFile` validado.
 */
export function parseBackup(raw: string): BackupFile {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('backup.error_invalid_json');
  }

  if (typeof data !== 'object' || data === null) {
    throw new Error('backup.error_invalid_format');
  }
  const obj = data as Record<string, unknown>;

  if (obj.format !== BACKUP_FORMAT) {
    throw new Error('backup.error_invalid_format');
  }
  if (!VERSIONES_SOPORTADAS.includes(obj.version as typeof VERSIONES_SOPORTADAS[number])) {
    throw new Error('backup.error_unsupported_version');
  }
  // T-348: todo lo que `applyBackup` recorre se valida ACÁ: un fallo a mitad de
  // la restauración deja parte de los datos ya reemplazados.
  for (const key of ARRAY_KEYS) {
    if (!esListaDeRegistros(obj[key])) {
      throw new Error('backup.error_invalid_format');
    }
  }
  // Los respaldos anteriores a estas features no los traen.
  for (const [key, valida] of Object.entries(FORMAS_OPCIONALES)) {
    if (obj[key] != null && !valida(obj[key])) {
      throw new Error('backup.error_invalid_format');
    }
  }
  if (typeof obj.personalBudget !== 'object' || obj.personalBudget === null) {
    throw new Error('backup.error_invalid_format');
  }

  // SEG-1: el archivo es JSON sin firma; una foto editada a mano podría ser una URL.
  const file = data as BackupFile;
  return { ...file, users: file.users.map(sinFotoInvalida) };
}
