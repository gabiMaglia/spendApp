import { useMemo, useState } from 'react';

import { esYo, mismaPersona } from '@/src/store/identityAlias';
import type { Expense, SplitMode } from '@/src/types/models';
import {
  calcularSplits, miembrosDelReparto, roundPct,
  type PercentSub, type SplitCalculado,
} from '@/src/screens/expense/repartoDeGasto';
import {
  estadoInicialDeReparto, filasConNuevos, porcentajesDeEdicion, repartirConservando,
} from '@/src/screens/expense/repartoEnEdicion';

/**
 * Estado del reparto de Nuevo gasto (T-223: salió de `app/expense/new.tsx`):
 * modo, sub-modo del porcentaje, los % tipeados y el reparto calculado.
 * `members` llega ya en el orden del reparto (`miembrosDelReparto`).
 *
 * Con `original` (edición, T-310) participan los del gasto, y mientras no se
 * toque el reparto (`intacto`) sale de lo guardado, no de los campos.
 */
export function useRepartoDeGasto(original: Expense | undefined, amount: number, members: string[]) {
  const participantes = useMemo(
    () => (original ? miembrosDelReparto(original.splits.map(s => s.userId), esYo) : []),
    [original],
  );
  const conNuevos = useMemo(() => filasConNuevos(participantes, members), [participantes, members]);

  const [inicial] = useState(() => original
    ? estadoInicialDeReparto(original, conNuevos)
    : { splitMode: 'equal' as const, percentSub: 'same' as const, samePercent: '', customPercents: [] as string[] });
  const [tocado,         setTocado]         = useState(false);
  /** Miembros que no estaban en el gasto y se incluyen a mano en «Partes iguales» (T-328). */
  const [sumados,        setSumados]        = useState<string[]>([]);
  const [splitMode,      setSplitMode]      = useState<SplitMode>(inicial.splitMode);
  const [percentSub,     setPercentSub]     = useState<PercentSub>(inicial.percentSub);
  const [samePercent,    setSamePercent]    = useState(inicial.samePercent);
  const [customPercents, setCustomPercents] = useState<string[]>(inicial.customPercents);
  // Quien salió del grupo con el formulario abierto deja de estar sumado.
  const vigentes = useMemo(
    () => sumados.filter(id => members.some(m => mismaPersona(m, id))),
    [sumados, members],
  );
  // Lo sumado sólo cuenta en «Partes iguales», y se conserva al cambiar de modo.
  const haySumados = splitMode === 'equal' && vigentes.length > 0;
  const intacto = original !== undefined && !tocado && !haySumados;

  const enIguales = useMemo(() => [...participantes, ...vigentes], [participantes, vigentes]);
  const filas = !original ? members
    : splitMode === 'percentage' ? conNuevos
    : splitMode === 'equal' ? enIguales : participantes;
  const conservadas = useMemo(
    () => (intacto ? repartirConservando(original, amount) : []),
    [intacto, original, amount],
  );

  const splits = useMemo<SplitCalculado[]>(() => {
    if (!intacto) {
      // «custom» y «shares» no se tipean: sólo existen intactos.
      const modo = splitMode === 'percentage' ? 'percentage' : 'equal';
      return calcularSplits({ amount, members: filas, splitMode: modo, percentSub, samePercent, customPercents });
    }
    const monto = (id: string) => conservadas.find(s => s.userId === id)?.amount ?? 0;
    const pct = (id: string) => (amount > 0 ? roundPct((monto(id) / amount) * 100) : 0);
    // En porcentaje el último es «el resto», y los % mostrados suman 100.
    const tipeados = splitMode === 'percentage'
      ? filas.slice(0, -1).map((_, i) => parseFloat(percentSub === 'same' ? samePercent : customPercents[i] ?? '') || 0)
      : [];
    return filas.map((userId, i) => {
      const isLast = i === filas.length - 1;
      const percent = splitMode !== 'percentage' ? pct(userId)
        : isLast ? Math.max(0, roundPct(100 - tipeados.reduce((a, b) => a + b, 0))) : tipeados[i]!;
      return { userId, amount: monto(userId), percent, isLast };
    });
  }, [intacto, conservadas, amount, filas, splitMode, percentSub, samePercent, customPercents]);

  const lastPercent  = splits[splits.length - 1]?.percent ?? 0;
  const percentError = !intacto && splitMode === 'percentage' && amount > 0 && lastPercent < 0;

  /**
   * Lo que se guarda: intacto, en el orden guardado. En porcentaje, sin los
   * nuevos en 0 %; a quien se sumó a propósito se lo guarda aunque le toque 0.
   */
  const paraGuardar: { userId: string; amount: number }[] = intacto
    ? conservadas
    : original && splitMode === 'percentage'
      ? splits.filter(s => s.amount !== 0 || participantes.includes(s.userId))
      : splits;

  /** Arranca todos con la parte entera de 100/N. */
  function repartirParejo() {
    if (filas.length === 0) return;
    const equal = Math.floor(100 / filas.length);
    setSamePercent(String(equal));
    setCustomPercents(filas.slice(0, -1).map(() => String(equal)));
  }

  function cambiarModo(mode: SplitMode) {
    if (original) {
      if (mode === splitMode) return;
      // Volver al modo guardado es volver a lo guardado.
      const vuelve = mode === original.splitMode;
      setTocado(!vuelve);
      setSplitMode(mode);
      if (vuelve || mode === 'percentage') {
        const campos = vuelve ? inicial : porcentajesDeEdicion(original, conNuevos);
        setPercentSub(campos.percentSub);
        setSamePercent(campos.samePercent);
        setCustomPercents(campos.customPercents);
      }
      return;
    }
    setSplitMode(mode);
    if (mode === 'percentage') repartirParejo();
  }

  function cambiarSubModo(sub: PercentSub) {
    if (original && sub === percentSub) return;
    setTocado(true);
    setPercentSub(sub);
    repartirParejo();
  }

  const nuevos = original && splitMode === 'equal' ? {
    porSumar: conNuevos.slice(participantes.length).filter(id => !vigentes.includes(id)),
    sumados: vigentes,
    sumar: (id: string) => setSumados([...vigentes, id]),
    quitar: (id: string) => setSumados(vigentes.filter(x => x !== id)),
  } : undefined;

  /** Al cambiar de grupo: los % personalizados se vacían para los miembros nuevos. */
  function reiniciarParaMiembros(nuevos: string[]) {
    setCustomPercents(nuevos.slice(0, -1).map(() => ''));
  }

  return {
    splitMode, percentSub, samePercent, customPercents, splits, lastPercent, percentError,
    paraGuardar, intacto, modoGuardado: original?.splitMode, nuevos,
    setSamePercent: (v: string) => { setTocado(true); setSamePercent(v); },
    setCustomPercents: (v: string[]) => { setTocado(true); setCustomPercents(v); },
    cambiarModo, cambiarSubModo, reiniciarParaMiembros,
  };
}
