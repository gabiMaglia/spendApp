import { origenRecurrenteDe } from '@/src/algorithms/derivedRecurring';

/**
 * T-322: desde qué gastos se netea dentro del gasto. La marca va en el id (como
 * `tra_` en T-311) porque un campo nuevo del núcleo firmado rompería la
 * verificación en la 1.0.7 y la 1.0.9. Sin marca se calcula como siempre:
 * cambiar lo viejo reabriría pares ya saldados.
 *
 * El id no cambia al editar, restaurar ni traspasar, así que la regla tampoco.
 */
const MARCA = 'n1_';

export function idDeGastoNuevo(uuid: string): string {
  return `${MARCA}${uuid}`;
}

/** Una cuota hereda la regla de su plantilla (`de_<id del primer gasto>`). */
export function netaEnElGasto(expenseId: string): boolean {
  const plantilla = origenRecurrenteDe(expenseId)?.templateId;
  return (plantilla?.replace(/^de_/, '') ?? expenseId).startsWith(MARCA);
}

/**
 * Id de la plantilla que reemplaza a otra al traspasar. Las cuotas leen la
 * regla del id de su plantilla: si la vieja la tenía, la nueva la lleva.
 */
export function idDePlantillaHeredera(viejaId: string, uuid: string): string {
  return netaEnElGasto(`rec_${viejaId}_0`) ? `de_${idDeGastoNuevo(uuid)}` : uuid;
}
