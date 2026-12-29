import { Alert } from 'react-native';
import { useTranslation } from 'react-i18next';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';

import { compartirArchivoTemporal } from '@/src/services/compartirArchivoTemporal';
import { borrarArchivo } from '@/src/services/cacheDeArchivos';
import {
  buildBackup, serializeBackup, parseBackup, applyBackup, backupFileName,
} from '@/src/services/backup';
import { listErrors } from '@/src/services/errorLog';
import { exportarDiagnostico } from '@/src/services/exportDiagnostico';
import { useExportarCsv } from '@/src/screens/cuenta/hooks/useExportarCsv';
import { useLiveValue } from '@/src/hooks/useLiveValue';
import { useAuthStore } from '@/src/store/authStore';
import { esRespaldoAjeno, identidadesQueSuma } from '@/src/services/backupConservados';
import { respaldoDeInvitadoAdoptable, adoptarRespaldoDeInvitado } from '@/src/services/adoptarRespaldoDeInvitado';
import { claveDeErrorDeImport } from '@/src/screens/cuenta/perfilDeCuenta';
import { almacenDegradado } from '@/src/utils/secureStorage';

/** Exportar/importar el respaldo y exportar el diagnóstico de errores. */
export function useRespaldo() {
  const { t } = useTranslation();
  const csv = useExportarCsv();

  // T-124 · SEC L-F: el respaldo trae nombre/email/gastos/comentarios de OTRAS
  // personas del grupo, en claro. El usuario tiene que saberlo ANTES de
  // elegir a dónde lo manda (WhatsApp, iCloud Drive, lo que sea) — confirmar
  // acá, no después, es lo único que puede evitar que lo mande sin pensar.
  function handleExport() {
    Alert.alert(
      t('backup.export_warning_title'),
      t('backup.export_warning_body'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('backup.export_warning_confirm'), onPress: () => void ejecutarExport() },
      ],
    );
  }

  async function ejecutarExport() {
    try {
      await compartirArchivoTemporal(backupFileName(), serializeBackup(buildBackup()), t('backup.export'));
    } catch {
      Alert.alert(t('backup.export_error'));
    }
  }

  /**
   * El registro vive fuera de React (variable de módulo + storage), así que hay
   * que releerlo: si se lee sólo al montar, un error ocurrido con esta pantalla
   * abierta no hace aparecer la fila. Es el mismo motivo por el que existe
   * `useLiveValue`.
   */
  const erroresAnotados = useLiveValue(() => listErrors().length);

  async function handleExportDiagnostico() {
    await exportarDiagnostico({
      dialogTitle: t('error.export_diagnostics'),
      error: t('error.export_error'),
    });
  }

  /** Tras aplicar el backup: T-188b · si el archivo no traía claves (v1, o un
   * export viejo), avisa que hay que reinvitar a cada grupo para sincronizar. */
  function avisarSinClavesSiHaceFalta(backup: ReturnType<typeof parseBackup>) {
    if (!backup.groupKeys?.length) {
      Alert.alert(t('backup.import_success'), t('backup.no_keys'));
    } else {
      Alert.alert(t('backup.import_success'));
    }
  }

  /**
   * Con un aviso abierto pudo cambiar la sesión o caerse el almacén: antes de
   * escribir se vuelve a mirar (T-413, T-414). `false` = ya se le dijo.
   */
  function sigueIgual(cuenta: string | undefined): boolean {
    const clave = almacenDegradado() ? 'backup.sin_almacen'
      : useAuthStore.getState().currentUser?.id !== cuenta ? 'backup.guest_changed'
        : null;
    if (clave) Alert.alert(t('backup.import_error_title'), t(clave));
    return clave === null;
  }

  /** T-415: el archivo puede decir que otra persona soy yo; se dice quién antes. */
  function conIdentidades(backup: ReturnType<typeof parseBackup>, cuerpo: string): string {
    const names = identidadesQueSuma(backup).join(', ');
    return names ? `${t('backup.import_identities', { names })}\n\n${cuerpo}` : cuerpo;
  }

  function confirmarYAplicar(backup: ReturnType<typeof parseBackup>, cuenta: string | undefined) {
    Alert.alert(
      t('backup.import_confirm_title'),
      esRespaldoAjeno(backup)
        ? t('backup.import_confirm_foreign_body') : conIdentidades(backup, t('backup.import_confirm_body')),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.save'),
          onPress: () => {
            if (!sigueIgual(cuenta)) return;
            try {
              applyBackup(backup);
              avisarSinClavesSiHaceFalta(backup);
            } catch {
              Alert.alert(t('backup.import_error_title'));
            }
          },
        },
      ],
    );
  }

  /**
   * «Seguir como…» descarta al invitado actual: con el aviso abierto pudo llegar
   * algo, así que además se vuelve a ver si sigue vacío (T-413).
   */
  function seguirComo(backup: ReturnType<typeof parseBackup>, cuenta: string | undefined) {
    if (!sigueIgual(cuenta)) return;
    const dueno = respaldoDeInvitadoAdoptable(backup);
    if (!dueno) {
      Alert.alert(t('backup.import_error_title'), t('backup.guest_changed'));
      return;
    }
    try {
      adoptarRespaldoDeInvitado(backup, dueno);
      avisarSinClavesSiHaceFalta(backup);
    } catch {
      Alert.alert(t('backup.import_error_title'));
    }
  }

  async function handleImport() {
    // Con un bucket caído el respaldo propio se lee como ajeno y entra sin claves
    // ni membresía: no se importa nada (T-374).
    if (almacenDegradado()) {
      Alert.alert(t('backup.import_error_title'), t('backup.sin_almacen'));
      return;
    }
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.[0]) return;
      // T-367: la copia está en claro; se borra apenas se leyó, salga como salga.
      const { uri } = res.assets[0];
      let raw: string;
      try { raw = await new File(uri).text(); } finally { borrarArchivo(uri); }
      const backup = parseBackup(raw);

      // La cuenta con la que se arman los avisos: al confirmar tiene que ser la misma.
      const cuenta = useAuthStore.getState().currentUser?.id;

      // T-249: un invitado sin datos que restaura el respaldo de SU identidad de
      // invitado anterior la adopta (el uuid cambia en cada entrada y, sin esto,
      // su propio respaldo se leería como ajeno).
      const dueno = respaldoDeInvitadoAdoptable(backup);
      if (dueno) {
        Alert.alert(
          t('backup.guest_title'),
          conIdentidades(backup, t('backup.guest_body', { name: dueno.name })),
          [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('backup.guest_confirm', { name: dueno.name }), onPress: () => seguirComo(backup, cuenta) },
          ],
        );
        return;
      }

      // T-188b: un backup AJENO (ownerId de otra persona) importa los datos
      // igual, pero SIN sus claves ni un alta mía a ningún grupo — hay que
      // decírselo ANTES de que elija guardar, no después.
      if (esRespaldoAjeno(backup)) {
        Alert.alert(
          t('backup.foreign_title'),
          t('backup.foreign_body'),
          [
            { text: t('common.cancel'), style: 'cancel' },
            {
              text: t('backup.foreign_confirm'),
              onPress: () => { if (sigueIgual(cuenta)) confirmarYAplicar(backup, cuenta); },
            },
          ],
        );
        return;
      }

      confirmarYAplicar(backup, cuenta);
    } catch (e) {
      Alert.alert(t('backup.import_error_title'), t(claveDeErrorDeImport(e)));
    }
  }

  return { handleExport, handleImport, handleExportDiagnostico, erroresAnotados, ...csv };
}
