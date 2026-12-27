/** "YYYY-MM" del timestamp dado, en hora local. */
export function toMonthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * El mes de un arrastre. El de id `carry_AAAA-MM` lo dice el id: la fecha, leída
 * con 13 h o más de diferencia horaria, puede caer en otro mes (T-326).
 */
export function mesDeArrastre(e: { id?: string; date: number }): string {
  return /^carry_(\d{4}-\d{2})$/.exec(e.id ?? '')?.[1] ?? toMonthKey(e.date);
}
