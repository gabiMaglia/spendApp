import { useRef } from 'react';
import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getFormatLanguage } from '@/src/constants/currencies';
import { compartirArchivoTemporal } from '@/src/services/compartirArchivoTemporal';
import { csvFileName, expensesToCsv, personalToCsv, type Traductor } from '@/src/services/csvExport';
import { useExpenseStore } from '@/src/store/expenseStore';
import { useGroupStore } from '@/src/store/groupStore';
import { usePaymentStore } from '@/src/store/paymentStore';
import { usePersonalStore } from '@/src/store/personalStore';
import { useUserStore } from '@/src/store/userStore';

const TIPO_CSV = { mimeType: 'text/csv', UTI: 'public.comma-separated-values-text' };

/** Exportar a CSV los gastos de grupos y los movimientos personales (T-323). */
export function useExportarCsv() {
  const { t } = useTranslation();
  // El sistema rechaza un segundo share mientras hay uno abierto.
  const enCurso = useRef(false);

  async function exportar(prefijo: string, titulo: string, vacio: string, armar: () => string | null) {
    if (enCurso.current) return;
    enCurso.current = true;
    try {
      const csv = armar();
      if (csv === null) Alert.alert(vacio);
      else await compartirArchivoTemporal(csvFileName(prefijo), csv, titulo, TIPO_CSV);
    } catch {
      Alert.alert(t('csv.error'));
    } finally {
      enCurso.current = false;
    }
  }

  const comunes = () => ({
    userName: useUserStore.getState().getUserName,
    t: t as Traductor,
    lang: getFormatLanguage(),
  });

  return {
    handleExportGruposCsv: () => exportar('grupos', t('csv.export_groups'), t('csv.empty'), () => expensesToCsv({
      ...comunes(),
      expenses: useExpenseStore.getState().expenses,
      payments: usePaymentStore.getState().payments,
      groups: useGroupStore.getState().groups,
    })),
    handleExportPersonalCsv: () => exportar('personal', t('csv.export_personal'), t('csv.empty_personal'), () => personalToCsv({
      ...comunes(),
      entries: usePersonalStore.getState().entries,
    })),
  };
}
