import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Dimensions } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { NavigationProp, ParamListBase, useNavigation } from '@react-navigation/native';
import { useEnergy } from '../context/EnergyContext';
import { useTheme, useThemedStyles, ThemeColors } from '../context/ThemeContext';
import { LineChart } from 'react-native-chart-kit';
import {
  generateTrendData, formatEnergy, formatCost, calculateEnergyConsumptions, getTopConsumers,
} from '../utils/energy';
import { addDayKey, dailySeries, dayKey } from '../utils/analytics';
import {
  appliancesInScope, isHomeScope, normalizeScope, scopeLabel, scopeRecords, sortRooms, spaceBreakdown,
} from '../utils/spaces';
import { roomDisplayNames, totalsForScope } from '../utils/spaceInsights';
import { format } from 'date-fns';
import { Typography, Spacing, Radius, Shadows } from '../theme';
import AccessibleTouchable from '../components/AccessibleTouchable';
import EmptyState from '../components/EmptyState';
import FocusAwareStatusBar from '../components/FocusAwareStatusBar';
import ScopePicker from '../components/ScopePicker';
import BasisPill, { basisOf } from '../components/BasisPill';
import { Card, Sparkline } from '../components/ui';

const W = Dimensions.get('window').width;
type Period = 'daily' | 'weekly' | 'monthly' | 'yearly';

const PERIODS: { key: Period; short: string; label: string; days: number }[] = [
  { key: 'daily', short: '7D', label: 'Last 7 days', days: 7 },
  { key: 'weekly', short: '4W', label: 'Last 4 weeks', days: 28 },
  { key: 'monthly', short: '3M', label: 'Last 3 months', days: 90 },
  { key: 'yearly', short: '1Y', label: 'Last 1 year', days: 365 },
];

const MEDALS = ['🥇', '🥈', '🥉'];
const RANKS = ['Highest', 'Second highest', 'Third highest'];

/** chart-kit asks for rgba() strings so it can vary the opacity of a series. */
const toRgba = (hex: string, opacity: number) => {
  const channel = (start: number) => parseInt(hex.slice(start, start + 2), 16);
  return `rgba(${channel(1)}, ${channel(3)}, ${channel(5)}, ${opacity})`;
};

const average = (values: number[]) =>
  values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

const TrendsScreen = () => {
  const { usageRecords, dashboardData, settings, appliances, rooms, floors, insightScope } = useEnergy(
    'usageRecords',
    'dashboardData',
    'settings',
    'appliances',
    'rooms',
    'floors',
    'insightScope',
  );
  const { colors } = useTheme();
  const s = useThemedStyles(createStyles);
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const [period, setPeriod] = useState<Period>('weekly');
  const { electricityRate, currency } = settings;

  const activePeriod = PERIODS.find((item) => item.key === period) ?? PERIODS[1];
  const days = activePeriod.days;

  // The room or floor picked in the scope row (shared with Dashboard, Reports, Progress, Tips, Impact)
  const scope = useMemo(() => normalizeScope(insightScope, rooms, floors), [insightScope, rooms, floors]);
  const scoped = !isHomeScope(scope);
  const scopeName = scopeLabel(scope, rooms, floors);
  const todayKey = dayKey(new Date());
  const spaceContext = useMemo(() => ({ appliances, rooms, floors, settings }), [appliances, rooms, floors, settings]);
  // Home scope returns usageRecords itself, so the whole-home view is unchanged
  const scopedRecords = useMemo(
    () => scopeRecords(usageRecords, scope, spaceContext),
    [usageRecords, scope, spaceContext],
  );

  const trend = useMemo(
    () => generateTrendData(scopedRecords, days, electricityRate),
    [scopedRecords, days, electricityRate],
  );

  // Rooms and floors over the same days: the basis of the scope's numbers and the room comparison
  const breakdown = useMemo(() => {
    if (rooms.length === 0 && floors.length === 0) return null;
    return spaceBreakdown(usageRecords, { from: addDayKey(todayKey, -(days - 1)), to: todayKey, ...spaceContext });
  }, [rooms.length, floors.length, usageRecords, todayKey, days, spaceContext]);
  const scopeTotals = useMemo(() => (breakdown ? totalsForScope(breakdown, scope) : null), [breakdown, scope]);

  const roomComparison = useMemo(() => {
    if (scoped || !breakdown || rooms.length === 0) return [];
    const names = roomDisplayNames(rooms, floors);
    return sortRooms(rooms, floors).map((room) => {
      const series = dailySeries(scopeRecords(usageRecords, { kind: 'room', roomId: room.id }, spaceContext), days, todayKey);
      const row = breakdown.rooms.find((item) => item.id === room.id);
      return {
        id: room.id,
        name: names.get(room.id) ?? room.name,
        values: series.map((point) => point.kWh),
        kWh: row?.kWh ?? 0,
        share: row?.share ?? 0,
        basis: row ? basisOf(row) : 'none' as const,
      };
    });
  }, [scoped, breakdown, rooms, floors, usageRecords, spaceContext, days, todayKey]);

  // Top consumers of the scope (profile estimate, like the whole-home list)
  const topConsumers = useMemo(() => {
    if (!scoped) return dashboardData?.topConsumers ?? [];
    const inScope = appliancesInScope(scope, appliances, rooms);
    return getTopConsumers(calculateEnergyConsumptions(inScope, electricityRate, settings.co2Factor), 3);
  }, [scoped, dashboardData, scope, appliances, rooms, electricityRate, settings.co2Factor]);

  const chartData = useMemo(() => ({
    labels: trend.map((d, i) => {
      if (period === 'daily') return format(new Date(d.date), 'dd');
      if (period === 'weekly') return i % 7 === 0 ? format(new Date(d.date), 'MMM dd') : '';
      if (period === 'monthly') return i % 30 === 0 ? format(new Date(d.date), 'MMM') : '';
      return i % 60 === 0 ? format(new Date(d.date), 'MMM') : '';
    }),
    datasets: [{ data: trend.map((d) => d.consumption || 0.01) }],
  }), [trend, period]);

  const stats = useMemo(() => {
    const consumption = trend.map((d) => d.consumption);
    const curAvg = average(consumption.slice(-Math.floor(days / 2)));
    const prevAvg = average(consumption.slice(0, Math.floor(days / 2)));
    return {
      avg: average(consumption),
      avgCost: average(trend.map((d) => d.cost)),
      avgCO2: average(trend.map((d) => d.co2)),
      prevAvg,
      pctChange: prevAvg > 0 ? ((curAvg - prevAvg) / prevAvg) * 100 : 0,
      improved: curAvg < prevAvg,
      min: consumption.length > 0 ? Math.min(...consumption) : 0,
      max: consumption.length > 0 ? Math.max(...consumption) : 0,
      daysWithUsage: consumption.filter((value) => value > 0).length,
    };
  }, [trend, days]);

  const chartConfig = useMemo(() => ({
    backgroundColor: colors.card,
    backgroundGradientFrom: colors.card,
    backgroundGradientTo: colors.card,
    decimalPlaces: 1,
    color: (opacity = 1) => toRgba(colors.primary, opacity),
    labelColor: () => colors.textSecondary,
    propsForDots: { r: '3', strokeWidth: '1', stroke: colors.primary },
    propsForBackgroundLines: { strokeDasharray: '', stroke: colors.borderLight },
  }), [colors]);

  // Logging happens in the daily log, where the user confirms how long each device ran
  const handleLogUsage = useCallback(() => {
    navigation.navigate('Track', { screen: 'DailyLog', initial: false });
  }, [navigation]);

  const openAddAppliance = useCallback(() => {
    navigation.navigate('Track', { screen: 'AddAppliance', initial: false });
  }, [navigation]);

  const openRoom = useCallback((roomId: string) => {
    navigation.navigate('Track', { screen: 'RoomDetail', params: { roomId }, initial: false });
  }, [navigation]);

  if (!dashboardData) {
    return (
      <>
        <FocusAwareStatusBar variant="surface" />
        <EmptyState
          icon="📈"
          title="No Trend Data"
          body="Add appliances and track usage to see how your consumption changes over time."
          primaryAction={{
            label: 'Add an appliance',
            hint: 'Opens the Track tab to register a new appliance',
            onPress: openAddAppliance,
          }}
        />
      </>
    );
  }

  const hasRecords = usageRecords.length > 0;
  const { avg, avgCost, avgCO2, prevAvg, pctChange, improved } = stats;
  const pctText = `${Math.abs(pctChange).toFixed(1)}%`;
  const chartSummary =
    `Line chart of daily consumption${scoped ? ` in ${scopeName}` : ''} over the ${activePeriod.label.toLowerCase()}, ` +
    `from ${formatEnergy(stats.min)} to ${formatEnergy(stats.max)} per day, ` +
    `with usage on ${stats.daysWithUsage} of ${trend.length} days.`;

  return (
    <ScrollView style={s.screen} showsVerticalScrollIndicator={false}>
      <FocusAwareStatusBar variant="hero" />
      <LinearGradient colors={colors.heroGradient} style={s.header}>
        <Text style={s.headerLabel}>ENERGY TRENDS</Text>
        <Text style={s.headerTitle} accessibilityRole="header">Usage Patterns</Text>
        {scoped ? <Text style={s.headerSub}>{scopeName}</Text> : null}
      </LinearGradient>

      {/* Whole home / floor / room (renders nothing for a home without rooms) */}
      <ScopePicker bound style={s.scopeRow} />

      {/* Period selector */}
      <View style={s.pillRow} accessibilityRole="tablist" accessibilityLabel="Trend period">
        {PERIODS.map((item) => {
          const selected = period === item.key;
          return (
            <AccessibleTouchable
              key={item.key}
              role="tab"
              label={item.label}
              accessibilityState={{ selected }}
              style={[s.pill, selected && s.pillActive]}
              onPress={() => setPeriod(item.key)}
            >
              <Text style={[s.pillTxt, selected && s.pillTxtActive]}>{item.short}</Text>
            </AccessibleTouchable>
          );
        })}
      </View>

      {!hasRecords ? (
        <EmptyState
          variant="inline"
          icon="📊"
          title="No Usage Data Yet"
          body="Start logging daily energy usage to see trends here."
          primaryAction={{
            label: 'Log today’s usage',
            hint: 'Saves today’s estimated usage from your appliances',
            onPress: handleLogUsage,
          }}
          style={s.noDataCard}
        />
      ) : (
        <>
          {/* Comparison */}
          <View style={s.pad}>
            <View
              style={[s.compareCard, improved ? s.compareGood : s.compareBad]}
              accessible
              accessibilityLabel={`${pctText} ${improved ? 'decrease' : 'increase'} in average daily use versus the previous period`}
            >
              <Text style={[s.compareNum, !improved && s.compareNumBad]}>{pctText}</Text>
              <Text style={s.compareLbl}>{improved ? 'decrease' : 'increase'} vs previous period</Text>
            </View>
          </View>

          {/* Where the scope's numbers come from */}
          {scopeTotals ? (
            <View style={[s.pad, s.basisRow]}>
              <Text style={s.basisText} numberOfLines={1}>
                {scopeName} · {activePeriod.label.toLowerCase()}
              </Text>
              <BasisPill basis={basisOf(scopeTotals)} />
            </View>
          ) : null}
          {scopeTotals?.inferred ? (
            <Text style={[s.pad, s.inferredNote]}>Older days use the room from today's layout.</Text>
          ) : null}

          {/* Chart */}
          <View style={s.pad}>
            <View style={s.chartCard} accessible accessibilityRole="image" accessibilityLabel={chartSummary}>
              <LineChart
                data={chartData}
                width={W - 60}
                height={200}
                chartConfig={chartConfig}
                bezier
                style={s.chart}
              />
            </View>
          </View>

          {/* Averages */}
          <View style={s.avgRow}>
            {[
              { l: 'Energy/day', a11y: 'Average energy per day', v: formatEnergy(avg) },
              { l: 'Cost/day', a11y: 'Average cost per day', v: formatCost(avgCost, currency) },
              { l: 'CO₂/day', a11y: 'Average CO₂ per day', v: `${avgCO2.toFixed(1)} kg` },
            ].map((a) => (
              <View key={a.l} style={s.avgCard} accessible accessibilityLabel={`${a.a11y}: ${a.v}`}>
                <Text style={s.avgVal}>{a.v}</Text>
                <Text style={s.avgLbl}>{a.l}</Text>
              </View>
            ))}
          </View>

          <View style={s.pad}>
            <View style={s.insightCard}>
              <Text style={s.insightTitle} accessibilityRole="header">What to do next</Text>
              <Text style={s.insightText}>
                {prevAvg === 0
                  ? 'Keep logging daily usage to unlock a period-over-period comparison.'
                  : improved
                    ? `Your recent average is ${pctText} lower. Keep the habits that created this reduction.`
                    : `Your recent average is ${pctText} higher. Review your top consumer and try a focused usage reduction.`}
              </Text>
            </View>
          </View>
        </>
      )}

      {/* Rooms compared (whole home only) */}
      {hasRecords && roomComparison.length > 0 ? (
        <View style={s.pad}>
          <Card title="Rooms compared" subtitle={`${activePeriod.label} · tap a room for details`} icon="floor-plan">
            {roomComparison.map((room) => (
              <AccessibleTouchable
                key={room.id}
                label={`${room.name}: ${formatEnergy(room.kWh)}, ${Math.round(room.share * 100)}% of the home over the ${activePeriod.label.toLowerCase()}`}
                hint="Opens this room"
                style={s.roomRow}
                onPress={() => openRoom(room.id)}
              >
                <View style={s.roomInfo}>
                  <Text style={s.roomName} numberOfLines={1}>{room.name}</Text>
                  <Text style={s.roomMeta}>{formatEnergy(room.kWh)} · {Math.round(room.share * 100)}%</Text>
                </View>
                <Sparkline values={room.values} width={84} height={28} color={colors.primary} />
                <BasisPill basis={room.basis} style={s.roomBasis} />
              </AccessibleTouchable>
            ))}
          </Card>
        </View>
      ) : null}

      {/* Top consumers */}
      <View style={[s.pad, s.topConsumersSection]}>
        <Text style={s.sectionTitle} accessibilityRole="header">
          {scoped ? `Top Consumers in ${scopeName}` : 'Top Consumers'}
        </Text>
        {scoped && topConsumers.length === 0 ? (
          <Text style={s.emptyLine}>No appliances in {scopeName} yet.</Text>
        ) : null}
        {topConsumers.slice(0, 3).map((c, i) => (
          <View
            key={c.applianceId}
            style={s.consumerRow}
            accessible
            accessibilityLabel={`${RANKS[i]}: ${c.applianceName}, ${formatEnergy(c.monthlyConsumption)} per month estimated, ${c.percentage.toFixed(0)}% of ${scoped ? scopeName : 'total'}`}
          >
            <Text style={s.medal}>{MEDALS[i]}</Text>
            <View style={s.consumerInfo}>
              <Text style={s.consumerName}>{c.applianceName}</Text>
              <Text style={s.consumerVal}>{formatEnergy(c.monthlyConsumption)}/mo · estimate</Text>
            </View>
            <View style={s.pctBadge}>
              <Text style={s.pctTxt}>{c.percentage.toFixed(0)}%</Text>
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
  );
};

const createStyles = (c: ThemeColors) => {
  // Neon primary is too faint as text on light surfaces; use the deeper green there

  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    header: { paddingTop: 54, paddingBottom: 28, paddingHorizontal: Spacing.page, alignItems: 'center' },
    headerLabel: { ...Typography.overline, color: c.primary, marginBottom: 4 },
    headerTitle: { ...Typography.displaySmall, color: c.textOnDark },
    headerSub: { ...Typography.bodyMedium, color: c.textOnDarkSub, marginTop: 4 },
    scopeRow: { marginTop: 16 },
    basisRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    basisText: { ...Typography.labelSmall, color: c.textSecondary, flex: 1 },
    inferredNote: { ...Typography.bodySmall, color: c.textMuted, fontStyle: 'italic', marginTop: 6 },
    roomRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: c.divider },
    roomInfo: { flex: 1 },
    roomName: { ...Typography.label, color: c.text },
    roomMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 1 },
    roomBasis: { minWidth: 0 },
    emptyLine: { ...Typography.bodySmall, color: c.textSecondary, marginBottom: 8 },
    pillRow: { flexDirection: 'row', paddingHorizontal: Spacing.page, marginTop: 16, gap: 8 },
    pill: { flex: 1, paddingVertical: 10, borderRadius: Radius.pill, backgroundColor: c.card, alignItems: 'center', ...Shadows.sm },
    pillActive: { backgroundColor: c.primary },
    pillTxt: { ...Typography.label, color: c.textSecondary },
    pillTxtActive: { color: c.onPrimary },
    pad: { paddingHorizontal: Spacing.page, marginTop: 16 },
    topConsumersSection: { marginBottom: 30 },
    noDataCard: { margin: Spacing.page, backgroundColor: c.card, borderRadius: Radius.card, ...Shadows.md },
    compareCard: { borderRadius: Radius.card, padding: 20, alignItems: 'center', ...Shadows.sm },
    compareGood: { backgroundColor: c.successSoft },
    compareBad: { backgroundColor: c.dangerSoft },
    compareNum: { ...Typography.displayMedium, color: c.primaryText },
    compareNumBad: { color: c.dangerText },
    compareLbl: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 4 },
    chartCard: { backgroundColor: c.card, borderRadius: Radius.card, padding: Spacing.md, alignItems: 'center', ...Shadows.md },
    chart: { borderRadius: Radius.md },
    avgRow: { flexDirection: 'row', gap: 10, paddingHorizontal: Spacing.page, marginTop: 16 },
    avgCard: { flex: 1, backgroundColor: c.card, borderRadius: Radius.card, padding: 16, alignItems: 'center', ...Shadows.sm },
    avgVal: { ...Typography.statSmall, color: c.primaryText, textAlign: 'center' },
    avgLbl: { ...Typography.labelSmall, color: c.textMuted, marginTop: 4 },
    insightCard: { backgroundColor: c.primarySoft, borderRadius: Radius.card, padding: 16 },
    insightTitle: { ...Typography.h3, color: c.primaryText, marginBottom: 5 },
    insightText: { ...Typography.bodySmall, color: c.textSecondary, lineHeight: 18 },
    sectionTitle: { ...Typography.h2, color: c.text, marginBottom: 14 },
    consumerRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.card, borderRadius: Radius.md, padding: 14, marginBottom: 8, ...Shadows.sm },
    medal: { fontSize: 24, marginRight: 12 },
    consumerInfo: { flex: 1 },
    consumerName: { ...Typography.label, color: c.text },
    consumerVal: { ...Typography.bodySmall, color: c.textMuted, marginTop: 1 },
    pctBadge: { backgroundColor: c.primarySoft, borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 4 },
    pctTxt: { ...Typography.label, color: c.primaryText },
  });
};

export default TrendsScreen;
