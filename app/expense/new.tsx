import React, { useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { hapticSeleccionar } from '@/src/utils/haptics';
import type { RecurrenceValue } from '@/src/components/RecurrencePicker';
import { Spacing } from '@/src/constants/spacing';
import { useAmountInput } from '@/src/hooks/useAmountInput';
import { useContadorDeRenders } from '@/src/hooks/useContadorDeRenders';
import { useAuthStore } from '@/src/store/authStore';
import { useGroupStore } from '@/src/store/groupStore';
import { useExpenseStore } from '@/src/store/expenseStore';
import { DetailHeader, useRellenoDetailHeader } from '@/src/components/CollapsibleHeader';
import { useColors, useSkinTokens } from '@/src/skins/useSkin';
import { formatMoney } from '@/src/constants/currencies';
import { useUserStore } from '@/src/store/userStore';
import type { PersonalCategory } from '@/src/types/models';
import { DejarDeRepetir } from '@/src/screens/recurrentes/components/DejarDeRepetir';
import { miembrosDelReparto } from '@/src/screens/expense/repartoDeGasto';
import { esYo, miIdEnElGrupo } from '@/src/store/identityAlias';
import { useRepartoDeGasto } from '@/src/screens/expense/hooks/useRepartoDeGasto';
import { useMonedaDelGasto } from '@/src/screens/expense/hooks/useMonedaDelGasto';
import { useLimitesDeGasto } from '@/src/screens/expense/hooks/useLimitesDeGasto';
import { useGuardarGasto } from '@/src/screens/expense/hooks/useGuardarGasto';
import { usePagadores } from '@/src/screens/expense/hooks/usePagadores';
import { claveDeTitulo, useEntradaPersonalEnEdicion } from '@/src/screens/expense/hooks/useEntradaPersonalEnEdicion';
import { HeroMonto } from '@/src/screens/expense/components/HeroMonto';
import { CategoriaChips, DescripcionCard } from '@/src/screens/expense/components/DescripcionYCategorias';
import { BloquePagador } from '@/src/screens/expense/components/BloquePagador';
import { BloqueReparto } from '@/src/screens/expense/components/BloqueReparto';
import { useBaseInferior } from '@/src/hooks/useBaseInferior';
import { RecurrencePicker } from '@/src/components/RecurrencePicker';
import { PieDeGuardar } from '@/src/screens/expense/components/PieDeGuardar';
import { BarraUtilidades } from '@/src/screens/expense/components/BarraUtilidades';
import { HojasDeGasto, type HojaAbierta } from '@/src/screens/expense/components/HojasDeGasto';
import { HojasSplitwise } from '@/src/screens/expense/components/HojasSplitwise';
import { SelectorDeTipo } from '@/src/screens/expense/components/SelectorDeTipo';
import { ConQuien } from '@/src/screens/expense/components/ConQuien';
import { TarjetaDescripcionMonto } from '@/src/screens/expense/components/TarjetaDescripcionMonto';
import { FraseDeReparto } from '@/src/screens/expense/components/FraseDeReparto';
import { BarraDeHerramientas } from '@/src/screens/expense/components/BarraDeHerramientas';

const FRASE_DE_REPARTO = {
  equal: 'expense.phrase_equally', percentage: 'expense.phrase_percentage',
  custom: 'expense.phrase_custom', shares: 'expense.phrase_shares',
} as const;

/**
 * **Nuevo gasto / Editar gasto / Nuevo ingreso.**
 *
 * T-223 (PO 2026-09-29): esta pantalla tenía 1300 líneas. Acá queda el estado
 * del formulario, lo que se deriva de él y el orden de los bloques; cada
 * bloque, la lógica pura del reparto y el guardado viven en
 * `src/screens/expense/`.
 */
export default function NewExpenseScreen() {
  const { t } = useTranslation();
  const c = useColors();
  const base = useBaseInferior();
  // Aero: alta con la estructura de Splitwise (feat/reskin, variante B4).
  // Clásico conserva su formulario de bloques abiertos (T-210).
  const soft = useSkinTokens().flags.soft;
  const getUserName = useUserStore(s => s.getUserName);
  // Aero: el header flota y el contenido arranca debajo de su tarjeta (T-227).
  const relleno = useRellenoDetailHeader();

  const { currentUser, isPro } = useAuthStore();
  const allGroups = useGroupStore(s => s.groups);
  const groups = useMemo(() => allGroups.filter(g => !g.isDeleted), [allGroups]);

  const { groupId: paramGroupId, expenseId, personalEntryId, allowIncome, kind: paramKind } =
    useLocalSearchParams<{ groupId?: string; expenseId?: string; personalEntryId?: string; allowIncome?: string; kind?: string }>();

  // En edición: el gasto existente precarga el formulario.
  const existingExpense = useExpenseStore(s =>
    expenseId ? s.expenses.find(e => e.id === expenseId) : undefined,
  );
  // T-257: editar una entrada personal manual (`inicial` = lo que precarga).
  const { editing: editingPersonal, inicial: ent } = useEntradaPersonalEnEdicion(personalEntryId);
  const isEditMode = Boolean(expenseId) || editingPersonal;
  // Como se abrió: una sync mientras se edita no mezcla reparto nuevo con monto viejo.
  const [original] = useState(() => existingExpense);

  // ── Core inputs ────────────────────────────────────────────────────────────
  const [description, setDescription] = useState(existingExpense?.description ?? ent?.description ?? '');
  // Default: SIN grupo (gasto personal). Si viene por deep-link de un grupo
  // (paramGroupId) o en edición, se pre-selecciona ese grupo. (F-G, decisión PO)
  const [groupId, setGroupId] = useState(existingExpense?.groupId ?? paramGroupId ?? '');
  // Moneda del grupo activo, resuelta temprano — el input de monto (entero,
  // menor unidad — ADR-002) la necesita para parsear/formatear correctamente.
  // T-255: con grupo es la del grupo; sin grupo la elige el usuario.
  const { currency, setCurrency, editable: monedaEditable } = useMonedaDelGasto(
    groupId, groups.find(g => g.id === groupId)?.currency, ent?.currency,
  );
  const {
    text: amountStr, minor: amount, decimalesNoAdmitidos, onChangeText: setAmountStr, onBlur: onAmountBlur,
  } = useAmountInput(currency, existingExpense?.amount ?? ent?.amount ?? 0);
  const [date, setDate] = useState(existingExpense ? new Date(existingExpense.date) : ent?.date ?? new Date());
  const [note, setNote] = useState(existingExpense?.note ?? '');
  const [category, setCategory] = useState<PersonalCategory>(existingExpense?.category ?? ent?.category ?? 'other');
  // Modo Ingreso: SOLO habilitado cuando se abre desde Personal (allowIncome=1). (F-G2)
  const incomeAllowed = allowIncome === '1' && !isEditMode;
  const [entryKind, setEntryKind] = useState<'expense' | 'income'>(incomeAllowed && paramKind === 'income' ? 'income' : 'expense');
  // En edición el tipo es el de la entrada y no se cambia.
  const isIncome = ent ? ent.isIncome : incomeAllowed && entryKind === 'income';
  const [receiptUri, setReceiptUri] = useState<string | undefined>(existingExpense?.receiptImageUri);
  const [hoja, setHoja] = useState<HojaAbierta>(null);
  // Los chips de la barra: de ahí salen las filas de cubos de fecha y repetir (Aero).
  const anclaFecha = useRef<View>(null);
  const anclaRepetir = useRef<View>(null);
  const [recurrence, setRecurrence] = useState<RecurrenceValue>(null);

  // ── Derived ────────────────────────────────────────────────────────────────
  const group   = groups.find(g => g.id === groupId);
  const members = group?.memberIds ?? [];
  // El % que tipeo es el mío: en el reparto, quien carga el gasto va primero.
  const miembrosReparto = useMemo(() => miembrosDelReparto(group?.memberIds ?? [], esYo), [group?.memberIds]);
  const reparto = useRepartoDeGasto(original, amount, miembrosReparto);
  const {
    payerId, setPayerId, multiPayer, payers, setPayers, elegibles, payersOk, diferencia, togglePayerMode,
  } = usePagadores(original, miIdEnElGrupo(members), members, amount);

  useContadorDeRenders('Nuevo gasto', { amount, groupId, splitMode: reparto.splitMode, description });

  const { dailyCount, pasoElTope, needsAd, grupoArchivado, grupoBloqueadoPorLimite } =
    useLimitesDeGasto({ currentUser, isPro, isEditMode, groupId });
  // hasGroup=false ⇒ gasto PERSONAL (sin repartos, sin pagador). (F-G)
  const hasGroup = groupId !== '';
  const canSave = description.trim().length > 0 && amount > 0 && !decimalesNoAdmitidos && !reparto.percentError
    && (!hasGroup || members.length > 0) && payersOk && !grupoArchivado && !grupoBloqueadoPorLimite;

  const avisoPagadores = !original || diferencia === 0 ? undefined
    : t(diferencia > 0 ? 'payers.missing' : 'payers.over', { amount: formatMoney(Math.abs(diferencia), currency) });
  const guardar = useGuardarGasto({
    currentUser, isEditMode, expenseId, personalEntryId: editingPersonal ? personalEntryId : undefined, existingExpense, original, hasGroup, groupId, group,
    paraGuardar: reparto.paraGuardar, repartoIntacto: reparto.intacto,
    description, amount, currency, category, date, note, receiptUri, isIncome,
    payerId, multiPayer, payers, splits: reparto.splits, splitMode: reparto.splitMode,
    recurrence, needsAd, canSave,
    freno: { grupoArchivado, grupoBloqueadoPorLimite, percentError: reparto.percentError, avisoPagadores },
  });

  // Lo que dice la frase de Aero («Pagado por vos y dividido en partes iguales»).
  const payerLabel = multiPayer ? t('expense.phrase_several')
    : esYo(payerId) ? t('expense.you') : getUserName(payerId);
  const splitLabel = t(FRASE_DE_REPARTO[reparto.splitMode]);
  const participan = reparto.paraGuardar.length;
  const resumen = reparto.splitMode === 'equal' && amount > 0 && participan > 0
    ? t('expense.phrase_each', { amount: formatMoney(reparto.splits[0]?.amount ?? 0, currency), count: participan })
    : t('expense.phrase_between', { count: participan });

  // ── Handlers ───────────────────────────────────────────────────────────────
  function handleGroupChange(id: string) {
    const newMembers = groups.find(g => g.id === id)?.memberIds ?? [];
    setGroupId(id);
    reparto.reiniciarParaMiembros();
    setPayerId(newMembers.some(esYo) ? miIdEnElGrupo(newMembers) : (newMembers[0] ?? ''));
    setHoja(null);
  }

  function switchEntryKind(k: 'expense' | 'income') {
    hapticSeleccionar();
    setEntryKind(k);
    // Ingreso no tiene selector de categoría (PO 2026-09-13): siempre "otros".
    setCategory('other');
    if (k === 'income') setGroupId(''); // el ingreso no lleva grupo
  }

  // Guardar queda fijo sobre la barra, fuera del scroll, en ambos skins
  // (Repetir de Clásico se queda en el formulario.)
  const pie = (
    <PieDeGuardar
      conRepetir={false}
      isEditMode={isEditMode}
      isPro={isPro}
      dailyCount={dailyCount}
      pasoElTope={pasoElTope}
      recurrence={recurrence}
      onRecurrenceChange={setRecurrence}
      grupoArchivado={grupoArchivado}
      grupoBloqueadoPorLimite={grupoBloqueadoPorLimite}
      canSave={canSave}
      needsAd={needsAd}
      onSave={guardar}
    />
  );

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView edges={[]} style={[styles.safe, { backgroundColor: c.bg }]}>
      {/* B3 (lote 2026-09-28): sin `behavior` en Android — Expo deja
          `windowSoftInputMode` en `adjustResize` y el SO ya redimensiona; sumarle
          `behavior="height"` hacía competir dos mecanismos y la fila de chips
          quedaba arriba al cerrar el teclado. */}
      <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <DetailHeader
          icon="close"
          title={t(claveDeTitulo(isEditMode, isIncome))}
          onBack={() => router.back()}
        />

        <ScrollView
          style={styles.safe}
          contentContainerStyle={[styles.scroll, { paddingTop: Spacing[3] + relleno }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {soft ? (
            <>
              {incomeAllowed && <SelectorDeTipo isIncome={isIncome} onChange={switchEntryKind} />}
              {!isIncome && (
                <ConQuien
                  groupName={group?.name ?? t('expense.no_group_short')}
                  onPress={() => setHoja('grupo')}
                  disabled={isEditMode}
                />
              )}
              <TarjetaDescripcionMonto
                category={category}
                onCategoryChange={setCategory}
                isIncome={isIncome}
                currency={currency}
                onCurrencyChange={monedaEditable ? setCurrency : undefined}
                description={description}
                onDescriptionChange={setDescription}
                amount={amountStr}
                onAmountChange={setAmountStr}
                onAmountBlur={onAmountBlur}
                sinDecimales={decimalesNoAdmitidos}
              />
              {hasGroup && (
                <FraseDeReparto
                  payerLabel={payerLabel}
                  splitLabel={splitLabel}
                  resumen={resumen}
                  aviso={avisoPagadores}
                  onOpenPayer={() => setHoja('pagadores')}
                  onOpenSplit={() => setHoja('reparto')}
                />
              )}
            </>
          ) : (
            <>
              <HeroMonto
                currency={currency}
                onCurrencyChange={monedaEditable ? setCurrency : undefined}
                value={amountStr}
                onChangeText={setAmountStr}
                onBlur={onAmountBlur}
                sinDecimales={decimalesNoAdmitidos}
                incomeAllowed={incomeAllowed}
                isIncome={isIncome}
                onKindChange={switchEntryKind}
              />
              <DescripcionCard value={description} onChangeText={setDescription} isIncome={isIncome} />
              {/* El ingreso no tiene categorías (PO 2026-09-13): se guarda con "otros". */}
              {!isIncome && <CategoriaChips value={category} onChange={setCategory} />}

              {hasGroup && (
                <>
                  <BloquePagador
                    members={elegibles}
                    payerId={payerId}
                    multiPayer={multiPayer}
                    payers={payers}
                    amount={amount}
                    currency={currency}
                    onPayersChange={setPayers}
                    onOpenPayer={() => setHoja('pagador')}
                    onTogglePayerMode={togglePayerMode}
                  />
                  <BloqueReparto
                    splitMode={reparto.splitMode}
                    percentSub={reparto.percentSub}
                    samePercent={reparto.samePercent}
                    customPercents={reparto.customPercents}
                    splits={reparto.splits}
                    lastPercent={reparto.lastPercent}
                    percentError={reparto.percentError}
                    currency={currency}
                    modoGuardado={reparto.modoGuardado}
                    nuevos={reparto.nuevos}
                    onSplitModeChange={reparto.cambiarModo}
                    onPercentSubChange={reparto.cambiarSubModo}
                    onSamePercentChange={reparto.setSamePercent}
                    onCustomPercentsChange={reparto.setCustomPercents}
                  />
                </>
              )}
            </>
          )}

          {/* T-312: la cuota personal se corta desde su edición. */}
          {editingPersonal && personalEntryId && <DejarDeRepetir recordId={personalEntryId} />}

          {/* Clásico: Repetir queda en el formulario; Guardar sube al pie fijo. */}
          {!soft && !isEditMode && <RecurrencePicker value={recurrence} onChange={setRecurrence} />}
        </ScrollView>

        {/* Guardar arriba y la barra en la base de la píldora (T-281, PO 2026-11-21).
            Mismo anclaje en los dos skins (PO 2026-11-21). */}
        <View style={styles.pieAero}>{pie}</View>
        <View style={{ paddingBottom: base }}>
          {soft ? (
            <BarraDeHerramientas
              date={date}
              onOpenDate={() => setHoja('fecha')}
              recurrence={recurrence}
              onOpenRecurrence={() => setHoja('repetir')}
              showRecurrence={!isEditMode}
              receiptUri={receiptUri}
              onReceiptChange={setReceiptUri}
              note={note}
              onOpenNote={() => setHoja('nota')}
              anclaFecha={anclaFecha}
              anclaRepetir={anclaRepetir}
            />
          ) : (
            <BarraUtilidades
              receiptUri={receiptUri}
              onReceiptChange={setReceiptUri}
              note={note}
              onOpenNote={() => setHoja('nota')}
              isIncome={isIncome}
              isEditMode={isEditMode}
              groupName={group?.name ?? t('expense.no_group_short')}
              onOpenGroup={() => setHoja('grupo')}
              date={date}
              onOpenDate={() => setHoja('fecha')}
            />
          )}
        </View>
      </KeyboardAvoidingView>

      <HojasDeGasto
        abierta={hoja}
        onClose={() => setHoja(null)}
        isEditMode={isEditMode}
        groups={groups}
        groupId={groupId}
        onGroupChange={handleGroupChange}
        members={elegibles}
        payerId={payerId}
        onPayerChange={setPayerId}
        date={date}
        onDateChange={setDate}
        anclaFecha={anclaFecha}
        soloMesCorriente={!hasGroup}
        note={note}
        onNoteChange={setNote}
      />
      {soft && (
        <HojasSplitwise
          abierta={hoja}
          onClose={() => setHoja(null)}
          members={elegibles}
          payerId={payerId}
          onPayerChange={setPayerId}
          multiPayer={multiPayer}
          payers={payers}
          amount={amount}
          currency={currency}
          onPayersChange={setPayers}
          onTogglePayerMode={togglePayerMode}
          reparto={reparto}
          recurrence={recurrence}
          onRecurrenceChange={setRecurrence}
          anclaRepetir={anclaRepetir}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  pieAero: { paddingBottom: Spacing[3] },
  /**
   * El aire ENTRE bloques lo pone el contenedor, una sola vez, con `gap`: los
   * bloques aparecen o no según haya grupo, sea edición o el plan, y una suma
   * de márgenes por bloque no garantiza el mismo ritmo. Sin padding lateral:
   * las bandas de grupo/reparto van borde a borde con el aire adentro de cada
   * fila; las tarjetas (héroe, descripción) ponen su `marginHorizontal`.
   * `flexGrow: 1` es lo que deja a Guardar irse al fondo (`marginTop: 'auto'`).
   */
  scroll: { paddingTop: Spacing[3], paddingBottom: Spacing[4], gap: Spacing[3], flexGrow: 1 },
});
