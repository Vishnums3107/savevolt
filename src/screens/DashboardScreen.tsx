import React, { useCallback, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Dimensions,
  RefreshControl,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { PieChart, BarChart } from 'react-native-chart-kit';
import { useEnergy } from '../context/EnergyContext';
import { useTheme, useThemedStyles, ThemeColors } from '../context/ThemeContext';
import { formatEnergy, formatCost, formatCO2, co2ToTrees } from '../utils/energy';
import { dayKey } from '../utils/analytics';
import {
  appliancesInScope, isHomeScope, normalizeScope, roomProfile, scopeLabel, sortRooms, spaceBreakdown, UNASSIGNED,
} from '../utils/spaces';
import {
  breakdownShareRows, lastDays, profileShareRows, roomDisplayNames, scopeSummary, ShareRow,
} from '../utils/spaceInsights';
import { speakDashboardSummary } from '../utils/voice';
import { Typography, Spacing, Radius, Shadows } from '../theme';
import WeatherWidget from '../components/WeatherWidget';
import AccessibleTouchable from '../components/AccessibleTouchable';
import EmptyState from '../components/EmptyState';
import FocusAwareStatusBar from '../components/FocusAwareStatusBar';
import { SkeletonCard } from '../components/Skeleton';
import ScopePicker from '../components/ScopePicker';
import BasisPill, { basisOf } from '../components/BasisPill';
import { Button, Card, DonutChart } from '../components/ui';
import { Appliance } from '../types';

const W = Dimensions.get('window').width;
const CHART_WIDTH = W - Spacing.page * 2 - Spacing.lg * 2;
const REDUCTION_OPTIONS = [5, 10, 15, 20, 30];
/** Days the scoped hero and the "By room" card cover. */
const WINDOW_DAYS = 30;

/** '12%', or '<1%' for a sliver that would otherwise read as nothing. */
const sharePercent = (share: number) => (share > 0 && share < 0.01 ? '<1%' : `${Math.round(share * 100)}%`);

/** '#RRGGBB' → rgba(); chart-kit takes its colors as opacity functions. */
const withOpacity = (hex: string, opacity: number) => {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
};

const DashboardScreen = ({ navigation }: any) => {
  const {
    dashboardData, settings, loadDemoData, weatherData, isWeatherLoading, refreshWeatherData, appliances, households, activeHouseholdId, toggleAppliance, goals,
    rooms, floors, usageRecords, insightScope,
  } = useEnergy(
    'dashboardData', 'settings', 'loadDemoData', 'weatherData', 'isWeatherLoading', 'refreshWeatherData', 'appliances', 'households', 'activeHouseholdId', 'toggleAppliance', 'goals',
    'rooms', 'floors', 'usageRecords', 'insightScope',
  );
  const { colors } = useTheme();
  const s = useThemedStyles(createStyles);
  const [reductionPercent, setReductionPercent] = useState(20);
  const [refreshing, setRefreshing] = useState(false);

  // Hooks must run on every render, so everything is derived before the empty-state return
  const chartPalette = colors.chart;
  const categories = useMemo(() => dashboardData?.consumptionByCategory ?? [], [dashboardData]);
  const consumers = useMemo(() => dashboardData?.topConsumers ?? [], [dashboardData]);

  // The room or floor picked in the scope row (shared with Trends, Reports, Progress, Tips, Impact)
  const scope = useMemo(() => normalizeScope(insightScope, rooms, floors), [insightScope, rooms, floors]);
  const scoped = !isHomeScope(scope);
  const scopeName = scopeLabel(scope, rooms, floors);
  const todayKey = dayKey(new Date());
  const spaceContext = useMemo(() => ({ appliances, rooms, floors, settings }), [appliances, rooms, floors, settings]);
  const scopeAppliances = useMemo(() => appliancesInScope(scope, appliances, rooms), [scope, appliances, rooms]);
  const roomNames = useMemo(() => roomDisplayNames(rooms, floors), [rooms, floors]);

  // Scoped hero numbers: the scope's records over the last 30 days (or a typical month when none)
  const scopeNumbers = useMemo(() => {
    if (!scoped) return null;
    const { from, to } = lastDays(WINDOW_DAYS, todayKey);
    return scopeSummary(usageRecords, scope, spaceContext, from, to);
  }, [scoped, todayKey, usageRecords, scope, spaceContext]);

  // "By room": recorded days split by room, or the usual-hours profile before anything is recorded
  const byRoom = useMemo(() => {
    if (rooms.length === 0) return null;
    const { from, to } = lastDays(WINDOW_DAYS, todayKey);
    const breakdown = spaceBreakdown(usageRecords, { from, to, ...spaceContext });
    if (breakdown.home.days > 0) {
      return { fromProfile: false, total: breakdown.home.kWh, rows: breakdownShareRows(breakdown, roomNames) };
    }
    const profile = roomProfile(appliances, rooms, floors, settings);
    return { fromProfile: true, total: profile.home.monthlyKwh, rows: profileShareRows(profile, roomNames) };
  }, [rooms, floors, todayKey, usageRecords, spaceContext, roomNames, appliances, settings]);

  const roomColor = useCallback((row: ShareRow, index: number) => {
    if (row.kind === 'room') return chartPalette[index % chartPalette.length];
    if (row.kind === 'unexplained') return colors.warning;
    if (row.kind === 'removed') return colors.border;
    return colors.textMuted;
  }, [chartPalette, colors]);

  const roomSegments = useMemo(() => {
    if (!byRoom) return [];
    // DonutChart keys slices by label, so keep labels unique even for odd legacy names
    const seen = new Set<string>();
    return byRoom.rows.map((row, index) => {
      let label = row.name;
      for (let n = 2; seen.has(label); n += 1) label = `${row.name} (${n})`;
      seen.add(label);
      return { label, value: Math.max(row.kWh, 0), color: roomColor(row, index) };
    }).filter((segment) => segment.value > 0);
  }, [byRoom, roomColor]);

  const roomSummary = useMemo(() => {
    if (!byRoom) return '';
    const parts = byRoom.rows.map((row) => `${row.name} ${formatEnergy(row.kWh)}, ${sharePercent(row.share)}`);
    return `Donut chart of energy by room${byRoom.fromProfile ? ' for a typical month' : ' over the last 30 days'}. ${parts.join('; ')}.`;
  }, [byRoom]);

  // Switches grouped by room (lowest floor first, then Unassigned); one plain row without rooms
  const deviceGroups = useMemo((): { key: string; title: string | null; items: Appliance[] }[] => {
    if (rooms.length === 0 || scoped) return [{ key: 'all', title: null, items: scopeAppliances }];
    const known = new Set(rooms.map((room) => room.id));
    const groups = sortRooms(rooms, floors)
      .map((room) => ({
        key: `room-${room.id}`,
        title: roomNames.get(room.id) ?? room.name,
        items: appliances.filter((item) => item.roomId === room.id),
      }))
      .filter((group) => group.items.length > 0);
    const loose = appliances.filter((item) => !item.roomId || !known.has(item.roomId));
    if (loose.length > 0) groups.push({ key: UNASSIGNED, title: 'Unassigned', items: loose });
    return groups;
  }, [rooms, floors, scoped, scopeAppliances, roomNames, appliances]);

  const activeDeviceCount = useMemo(() => scopeAppliances.filter((item) => item.isActive).length, [scopeAppliances]);

  const primaryGoal = useMemo(() => {
    return goals?.find((g) => !g.isAchieved && (g as any).isActive !== false) || null;
  }, [goals]);

  const currentActiveWatts = useMemo(() => {
    return scopeAppliances
      .filter((item) => item.isActive)
      .reduce((sum, item) => sum + (item.powerRating * (item.quantity || 1)), 0);
  }, [scopeAppliances]);

  const currentCostPerHour = useMemo(() => {
    return (currentActiveWatts / 1000) * (settings.electricityRate || 0.15);
  }, [currentActiveWatts, settings.electricityRate]);

  const pieData = useMemo(() => categories.map((item, i) => ({
    name: item.category,
    // The absolute legend prints this value as-is, so keep it to one decimal
    consumption: Math.round(item.consumption * 10) / 10,
    color: chartPalette[i % chartPalette.length],
    legendFontColor: colors.textSecondary,
    legendFontSize: 11,
  })), [categories, chartPalette, colors.textSecondary]);

  const barData = useMemo(() => ({
    labels: consumers.map((item) => (item.applianceName.length > 8 ? item.applianceName.substring(0, 8) + '..' : item.applianceName)),
    datasets: [{ data: consumers.length > 0 ? consumers.map((item) => item.monthlyConsumption) : [0] }],
  }), [consumers]);

  const chartConfig = useMemo(() => ({
    backgroundColor: colors.card,
    backgroundGradientFrom: colors.card,
    backgroundGradientTo: colors.card,
    decimalPlaces: 1,
    // Also colors the values above the bars, so it follows the text color for contrast
    color: (opacity = 1) => withOpacity(colors.text, opacity),
    labelColor: () => colors.textSecondary,
    fillShadowGradientFrom: colors.primary,
    fillShadowGradientFromOpacity: 0.9,
    fillShadowGradientTo: colors.primary,
    fillShadowGradientToOpacity: 0.35,
    barPercentage: 0.6,
    propsForLabels: { fontSize: 10 },
    propsForBackgroundLines: { strokeDasharray: '', stroke: colors.borderLight },
  }), [colors]);

  // chart-kit renders SVG that screen readers can't read, so each chart gets a spoken summary
  const pieSummary = useMemo(() => {
    const parts = categories
      .filter((cat) => cat.consumption > 0)
      .sort((a, b) => b.consumption - a.consumption)
      .map((cat) => `${cat.category} ${formatEnergy(cat.consumption)}, ${Math.round(cat.percentage)} percent`);
    return `Pie chart of monthly energy use by category. ${parts.join('; ')}.`;
  }, [categories]);

  const barSummary = useMemo(() => {
    const parts = consumers.map((item) => `${item.applianceName} ${formatEnergy(item.monthlyConsumption)}`);
    return `Bar chart of monthly consumption for your top appliances. ${parts.join('; ')}.`;
  }, [consumers]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      // Also recalculates the dashboard once the new weather is in
      await refreshWeatherData();
    } catch (error) {
      console.warn('Dashboard refresh failed:', error);
    } finally {
      setRefreshing(false);
    }
  }, [refreshWeatherData]);

  const openEditor = useCallback((applianceId: string) => {
    navigation.navigate('Track', { screen: 'EditAppliance', params: { applianceId }, initial: false });
  }, [navigation]);

  const openRooms = useCallback(() => {
    navigation.navigate('Track', { screen: 'Rooms', initial: false });
  }, [navigation]);

  const openRoom = useCallback((roomId: string) => {
    navigation.navigate('Track', { screen: 'RoomDetail', params: { roomId }, initial: false });
  }, [navigation]);

  if (!dashboardData) {
    return (
      <>
        <FocusAwareStatusBar variant="surface" />
        <EmptyState
          icon="⚡"
          title={households.length > 1 ? `Welcome to ${households.find(home => home.id === activeHouseholdId)?.name ?? 'your home'}` : 'Welcome to SaveVolt'}
          body="Add your first appliance to see your monthly energy use, cost and CO₂ footprint — or load demo data to explore the dashboard."
          primaryAction={{
            label: 'Add an appliance',
            hint: 'Opens the screen to register a new appliance',
            onPress: () => navigation.navigate('Track', { screen: 'AddAppliance', initial: false }),
          }}
          secondaryAction={{
            label: 'Load demo data',
            hint: 'Fills the app with sample appliances and energy statistics',
            onPress: () => loadDemoData(),
          }}
        />
      </>
    );
  }

  const {
    totalEnergyConsumed, totalCost, totalCO2Saved,
    treesEquivalent, topConsumers, consumptionByCategory,
  } = dashboardData;
  // With a room or floor picked, the hero and the stats follow it; the charts below stay whole-home
  const heroEnergy = scopeNumbers ? scopeNumbers.kWh : totalEnergyConsumed;
  const heroCost = scopeNumbers ? scopeNumbers.cost : totalCost;
  const heroCo2 = scopeNumbers ? scopeNumbers.co2 : totalCO2Saved;
  const heroTrees = scopeNumbers ? co2ToTrees(scopeNumbers.co2) : treesEquivalent;
  const energyText = formatEnergy(heroEnergy);
  const costText = formatCost(heroCost, settings.currency);
  const co2Text = formatCO2(heroCo2);
  const treesText = heroTrees.toFixed(1);
  const heroTitle = !scopeNumbers
    ? 'Monthly overview'
    : `${scopeName} · ${scopeNumbers.fromProfile ? 'typical month' : 'last 30 days'}`;
  const heroCostLine = !scopeNumbers
    ? `${costText} estimated cost`
    : scopeNumbers.fromProfile
      ? `${costText} estimated cost · nothing recorded in the last 30 days`
      : `${costText} · ${scopeNumbers.recordedDays} of ${scopeNumbers.days} days recorded`;
  const homeOnly = scoped ? ' · whole home' : '';
  // Appliances exist but none draws power (all switched off or zero hours)
  const hasUsage = totalEnergyConsumed > 0;

  const renderDevice = (app: Appliance) => {
    const watts = app.powerRating * (app.quantity || 1);
    return (
      <AccessibleTouchable
        key={app.id}
        label={`${app.name}, ${watts} Watts, ${app.isActive ? 'currently on' : 'currently off'}`}
        hint="Toggles this device and recalculates live load"
        style={[s.quickDeviceCard, app.isActive ? s.quickDeviceCardActive : s.quickDeviceCardInactive]}
        onPress={() => toggleAppliance(app.id)}
      >
        <View style={s.quickDeviceTop}>
          <Text style={s.quickDeviceIcon}>
            {app.category === 'Cooling' ? '❄️' :
             app.category === 'Heating' ? '🔥' :
             app.category === 'Kitchen' ? '🍳' :
             app.category === 'Lighting' ? '💡' :
             app.category === 'Entertainment' ? '📺' :
             app.category === 'Laundry' ? '🧺' : '⚡'}
          </Text>
          <View style={[s.quickStatusDot, app.isActive ? s.statusDotOn : s.statusDotOff]} />
        </View>
        <Text style={s.quickDeviceName} numberOfLines={1}>{app.name}</Text>
        <Text style={s.quickDeviceWatts}>{watts} W</Text>
        <View style={[s.quickToggleBadge, app.isActive ? s.toggleBadgeOn : s.toggleBadgeOff]}>
          <Text style={[s.quickToggleText, app.isActive ? s.toggleTextOn : s.toggleTextOff]}>
            {app.isActive ? '● ON' : '○ OFF'}
          </Text>
        </View>
      </AccessibleTouchable>
    );
  };

  const stats = [
    { label: 'Energy', spoken: 'Energy', value: energyText, color: colors.primary },
    { label: 'Cost', spoken: 'Cost', value: costText, color: colors.warning },
    { label: 'CO₂', spoken: 'Carbon emissions', value: co2Text, color: colors.info },
    { label: 'Trees', spoken: 'Trees to offset', value: treesText, color: colors.success },
  ];

  return (
    <ScrollView
      style={s.screen}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.primary}
          colors={[colors.primary]}
          progressBackgroundColor={colors.card}
        />
      }
    >
      <FocusAwareStatusBar variant="hero" />

      {/* ── Hero Header ── */}
      <LinearGradient colors={colors.heroGradient} style={s.hero}>
        <AccessibleTouchable label="Switch home" onPress={() => navigation.navigate('Account', { screen: 'Households', initial: false })}>
          <Text style={s.heroSub}>{households.find(home => home.id === activeHouseholdId)?.name ?? 'My home'} · Manage homes</Text>
        </AccessibleTouchable>
        <Text style={s.heroLabel} accessibilityRole="header">{heroTitle}</Text>
        <View
          style={s.heroSummary}
          accessible
          accessibilityLabel={scopeNumbers
            ? `${heroTitle}: ${energyText}. ${heroCostLine}.`
            : `Energy used this month: ${energyText}. Estimated cost: ${costText}.`}
        >
          <Text style={s.heroValue}>{energyText}</Text>
          <Text style={s.heroSub}>{heroCostLine}</Text>
        </View>
        {scopeNumbers ? <BasisPill basis={basisOf(scopeNumbers.basis)} onDark style={s.heroBasis} /> : null}
        {scopeNumbers?.inferred ? (
          <Text style={s.heroNote}>Older days use the room from today's layout.</Text>
        ) : null}

        {/* Live Load Efficiency Aura Pill */}
        <View style={s.efficiencyBadge}>
          <View style={[
            s.efficiencyDot,
            currentActiveWatts === 0 ? s.dotIdle :
            currentActiveWatts <= 500 ? s.dotEco :
            currentActiveWatts <= 1500 ? s.dotNormal : s.dotHigh,
          ]} />
          <Text style={s.efficiencyText}>
            {currentActiveWatts === 0 ? '💤 Standby (0 W load)' :
             currentActiveWatts <= 500 ? '🌱 Eco Flow (< 500 W)' :
             currentActiveWatts <= 1500 ? '⚡ Balanced Load' : '🔥 Heavy Power Spike'}
          </Text>
        </View>

        {/* Glowing metric strip */}
        <View style={s.metricStrip}>
          <View style={s.metricPill} accessible accessibilityLabel={`Carbon emissions: ${co2Text}`}>
            <Text style={s.pillValue}>{co2Text}</Text>
            <Text style={s.pillLabel}>CO₂</Text>
          </View>
          <View style={s.metricDivider} />
          <View style={s.metricPill} accessible accessibilityLabel={`Trees to offset: ${treesText}`}>
            <Text style={s.pillValue}>{treesText}</Text>
            <Text style={s.pillLabel}>Trees Offset</Text>
          </View>
          <View style={s.metricDivider} />
          <View style={s.metricPill} accessible accessibilityLabel={`Active devices: ${activeDeviceCount}`}>
            <Text style={s.pillValue}>{activeDeviceCount}</Text>
            <Text style={s.pillLabel}>Active devices</Text>
          </View>
        </View>

        {settings.voiceEnabled && (
          <AccessibleTouchable
            label="Read summary aloud"
            hint="Speaks your monthly energy use, cost and carbon totals"
            style={s.voiceButton}
            onPress={() => {
              speakDashboardSummary(heroEnergy, heroCost, heroCo2, heroTrees);
            }}
          >
            <Text style={s.voiceButtonText}>🔊  Read summary aloud</Text>
          </AccessibleTouchable>
        )}

        {/* Whole home / floor / room (renders nothing for a home without rooms) */}
        <ScopePicker bound onDark style={s.heroScope} />
      </LinearGradient>

      {/* ── Quick Stats Row ── */}
      <View style={s.statsRow}>
        {stats.map((m) => (
          <View key={m.label} style={s.statCard} accessible accessibilityLabel={`${m.spoken}: ${m.value}`}>
            <View style={[s.statDot, { backgroundColor: m.color }]} />
            <Text style={s.statValue} numberOfLines={1} adjustsFontSizeToFit>{m.value}</Text>
            <Text style={s.statLabel}>{m.label}</Text>
          </View>
        ))}
      </View>

      {/* ── Live Power Strip ── */}
      <View style={s.livePowerBanner}>
        <View style={s.livePulseContainer}>
          <View style={s.livePulseDot} />
        </View>
        <View style={s.livePowerInfo}>
          <Text style={s.livePowerTitle}>
            Live Load: <Text style={s.livePowerHighlight}>{currentActiveWatts} W</Text>
          </Text>
          <Text style={s.livePowerSub}>
            ~{settings.currency}{currentCostPerHour.toFixed(2)}/hr · {activeDeviceCount} active devices
          </Text>
        </View>
        <AccessibleTouchable
          label="Open Smart Plugs & Hardware Control"
          style={s.liveAuditBtn}
          onPress={() => navigation.navigate('Track', { screen: 'SmartHome', initial: false })}
        >
          <Text style={s.liveAuditBtnText}>Plugs ›</Text>
        </AccessibleTouchable>
      </View>

      {/* ── Active Appliance Quick Controls ── */}
      {scopeAppliances.length > 0 && (
        <View style={s.quickDevicesSection}>
          <View style={s.sectionHeaderRow}>
            <Text style={s.quickSectionTitle}>LIVE APPLIANCE SWITCHES</Text>
            <Text style={s.quickDeviceHint}>Tap to toggle load</Text>
          </View>
          {deviceGroups.map((group) => (
            <View key={group.key} style={group.title ? s.quickDeviceGroup : undefined}>
              {group.title ? (
                <Text style={s.quickGroupTitle} accessibilityRole="header" numberOfLines={1}>{group.title}</Text>
              ) : null}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={s.quickDeviceList}
              >
                {group.items.map(renderDevice)}
              </ScrollView>
            </View>
          ))}
        </View>
      )}

      {/* ── Active Goal Progress Card ── */}
      {primaryGoal && (
        <View style={s.activeGoalCard}>
          <View style={s.goalHeaderRow}>
            <View style={s.goalHeaderLeft}>
              <Text style={s.goalTag}>ACTIVE TARGET</Text>
              <Text style={s.goalTitle} numberOfLines={1}>{primaryGoal.title || `${primaryGoal.type.toUpperCase()} GOAL`}</Text>
            </View>
            <AccessibleTouchable
              label="View all goals"
              onPress={() => navigation.navigate('Goals', { screen: 'GoalsList', initial: false })}
            >
              <Text style={s.goalViewAll}>Manage ›</Text>
            </AccessibleTouchable>
          </View>

          <View style={s.goalProgressTrack}>
            <View
              style={[
                s.goalProgressFill,
                {
                  width: `${Math.min(100, Math.round(((primaryGoal.currentValue || 0) / (primaryGoal.target || 1)) * 100))}%`,
                  backgroundColor: (primaryGoal.currentValue || 0) > (primaryGoal.target || 1) ? '#ef4444' : colors.primary,
                },
              ]}
            />
          </View>

          <View style={s.goalMetricsRow}>
            <Text style={s.goalMetricText}>
              Current: <Text style={s.goalMetricBold}>{primaryGoal.type === 'cost' ? `${settings.currency}${(primaryGoal.currentValue || 0).toFixed(2)}` : `${(primaryGoal.currentValue || 0).toFixed(1)} kWh`}</Text>
            </Text>
            <Text style={s.goalMetricText}>
              Target: <Text style={s.goalMetricBold}>{primaryGoal.type === 'cost' ? `${settings.currency}${primaryGoal.target.toFixed(2)}` : `${primaryGoal.target.toFixed(1)} kWh`}</Text>
            </Text>
          </View>
        </View>
      )}

      {/* ── By room (or a gentle way in for homes without rooms) ── */}
      {byRoom ? (
        <Card
          title="By room"
          subtitle={byRoom.fromProfile ? 'Typical month from usual hours' : 'Last 30 days · whole home'}
          icon="floor-plan"
          action={{ label: 'All rooms', onPress: openRooms, hint: 'Opens rooms and floors' }}
          style={s.roomCard}
        >
          {byRoom.rows.length === 0 ? (
            <Text style={s.roomEmpty}>
              Nothing used in your rooms yet. Move appliances into rooms to see where your energy goes.
            </Text>
          ) : (
            <>
              {roomSegments.length > 0 ? (
                <View style={s.donutWrap}>
                  <DonutChart segments={roomSegments} size={150} thickness={20} accessibilityLabel={roomSummary}>
                    <Text style={s.donutValue}>{formatEnergy(byRoom.total)}</Text>
                    <Text style={s.donutLabel}>{byRoom.fromProfile ? 'a month' : '30 days'}</Text>
                  </DonutChart>
                </View>
              ) : null}
              {byRoom.rows.map((row, index) => {
                const energy = row.kind === 'unexplained' && row.kWh < 0
                  ? `−${formatEnergy(-row.kWh)}`
                  : formatEnergy(row.kWh);
                const meta = row.kind === 'unexplained'
                  ? (row.kWh < 0 ? 'Your devices add up to more than the meter' : 'Meter use your devices do not account for')
                  : `${sharePercent(row.share)} · ${formatCost(row.cost, settings.currency)}`;
                const content = (
                  <>
                    <View style={[s.roomDot, { backgroundColor: roomColor(row, index) }]} />
                    <View style={s.roomInfo}>
                      <Text style={s.roomName} numberOfLines={1}>{row.name}</Text>
                      <Text style={s.roomMeta} numberOfLines={1}>{meta}</Text>
                    </View>
                    {row.basis ? <BasisPill basis={basisOf(row.basis)} style={s.roomBasis} /> : null}
                    <Text style={s.roomKwh}>{energy}</Text>
                  </>
                );
                const target = row.kind === 'room' ? () => openRoom(row.id)
                  : row.kind === 'unassigned' || row.kind === 'other' ? openRooms : null;
                return target ? (
                  <AccessibleTouchable
                    key={row.key}
                    label={`${row.name}: ${energy}, ${meta}`}
                    hint={row.kind === 'room' ? 'Opens this room' : 'Opens rooms and floors'}
                    style={s.roomRow}
                    onPress={target}
                  >
                    {content}
                  </AccessibleTouchable>
                ) : (
                  <View key={row.key} style={s.roomRow} accessible accessibilityLabel={`${row.name}: ${energy}, ${meta}`}>
                    {content}
                  </View>
                );
              })}
              {byRoom.rows.some((row) => row.inferred) ? (
                <Text style={s.roomNote}>Some older days are placed by the room from today's layout.</Text>
              ) : null}
            </>
          )}
        </Card>
      ) : (
        <Card
          title="Rooms"
          subtitle="Optional"
          icon="floor-plan"
          style={s.roomCard}
        >
          <Text style={s.roomEmpty}>
            Group your appliances into rooms (and floors, if you like) to see what each part of your home uses.
          </Text>
          <Button
            label="Set up rooms"
            icon="plus"
            variant="secondary"
            size="sm"
            hint="Opens rooms and floors"
            onPress={openRooms}
            style={s.roomSetup}
          />
        </Card>
      )}

      {/* ── Quick Operations Hub ── */}
      <View style={s.quickHubSection}>
        <Text style={s.quickHubTitle}>QUICK ACTIONS</Text>
        <View style={s.quickHubGrid}>
          <AccessibleTouchable
            label="Daily Log: Confirm device run times"
            style={s.quickHubTile}
            onPress={() => navigation.navigate('Track', { screen: 'DailyLog', initial: false })}
          >
            <Text style={s.quickHubEmoji}>⚡</Text>
            <Text style={s.quickHubLabel}>Log Today</Text>
          </AccessibleTouchable>

          <AccessibleTouchable
            label="Smart Plugs: Control plugs and live telemetry"
            style={s.quickHubTile}
            onPress={() => navigation.navigate('Track', { screen: 'SmartHome', initial: false })}
          >
            <Text style={s.quickHubEmoji}>🔌</Text>
            <Text style={s.quickHubLabel}>Smart Plugs</Text>
          </AccessibleTouchable>

          <AccessibleTouchable
            label="Action Plan: Ranked savings recommendations"
            style={s.quickHubTile}
            onPress={() => navigation.navigate('Insights', { screen: 'Recommendations', initial: false })}
          >
            <Text style={s.quickHubEmoji}>💡</Text>
            <Text style={s.quickHubLabel}>Action Plan</Text>
          </AccessibleTouchable>

          <AccessibleTouchable
            label="Reports and Utility Bill Entry"
            style={s.quickHubTile}
            onPress={() => navigation.navigate('Insights', { screen: 'Reports', initial: false })}
          >
            <Text style={s.quickHubEmoji}>📊</Text>
            <Text style={s.quickHubLabel}>Reports & Bills</Text>
          </AccessibleTouchable>

          <AccessibleTouchable
            label="Challenges: Save energy habits and compete"
            style={s.quickHubTile}
            onPress={() => navigation.navigate('Goals', { screen: 'Challenges', initial: false })}
          >
            <Text style={s.quickHubEmoji}>🎯</Text>
            <Text style={s.quickHubLabel}>Challenges</Text>
          </AccessibleTouchable>

          <AccessibleTouchable
            label="Energy Assistant: Data-driven offline AI"
            style={s.quickHubTile}
            onPress={() => navigation.navigate('Account', { screen: 'Chat', initial: false })}
          >
            <Text style={s.quickHubEmoji}>🤖</Text>
            <Text style={s.quickHubLabel}>Assistant</Text>
          </AccessibleTouchable>
        </View>
      </View>

      {/* ── Weather Widget ── */}
      {weatherData ? (
        <View style={s.section}>
          <WeatherWidget
            weather={weatherData}
            onPress={() => navigation.navigate('Insights', { screen: 'Tips', initial: false })}
          />
        </View>
      ) : isWeatherLoading ? (
        <View style={s.section}>
          <SkeletonCard lines={2} label="Loading weather" />
        </View>
      ) : null}

      {hasUsage ? (
        <>
          {/* ── Top Consumers ── */}
          <View style={s.section}>
            <Text style={s.sectionTitle} accessibilityRole="header">Top Consumers{homeOnly}</Text>
            {topConsumers.slice(0, 5).map((consumer, index) => {
              const monthly = formatEnergy(consumer.monthlyConsumption);
              return (
                <AccessibleTouchable
                  key={consumer.applianceId}
                  label={`Edit ${consumer.applianceName}, ${monthly} per month, ${Math.round(consumer.percentage)}% of total`}
                  hint="Opens the appliance editor"
                  style={s.consumerRow}
                  onPress={() => openEditor(consumer.applianceId)}
                >
                  <View style={s.consumerLeft}>
                    <View style={[s.rankBadge, index === 0 && s.rankBadgeTop]}>
                      <Text style={[s.rankText, index === 0 && s.rankTextTop]}>{index + 1}</Text>
                    </View>
                    <View style={s.consumerInfo}>
                      <Text style={s.consumerName}>{consumer.applianceName}</Text>
                      <Text style={s.consumerPct}>{consumer.percentage.toFixed(1)}% of total</Text>
                    </View>
                  </View>
                  <Text style={s.consumerKwh}>{monthly}</Text>
                  <Text style={s.chevron} accessible={false} importantForAccessibility="no">›</Text>
                </AccessibleTouchable>
              );
            })}
          </View>

          {/* ── Category Pie ── */}
          {consumptionByCategory.length > 0 && (
            <View style={s.section}>
              <Text style={s.sectionTitle} accessibilityRole="header">By Category{homeOnly}</Text>
              <View style={s.chartCard} accessible accessibilityRole="image" accessibilityLabel={pieSummary}>
                <PieChart
                  data={pieData}
                  width={CHART_WIDTH}
                  height={200}
                  chartConfig={chartConfig}
                  accessor="consumption"
                  backgroundColor="transparent"
                  paddingLeft="10"
                  absolute
                />
              </View>
            </View>
          )}

          {/* ── Bar Chart ── */}
          {topConsumers.length > 0 && (
            <View style={s.section}>
              <Text style={s.sectionTitle} accessibilityRole="header">Consumption Breakdown{homeOnly}</Text>
              <View style={s.chartCard} accessible accessibilityRole="image" accessibilityLabel={barSummary}>
                <BarChart
                  data={barData}
                  width={CHART_WIDTH}
                  height={210}
                  yAxisLabel=""
                  yAxisSuffix=" kWh"
                  chartConfig={chartConfig}
                  style={s.barChart}
                  showValuesOnTopOfBars
                  showBarTops={false}
                />
              </View>
            </View>
          )}

          {/* ── Cost Breakdown ── */}
          <View style={[s.section, s.costSection]}>
            <Text style={s.sectionTitle} accessibilityRole="header">Cost Analysis{homeOnly}</Text>
            <View style={s.costCard}>
              {consumptionByCategory.map((cat, i) => {
                const cost = formatCost(cat.cost, settings.currency);
                return (
                  <View key={cat.category} style={s.costRow} accessible accessibilityLabel={`${cat.category}: ${cost}`}>
                    <View style={[s.costDot, { backgroundColor: chartPalette[i % chartPalette.length] }]} />
                    <Text style={s.costCategory}>{cat.category}</Text>
                    <Text style={s.costValue}>{cost}</Text>
                  </View>
                );
              })}
            </View>
          </View>

          {/* ── Eco Insight ── */}
          <View style={[s.section, s.insightSection]}>
            <LinearGradient colors={colors.heroGradient} style={s.insightCard}>
              <Text style={s.insightEmoji} accessible={false} importantForAccessibility="no">🌱</Text>
              <Text style={s.insightTitle} accessibilityRole="header">Savings Calculator{homeOnly}</Text>
              <View style={s.reductionChoices} accessibilityRole="radiogroup" accessibilityLabel="Usage reduction">
                {REDUCTION_OPTIONS.map((percent) => {
                  const checked = reductionPercent === percent;
                  return (
                    <AccessibleTouchable
                      key={percent}
                      label={`${percent} percent reduction`}
                      hint="Updates the projected monthly savings"
                      role="radio"
                      accessibilityState={{ checked }}
                      style={[s.reductionChoice, checked && s.reductionChoiceActive]}
                      onPress={() => setReductionPercent(percent)}
                    >
                      <Text style={[s.reductionChoiceText, checked && s.reductionChoiceTextActive]}>{percent}%</Text>
                    </AccessibleTouchable>
                  );
                })}
              </View>
              <Text style={s.insightBody} accessibilityLiveRegion="polite">
                Reducing usage by {reductionPercent}% would save{' '}
                <Text style={s.insightHighlight}>{formatEnergy(totalEnergyConsumed * reductionPercent / 100)}</Text> ({' '}
                <Text style={s.insightHighlight}>{formatCost(totalCost * reductionPercent / 100, settings.currency)}</Text> ) monthly, and{' '}
                <Text style={s.insightHighlight}>{formatCost((totalCost * reductionPercent / 100) * 12, settings.currency)}</Text> per year.
              </Text>

              <View style={s.insightAnnualPill}>
                <Text style={s.insightAnnualTxt}>
                  🌳 Offsets {((treesEquivalent * reductionPercent / 100) * 12).toFixed(1)} trees/year · 🚗 {formatCO2((totalCO2Saved * reductionPercent / 100) * 12)} CO₂ prevented
                </Text>
              </View>

              <AccessibleTouchable
                label="View action plan recommendations"
                style={s.insightActionBtn}
                onPress={() => navigation.navigate('Insights', { screen: 'Recommendations', initial: false })}
              >
                <Text style={s.insightActionBtnTxt}>Explore Action Plan →</Text>
              </AccessibleTouchable>
            </LinearGradient>
          </View>
        </>
      ) : (
        <View style={[s.section, s.insightSection]}>
          <View style={s.emptyCard}>
            <EmptyState
              variant="inline"
              icon="🔌"
              title="No energy use yet"
              body="Your appliances are all switched off or set to zero hours, so there's nothing to break down. Switch one on in the energy audit to see your top consumers and costs."
              primaryAction={{
                label: 'Open energy audit',
                hint: 'Opens the audit, where you can switch appliances on',
                onPress: () => navigation.navigate('Track', { screen: 'Audit', initial: false }),
              }}
            />
          </View>
        </View>
      )}
    </ScrollView>
  );
};

// ─── Styles ───────────────────────────────────────────────────────
const createStyles = (c: ThemeColors) => {
  // Neon green text washes out on white cards, so light mode uses the deeper brand green

  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },

    /* Hero */
    hero: {
      paddingTop: 54, paddingBottom: 28, paddingHorizontal: Spacing.page, alignItems: 'center',
    },
    heroLabel: { ...Typography.overline, color: c.primary, marginBottom: 6 },
    heroSummary: { alignItems: 'center' },
    heroValue: { ...Typography.displayLarge, color: c.textOnDark, marginBottom: 4 },
    heroSub: { ...Typography.bodyMedium, color: c.textOnDarkSub, marginBottom: 12 },
    efficiencyBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: 'rgba(255,255,255,0.08)',
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: Radius.pill,
      marginBottom: 16,
      borderWidth: 1,
      borderColor: 'rgba(255,255,255,0.12)',
    },
    efficiencyDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
    },
    dotIdle: { backgroundColor: '#94a3b8' },
    dotEco: { backgroundColor: '#10b981' },
    dotNormal: { backgroundColor: '#3b82f6' },
    dotHigh: { backgroundColor: '#ef4444' },
    efficiencyText: {
      ...Typography.labelSmall,
      color: c.textOnDark,
      fontWeight: '600',
    },

    metricStrip: {
      flexDirection: 'row', alignItems: 'center',
      backgroundColor: 'rgba(255,255,255,0.06)', borderRadius: Radius.pill,
      paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md,
    },
    metricPill: { flex: 1, alignItems: 'center' },
    metricDivider: { width: 1, height: 28, backgroundColor: 'rgba(255,255,255,0.12)' },
    pillValue: { ...Typography.statSmall, color: c.primary },
    pillLabel: { ...Typography.labelSmall, color: c.textOnDarkSub, marginTop: 2, textAlign: 'center' },

    voiceButton: {
      marginTop: Spacing.md, alignItems: 'center',
      backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)',
      borderRadius: Radius.pill, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm,
    },
    voiceButtonText: { ...Typography.label, color: c.textOnDark },
    heroBasis: { marginTop: -4, marginBottom: 12 },
    heroNote: { ...Typography.bodySmall, color: c.textOnDarkSub, marginTop: -6, marginBottom: 12, textAlign: 'center' },
    heroScope: { alignSelf: 'stretch', marginHorizontal: -Spacing.page, marginTop: Spacing.lg },

    /* By room */
    roomCard: { marginHorizontal: Spacing.page, marginTop: 18 },
    roomEmpty: { ...Typography.bodySmall, color: c.textSecondary, lineHeight: 18 },
    roomSetup: { alignSelf: 'flex-start', marginTop: Spacing.md },
    donutWrap: { alignItems: 'center', marginTop: Spacing.sm, marginBottom: Spacing.md },
    donutValue: { ...Typography.statSmall, color: c.text },
    donutLabel: { ...Typography.labelSmall, color: c.textMuted, marginTop: 2 },
    roomRow: {
      flexDirection: 'row', alignItems: 'center', gap: 10,
      paddingVertical: 10, borderTopWidth: 1, borderTopColor: c.divider,
    },
    roomDot: { width: 10, height: 10, borderRadius: 5 },
    roomInfo: { flex: 1 },
    roomName: { ...Typography.label, color: c.text },
    roomMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 1 },
    roomBasis: { marginLeft: 4 },
    roomKwh: { ...Typography.label, color: c.primaryText, minWidth: 64, textAlign: 'right' },
    roomNote: { ...Typography.bodySmall, color: c.textMuted, marginTop: Spacing.sm, fontStyle: 'italic' },

    /* Quick Stats */
    statsRow: {
      flexDirection: 'row', paddingHorizontal: Spacing.page,
      marginTop: -16, gap: 10,
    },
    statCard: {
      flex: 1, backgroundColor: c.card, borderRadius: Radius.card,
      paddingVertical: 14, paddingHorizontal: 6, alignItems: 'center', ...Shadows.md,
    },
    statDot: { width: 6, height: 6, borderRadius: 3, marginBottom: 6 },
    statValue: { ...Typography.statSmall, color: c.text },
    statLabel: { ...Typography.labelSmall, color: c.textSecondary, marginTop: 2 },

    /* Sections */
    section: { paddingHorizontal: Spacing.page, marginTop: Spacing.section },
    costSection: { marginBottom: 30 },
    insightSection: { marginBottom: 40 },
    sectionTitle: { ...Typography.h2, color: c.text, marginBottom: 14 },
    emptyCard: { backgroundColor: c.card, borderRadius: Radius.card, ...Shadows.md },

    /* Top Consumers */
    consumerRow: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      backgroundColor: c.card, borderRadius: Radius.md,
      paddingVertical: 14, paddingLeft: 16, paddingRight: 12, marginBottom: 8, ...Shadows.sm,
    },
    consumerLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
    rankBadge: {
      width: 28, height: 28, borderRadius: 14,
      backgroundColor: c.borderLight, justifyContent: 'center', alignItems: 'center',
      marginRight: 12,
    },
    rankBadgeTop: { backgroundColor: c.primary },
    rankText: { ...Typography.labelSmall, color: c.textSecondary },
    rankTextTop: { color: c.onPrimary },
    consumerInfo: { flex: 1 },
    consumerName: { ...Typography.label, color: c.text },
    consumerPct: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 1 },
    consumerKwh: { ...Typography.statSmall, color: c.primaryText },
    chevron: { ...Typography.h2, color: c.textMuted, marginLeft: Spacing.sm },

    /* Charts */
    chartCard: {
      backgroundColor: c.card, borderRadius: Radius.card,
      padding: Spacing.lg, alignItems: 'center', ...Shadows.md,
    },
    barChart: { borderRadius: Radius.md },

    /* Cost */
    costCard: {
      backgroundColor: c.card, borderRadius: Radius.card,
      paddingHorizontal: 16, paddingVertical: 8, ...Shadows.md,
    },
    costRow: {
      flexDirection: 'row', alignItems: 'center',
      paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: c.divider,
    },
    costDot: { width: 10, height: 10, borderRadius: 5, marginRight: 12 },
    costCategory: { flex: 1, ...Typography.bodyMedium, color: c.text },
    costValue: { ...Typography.statSmall, color: c.primaryText },

    /* Insight (dark card in both themes) */
    insightCard: {
      borderRadius: Radius.xl, padding: Spacing.xxl, alignItems: 'center',
    },
    insightEmoji: { fontSize: 36, marginBottom: 10 },
    insightTitle: { ...Typography.h3, color: c.textOnDark, marginBottom: 8 },
    reductionChoices: { flexDirection: 'row', gap: 8, marginBottom: 14 },
    reductionChoice: {
      alignItems: 'center',
      borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)', borderRadius: Radius.pill,
      paddingHorizontal: 12, paddingVertical: 6,
    },
    reductionChoiceActive: { backgroundColor: c.primary, borderColor: c.primary },
    reductionChoiceText: { ...Typography.labelSmall, color: c.textOnDarkSub },
    reductionChoiceTextActive: { color: c.onPrimary },
    insightBody: { ...Typography.bodyMedium, color: c.textOnDarkSub, textAlign: 'center', lineHeight: 22 },
    insightHighlight: { color: c.primary, fontWeight: '700' },
    insightAnnualPill: {
      marginTop: 14,
      backgroundColor: 'rgba(255,255,255,0.08)',
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: Radius.pill,
    },
    insightAnnualTxt: { ...Typography.labelSmall, color: c.textOnDarkSub, textAlign: 'center' },
    insightActionBtn: {
      marginTop: 16,
      backgroundColor: c.primary,
      paddingHorizontal: 22,
      paddingVertical: 12,
      borderRadius: Radius.pill,
      ...Shadows.md,
    },
    insightActionBtnTxt: { ...Typography.label, color: c.onPrimary, fontWeight: '700' },

    /* Live Power Banner */
    livePowerBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.card,
      marginHorizontal: Spacing.page,
      marginTop: 14,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderRadius: Radius.card,
      borderWidth: 1,
      borderColor: c.borderLight,
      ...Shadows.sm,
    },
    livePulseContainer: {
      marginRight: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    livePulseDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
      backgroundColor: c.success,
    },
    livePowerInfo: {
      flex: 1,
    },
    livePowerTitle: {
      ...Typography.label,
      color: c.text,
    },
    livePowerHighlight: {
      color: c.primaryText,
      fontWeight: '800',
    },
    livePowerSub: {
      ...Typography.bodySmall,
      color: c.textSecondary,
      marginTop: 2,
    },
    liveAuditBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: Radius.pill,
      backgroundColor: c.borderLight,
    },
    liveAuditBtnText: {
      ...Typography.labelSmall,
      color: c.text,
      fontWeight: '700',
    },

    /* Quick Operations Hub */
    quickHubSection: {
      marginTop: 22,
      paddingHorizontal: Spacing.page,
    },
    quickHubTitle: {
      ...Typography.overline,
      color: c.textSecondary,
      marginBottom: 10,
      letterSpacing: 1.2,
    },
    quickHubGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 10,
      justifyContent: 'space-between',
    },
    quickHubTile: {
      width: '31%',
      backgroundColor: c.card,
      borderRadius: Radius.md,
      paddingVertical: 12,
      paddingHorizontal: 8,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: c.borderLight,
      ...Shadows.sm,
    },
    quickHubEmoji: {
      fontSize: 22,
      marginBottom: 4,
    },
    quickHubLabel: {
      ...Typography.labelSmall,
      color: c.text,
      textAlign: 'center',
      fontSize: 11,
      fontWeight: '600',
    },

    /* Quick Devices */
    quickDevicesSection: {
      marginTop: 18,
      paddingHorizontal: Spacing.page,
    },
    sectionHeaderRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 10,
    },
    quickSectionTitle: {
      ...Typography.overline,
      color: c.textSecondary,
      letterSpacing: 1.2,
    },
    quickDeviceHint: {
      fontSize: 11,
      color: c.textMuted,
      fontWeight: '500',
    },
    quickDeviceList: {
      gap: 10,
      paddingRight: Spacing.page,
    },
    quickDeviceGroup: {
      marginBottom: 12,
    },
    quickGroupTitle: {
      ...Typography.labelSmall,
      color: c.textSecondary,
      fontWeight: '700',
      marginBottom: 6,
    },
    quickDeviceCard: {
      width: 110,
      backgroundColor: c.card,
      borderRadius: Radius.md,
      padding: 10,
      borderWidth: 1,
      ...Shadows.sm,
    },
    quickDeviceCardActive: {
      borderColor: c.primary,
      backgroundColor: c.card,
    },
    quickDeviceCardInactive: {
      borderColor: c.borderLight,
      opacity: 0.85,
    },
    quickDeviceTop: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 6,
    },
    quickDeviceIcon: {
      fontSize: 20,
    },
    quickStatusDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    statusDotOn: {
      backgroundColor: c.success,
    },
    statusDotOff: {
      backgroundColor: c.textMuted,
    },
    quickDeviceName: {
      ...Typography.labelSmall,
      color: c.text,
      fontWeight: '700',
      marginBottom: 2,
    },
    quickDeviceWatts: {
      fontSize: 11,
      color: c.textSecondary,
      marginBottom: 8,
    },
    quickToggleBadge: {
      borderRadius: Radius.pill,
      paddingVertical: 3,
      alignItems: 'center',
    },
    toggleBadgeOn: {
      backgroundColor: 'rgba(16, 185, 129, 0.15)',
    },
    toggleBadgeOff: {
      backgroundColor: c.borderLight,
    },
    quickToggleText: {
      fontSize: 10,
      fontWeight: '800',
    },
    toggleTextOn: {
      color: c.primaryText,
    },
    toggleTextOff: {
      color: c.textMuted,
    },

    /* Active Goal Card */
    activeGoalCard: {
      marginTop: 18,
      marginHorizontal: Spacing.page,
      backgroundColor: c.card,
      borderRadius: Radius.card,
      padding: Spacing.md,
      borderWidth: 1,
      borderColor: c.borderLight,
      ...Shadows.sm,
    },
    goalHeaderRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: 10,
    },
    goalHeaderLeft: {
      flex: 1,
      marginRight: 10,
    },
    goalTag: {
      ...Typography.overline,
      color: c.primaryText,
      fontSize: 10,
      letterSpacing: 1,
    },
    goalTitle: {
      ...Typography.label,
      color: c.text,
      fontWeight: '700',
      marginTop: 2,
    },
    goalViewAll: {
      fontSize: 12,
      fontWeight: '700',
      color: c.primaryText,
    },
    goalProgressTrack: {
      height: 8,
      backgroundColor: c.borderLight,
      borderRadius: 4,
      overflow: 'hidden',
      marginBottom: 8,
    },
    goalProgressFill: {
      height: '100%',
      borderRadius: 4,
    },
    goalMetricsRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    goalMetricText: {
      fontSize: 11,
      color: c.textSecondary,
    },
    goalMetricBold: {
      fontWeight: '700',
      color: c.text,
    },
  });
};

export default DashboardScreen;
