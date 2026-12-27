import React, { useState } from 'react';
import { TabHeader } from '@/src/components/TabHeader';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useHeaderColapsable } from '@/src/hooks/useHeaderColapsable';
import { useRellenoBarraPestanas } from '@/src/hooks/useRellenoBarraPestanas';
import { router } from 'expo-router';

import { Spacing } from '@/src/constants/spacing';
import { useSkinTokens } from '@/src/skins/useSkin';
import { Panel } from '@/src/components/skin/Panel';
import { useFabSkinStyle } from '@/src/components/skin/useFabSkinStyle';
import { Fab, FabRow, FAB_BOTTOM_GAP, FAB_HEIGHT } from '@/src/components/Fab';
import { SplitStat, StatLead } from '@/src/components/Band';
import { BudgetSheet } from '@/src/components/BudgetSheet';
import { SaldoNeto } from '@/src/components/SaldoNeto';
import { useHeaderPadding, useLimiteContenido } from '@/src/components/CollapsibleHeader';
import { usePersonalStore, toMonthKey } from '@/src/store/personalStore';
import { useTranslation } from 'react-i18next';
import { UnconvertedNotice } from '@/src/components/UnconvertedNotice';
import { capitalizar } from '@/src/utils/capitalizar';

import { usePersonalDebtsAndGroups } from '@/src/screens/personal/hooks/usePersonalDebtsAndGroups';
import { usePersonalMonthTotals } from '@/src/screens/personal/hooks/usePersonalMonthTotals';
import { useMonthRollover } from '@/src/screens/personal/hooks/useMonthRollover';
import { useBudgetSummary } from '@/src/screens/personal/hooks/useBudgetSummary';
import { useMovimientosPersonales } from '@/src/screens/personal/hooks/useMovimientosPersonales';
import { useRemoveEntry } from '@/src/screens/personal/hooks/useRemoveEntry';
import { NavegadorDeMes } from '@/src/components/NavegadorDeMes';
import { PersonalBudgetMeter } from '@/src/screens/personal/components/PersonalBudgetMeter';
import { MovimientosHeader } from '@/src/screens/personal/components/MovimientosHeader';
import { MovimientosList } from '@/src/screens/personal/components/MovimientosList';
import { MAX_MOVIMIENTOS_PERSONAL } from '@/src/screens/personal/utils/limitarMovimientos';
import { rutaVerTodos } from '@/src/screens/personal/utils/rutaVerTodos';
import { FilaRecurrentes } from '@/src/screens/recurrentes/components/FilaRecurrentes';
import { useContadorDeRenders } from '@/src/hooks/useContadorDeRenders';
import { useFormatos } from '@/src/hooks/useFormatos';
import { usePantallaEnFoco } from '@/src/hooks/usePantallaEnFoco';

export default function PersonalScreen() {
  const { formatMoney, monthLabel } = useFormatos();
  const skin = useSkinTokens();
  // T-121: sin aire entre el header y el bloque de deuda migrado (mismo
  // criterio que tenía Inicio, T-130).
  const headerPad = useHeaderPadding(0);
  const limiteContenido = useLimiteContenido();
  const { t } = useTranslation();
  const c = skin.colors;
  const fabPrimario = useFabSkinStyle('primary');
  const fabSecundario = useFabSkinStyle('secondary');

  const today = toMonthKey(Date.now());
  const [activeMonth, setActiveMonth] = useState(today);
  const [showBudgetSheet, setShowBudgetSheet] = useState(false);
  const [avisoVisto, setAvisoVisto] = useState(false);
  const enFoco = usePantallaEnFoco();
  const atCurrentMonth = activeMonth >= today;

  /** Scroll del header colapsable. */
  const { scrollHandler, progress, contenidoMinimo, alMedirScroll } = useHeaderColapsable();
  // Aero: la barra flota sobre el contenido; su alto queda libre abajo (T-227).
  const barra = useRellenoBarraPestanas();

  const { cur, monthEntries, entriesOrdenadas, totalIncome, totalExpense, totalGroup,
    totalSpent, positiveCarryover, pendientes, pendientesAFavor, pendiente,
    cargandoCotizaciones } = usePersonalMonthTotals(activeMonth);
  const { currentUser, owedToMe, youOwe, misGrupos, sinConvertirAFavor, sinConvertirEnContra,
    deudasPendientes, meDebenPendiente } = usePersonalDebtsAndGroups();
  const movimientos = useMovimientosPersonales();
  useMonthRollover(usePersonalStore(s => s.lastSeenMonth), movimientos);
  const { budget, effectiveBudget, remaining, pct, hasBudget, owedInBudget, budgetUnavailable,
    budgetPending, disponibleTrasSaldar, disponiblePendiente, trasSaldarPendiente } = useBudgetSummary({
    totalIncome, positiveCarryover, totalSpent, owedToMe, youOwe,
    esMesActual: activeMonth === today,
    pendiente: { ...pendiente, meDeben: meDebenPendiente, deudas: deudasPendientes },
  });
  const presupuestoSinConvertir = budgetUnavailable && !budgetPending
    ? [{ currency: budget.currency, minor: budget.monthlyAmount }] : [];
  const aFavorSinConvertir = [...pendientesAFavor, ...(deudasPendientes ? [] : sinConvertirAFavor)];
  const enContraSinConvertir = deudasPendientes ? [] : sinConvertirEnContra;
  const hayAviso = !cargandoCotizaciones && pendientes.length + aFavorSinConvertir.length
    + enContraSinConvertir.length + presupuestoSinConvertir.length > 0;
  const handleRemove = useRemoveEntry();

  useContadorDeRenders('Inicio', {
    activeMonth, entriesCount: monthEntries.length, misGruposCount: misGrupos.length, owedToMe, youOwe,
  });

  // capitalizar (PO 2026-09-22): el nombre se guarda tal como se tipeó — si
  // alguien lo escribió en minúscula, el saludo lo mostraba así. La UI es
  // quien prolija la primera letra, sin tocar el dato guardado.
  const firstName = capitalizar(currentUser?.name?.split(' ')[0] ?? 'vos');

  const calculando = t('fx.calculating');
  const espera = (p: boolean) => ({ pending: p, pendingLabel: calculando });
  const ingresoStat = {
    ...espera(pendiente.ingreso),
    label: t('personal.summary_income'),
    value: `+${formatMoney(totalIncome, cur)}`,
    color: c.semantic.positive,
  };
  // PO 2026-11-06: Grupos y Gasto en grupos llevan a la pestaña Grupos.
  const irAVerTodos = () => router.push(rutaVerTodos(activeMonth) as never);
  const irAGrupos = () => router.navigate('/(tabs)/groups' as never);
  const gruposStat = { label: t('tabs.groups'), value: String(misGrupos.length), onPress: irAGrupos };
  const personalStat = { ...espera(pendiente.personal), label: t('personal.summary_personal'), value: formatMoney(totalExpense, cur) };
  const gruposGastoStat = { ...espera(pendiente.grupos), label: t('personal.summary_groups'), value: formatMoney(totalGroup, cur), onPress: irAGrupos };

  // Sin 'bottom': la tab bar ya reserva el inset del sistema (_layout.tsx); contarlo acá dejaba una franja muerta entre el contenido y la barra.
  return (
    <SafeAreaView edges={[]} style={[styles.safe, { backgroundColor: c.bg }]}>
      <Animated.ScrollView
        style={limiteContenido}
        onLayout={alMedirScroll}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={scrollHandler}
        // paddingBottom 140→24 (PO 2026-09-22) se pasó de largo: con pocos
        // movimientos en el mes el FAB ("Ingreso"/"Gasto") queda flotando
        // FIJO sobre la última fila real (no sobre aire de sobra) y la tapa
        // sin forma de scrollear para destaparla — se vio en el emulador con
        // sólo 4 movimientos. El mínimo tiene que cubrir lo que el FAB ocupa
        // (separación + alto) más un respiro; sigue siendo bastante menos que
        // el 140 original para que, con listas largas, el final del scroll
        // llegue cerca de la tab bar en vez de dejar un hueco de sobra.
        // flexGrow (PO 2026-09-22): a diferencia de Grupos/Amigos/Actividad, a
        // Personal le faltaba esto — sin él, con pocos movimientos, el
        // contenido no se estira hasta el borde inferior y queda un hueco de
        // fondo desnudo antes de la tab bar (confirmado en el Motorola físico).
        contentContainerStyle={[
          { paddingTop: headerPad, paddingBottom: FAB_BOTTOM_GAP + FAB_HEIGHT + Spacing[3] + barra, flexGrow: 1 },
          contenidoMinimo,
        ]}
        // PO 2026-09-20: el encabezado de "Movimientos" queda pegado arriba
        // del scroll mientras la lista pasa por debajo — 3 hijos directos
        // fijos (todo lo de arriba / el encabezado sticky / la lista), así
        // el índice no se rompe si algo cambia adentro del bloque de arriba.
        // Con el Aero (header transparente) se mantiene: sin sticky el scroll
        // de esta pantalla dejaba de responder en Android (visto 2026-09-26).
        stickyHeaderIndices={[1]}
      >
        <View>
          {/* T-121: migrado de Inicio — reusa owedToMe/youOwe, ya derivados
              de useDirectedDebts (no se duplica el cálculo). PO 2026-11-06
              (opción A): el neto grande, Te deben / Debés como desglose. */}
          <SaldoNeto
            noTop owedToYou={owedToMe} youOwe={youOwe} code={cur}
            pending={deudasPendientes} pendingLabel={t('fx.calculating')}
          />

          <NavegadorDeMes
            activeMonth={activeMonth}
            atCurrentMonth={atCurrentMonth}
            onChangeMonth={setActiveMonth}
          />

          <Panel nivel="e2" halo>
            <PersonalBudgetMeter
              hasBudget={hasBudget}
              totalSpent={totalSpent}
              remaining={remaining}
              pct={pct}
              effectiveBudget={effectiveBudget}
              cur={cur}
              gastadoPendiente={pendiente.gastado}
              disponiblePendiente={disponiblePendiente}
              owedInBudget={owedInBudget}
              sinCotizacion={budgetUnavailable && !budgetPending ? formatMoney(budget.monthlyAmount, budget.currency) : undefined}
              onOpenBudgetSheet={() => setShowBudgetSheet(true)}
            />
          </Panel>

          {/* El ingreso a lo ancho y los dos gastos abajo (PO 2026-09-02). En una
              sola fila de tres, un ingreso y dos gastos se leen como comparables
              entre sí, y no lo son: los de abajo salen del de arriba. Al lado
              del ingreso, cantidad de grupos (PO 2026-09-20, reemplaza la fila
              "Grupos · Balance" — mismo `misGrupos` ya derivado arriba). */}
          {/* Con el Aero, `StatLead` se dibuja como tarjetas sueltas (PO 2026-09-26). */}
          <StatLead
            sunken
            noTop
            lead={ingresoStat}
            leadRight={gruposStat}
            items={[personalStat, gruposGastoStat]}
          />

          {/* Deuda direccional: banda propia, nunca mezclada con lo gastado
              (ADR-006). "Te deben"/"Debés" ya se muestran arriba del todo —
              acá NO se repiten, sólo el número que ese bloque no tiene: cuánto
              queda disponible DESPUÉS de saldar TODO. Sin `youOwe` no hay nada
              propio que saldar y por lo tanto nada nuevo que agregar acá. */}
          {disponibleTrasSaldar !== null && (
            <SplitStat
              noTop
              items={[{
                ...espera(trasSaldarPendiente),
                label: t('personal.available_after_debts'),
                // formatMoney() siempre devuelve el valor absoluto (T-137): el
                // signo hay que ponerlo a mano, si no un negativo se mostraba
                // en rojo pero SIN el "-" — se leía positivo a simple vista.
                value: `${disponibleTrasSaldar < 0 ? '-' : ''}${formatMoney(disponibleTrasSaldar, cur)}`,
                // Rojo cuando saldar todo te deja en negativo: es justamente
                // el caso en el que el número importa.
                color: disponibleTrasSaldar >= 0 ? c.semantic.positive : c.semantic.negative,
              }]}
            />
          )}

          <FilaRecurrentes />

          {hayAviso && (
            <UnconvertedNotice
              visible={!avisoVisto && enFoco}
              display={cur}
              unconverted={pendientes}
              owed={aFavorSinConvertir}
              owing={enContraSinConvertir}
              budget={presupuestoSinConvertir}
              onClose={() => setAvisoVisto(true)}
            />
          )}
        </View>

        <MovimientosHeader count={monthEntries.length} />

        <MovimientosList
          entries={entriesOrdenadas}
          monthLabelText={monthLabel(activeMonth)}
          onRemove={handleRemove}
          limite={MAX_MOVIMIENTOS_PERSONAL}
          onVerTodos={irAVerTodos}
        />
      </Animated.ScrollView>

      <TabHeader
        title={t('dashboard.title')}
        subtitle={t('dashboard.greeting', { name: firstName })}
        progress={progress}
      />

      <FabRow>
        {/* T-137: es un BOTÓN (acción), no un monto — va con el color de marca,
            no con `semantic.positive`, aunque lo que agregue sea dinero a
            favor. El verde queda reservado a mostrar montos ya calculados. */}
        <Fab
          variant="secondary"
          onPress={() => router.push({ pathname: '/expense/new', params: { allowIncome: '1', kind: 'income' } } as any)}
          icon="trending-up-outline"
          label={t('personal.fab_income')}
          backgroundColor={c.brand.primarySoft}
          borderColor={c.hair}
          iconColor={c.brand.primary}
          textColor={c.brand.primary}
          style={fabSecundario}
        />
        <Fab
          onPress={() => router.push({ pathname: '/expense/new', params: { allowIncome: '1' } } as any)}
          icon="add"
          label={t('personal.fab_expense')}
          backgroundColor={c.brand.primary}
          style={fabPrimario}
        />
      </FabRow>

      <BudgetSheet visible={showBudgetSheet} onClose={() => setShowBudgetSheet(false)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
});
