import { useState } from 'react';

import { validatePayers } from '@/src/algorithms/payers';
import type { Expense, Payer } from '@/src/types/models';
import { pagadoresIniciales } from '@/src/screens/expense/pagadores';

/** Estado de «quién pagó» de Nuevo gasto (salió de `app/expense/new.tsx`). */
export function usePagadores(original: Expense | undefined, yo: string | undefined, members: string[], amount: number) {
  const [inicial] = useState(() => pagadoresIniciales(original, yo ?? ''));
  const [payerId, setPayerId] = useState(inicial.payerId);
  const [multiPayer, setMultiPayer] = useState(inicial.multiPayer);
  const [payers, setPayers] = useState<Payer[]>(inicial.payers);

  // Quien puso plata y ya no está en el grupo sigue en las listas (T-310).
  const guardados = original ? [original.paidById, ...(original.payers ?? []).map(p => p.userId)] : [];
  const elegibles = [...members, ...[...new Set(guardados)].filter(id => !members.includes(id))];

  const cargados = payers.filter(p => p.amount > 0);
  // Con varios pagadores la suma tiene que dar EXACTA contra el total: son
  // enteros en menor unidad (ADR-002), no hay redondeo que perdonar.
  const payersOk = !multiPayer || validatePayers(cargados, amount).ok;
  const diferencia = multiPayer && amount > 0 ? amount - cargados.reduce((a, p) => a + p.amount, 0) : 0;

  // T-210: arranca con el pagador actual poniendo todo (el usuario resta desde
  // ahí) o vuelve a pagador único.
  function togglePayerMode() {
    if (multiPayer) {
      setMultiPayer(false);
      setPayers([]);
    } else {
      setPayers(elegibles.map(uid => ({ userId: uid, amount: uid === (payerId || yo) ? amount : 0 })));
      setMultiPayer(true);
    }
  }

  return { payerId, setPayerId, multiPayer, payers, setPayers, elegibles, payersOk, diferencia, togglePayerMode };
}
