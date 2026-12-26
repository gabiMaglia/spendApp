/**
 * Las claves de preferencias por cuenta, separadas por cómo se guardan. Las
 * leen el store y la fusión de cuentas: con dos listas, la skin y la última
 * moneda se perdían al enlazar (T-326).
 */
export const SETTINGS_BOOLEANAS = {
  NOTIF_EXPENSES:    'notif_expenses',
  NOTIF_DELETIONS:   'notif_deletions',
  NOTIF_INVITES:     'notif_invites',
  NOTIF_SETTLEMENTS: 'notif_settlements',
  REDUCE_ANIMATIONS: 'reduce_animations',
} as const;

export const SETTINGS_DE_TEXTO = {
  DISPLAY_CURRENCY:       'display_currency',
  SKIN:                   'skin',
  ACTIVITY_SEEN_UNTIL:    'activity_seen_until',
  LAST_PERSONAL_CURRENCY: 'last_personal_currency',
} as const;
