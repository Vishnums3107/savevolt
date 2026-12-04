import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Switch, Alert,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useEnergy } from '../context/EnergyContext';
import { useTheme, useThemedStyles, ThemeColors } from '../context/ThemeContext';
import AccessibleTouchable from '../components/AccessibleTouchable';
import EmptyState from '../components/EmptyState';
import FocusAwareStatusBar from '../components/FocusAwareStatusBar';
import BasisPill from '../components/BasisPill';
import { Button, Chip } from '../components/ui';
import { Appliance } from '../types';
import { formatEnergy, formatCost } from '../utils/energy';
import { floorOfRoom, sortRooms, UNASSIGNED } from '../utils/spaces';
import { calculateSpaceEnergy } from '../services/spaceEnergyService';
import { Typography, Spacing, Radius, Shadows } from '../theme';

type Impact = 'high' | 'medium' | 'low';

const IMPACT_LABELS: Record<Impact, string> = {
  high: 'High impact',
  medium: 'Medium impact',
  low: 'Low impact',
};

interface AuditRow {
  appliance: Appliance;
  /** Rank in the whole home (1 = uses the most). */
  rank: number;
  daily: number;
  monthly: number;
  dailyCost: number;
  monthlyCost: number;
  impact: Impact;
}

interface AuditSection {
  key: string;
  title: string;
  /** Floor name, when the room is on one. */
  floor?: string;
  daily: number;
  /** 0..100 of the home's daily estimate. */
  share: number;
  rows: AuditRow[];
}

const EnergyAuditScreen = ({ navigation, route }: any) => {
  const { appliances, rooms, floors, toggleAppliance, deleteAppliance, settings } = useEnergy(
    'appliances',
    'rooms',
    'floors',
    'toggleAppliance',
    'deleteAppliance',
    'settings',
  );
  const { colors } = useTheme();
  const s = useThemedStyles(createStyles);
  const rate = settings.electricityRate;
  // Optional room filter: a room id, UNASSIGNED for devices not in a room, or null for everything
  const [roomFilter, setRoomFilter] = useState<string | null>(route?.params?.roomId ?? null);

  useEffect(() => {
    setRoomFilter(route?.params?.roomId ?? null);
  }, [route?.params?.roomId]);

  const homeEnergy = useMemo(() => calculateSpaceEnergy({ kind: 'home' }, {
    appliances,
    rooms,
    floors,
    electricityRate: settings.electricityRate,
    co2Factor: settings.co2Factor,
  }), [appliances, rooms, floors, settings.electricityRate, settings.co2Factor]);

  // Paused appliances use 0 kWh, so they sort to the bottom with a 0% share
  const rows = useMemo(() => {
    return [...homeEnergy.appliances]
      .sort((a, b) => b.dailyKwh - a.dailyKwh)
      .map((energy) => {
      const share = energy.share * 100;
      const impact: Impact = share >= 40 ? 'high' : share >= 20 ? 'medium' : 'low';
      return {
        appliance: energy.appliance,
        rank: 0,
        daily: energy.dailyKwh,
        monthly: energy.periodKwh,
        dailyCost: energy.dailyCost,
        monthlyCost: energy.periodCost,
        impact,
      };
    }).map((row, index) => ({ ...row, rank: index + 1 }));
  }, [homeEnergy]);

  const totalDaily = useMemo(() => rows.reduce((sum, row) => sum + row.daily, 0), [rows]);

  // Rooms with devices, biggest estimate first; devices not in a room come last
  const sections = useMemo<AuditSection[]>(() => {
    const roomIds = new Set(rooms.map((room) => room.id));
    const make = (key: string, title: string, members: AuditRow[], floor?: string): AuditSection => {
      const daily = members.reduce((sum, row) => sum + row.daily, 0);
      return { key, title, floor, daily, share: totalDaily > 0 ? (daily / totalDaily) * 100 : 0, rows: members };
    };
    const roomSections = sortRooms(rooms, floors)
      .map((room) => make(`room-${room.id}`, room.name, rows.filter((row) => row.appliance.roomId === room.id), floorOfRoom(room, floors)?.name))
      .filter((section) => section.rows.length > 0)
      .sort((a, b) => b.daily - a.daily);
    const loose = rows.filter((row) => !row.appliance.roomId || !roomIds.has(row.appliance.roomId));
    return loose.length > 0 ? [...roomSections, make(`room-${UNASSIGNED}`, 'Not in a room', loose)] : roomSections;
  }, [rows, rooms, floors, totalDaily]);

  const roomsInUse = sections.filter((section) => section.key !== `room-${UNASSIGNED}`);
  const filterKey = roomFilter ? `room-${roomFilter}` : null;
  const filterRoom = roomFilter && roomFilter !== UNASSIGNED ? rooms.find((room) => room.id === roomFilter) : undefined;
  // A room that was deleted, or one with no devices, falls back to the whole home
  const activeSection = filterKey ? sections.find((section) => section.key === filterKey) : undefined;
  const emptyRoom = Boolean(filterRoom && !activeSection);

  const handleDelete = useCallback((id: string, name: string) =>
    Alert.alert('Remove Appliance', `Remove "${name}"?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => deleteAppliance(id) },
    ]), [deleteAppliance]);

  if (appliances.length === 0) {
    return (
      <>
        <FocusAwareStatusBar variant="surface" />
        <EmptyState
          variant="screen"
          icon="📊"
          title="No appliances yet"
          body="Add your appliances to see an instant energy audit, ranked by how much each one uses."
          primaryAction={{
            label: 'Add an appliance',
            hint: 'Opens the add appliance form',
            onPress: () => navigation.navigate('AddAppliance'),
          }}
        />
      </>
    );
  }

  const impactStyles = { high: s.highPriority, medium: s.mediumPriority, low: s.lowPriority };
  // Group by room only when some device is in a room; otherwise the list looks as it always has
  const grouped = !activeSection && roomsInUse.length > 0;
  const visibleSections = activeSection ? [activeSection] : grouped ? sections : [];

  const renderRow = ({ appliance, rank, daily, monthly, dailyCost, monthlyCost, impact }: AuditRow) => {
    const index = rank - 1;
    return (
      <View key={appliance.id} style={s.card}>
        <View style={s.cardTop}>
          <View
            style={s.cardLeft}
            accessible
            accessibilityLabel={`Rank ${rank}: ${appliance.name}, ${appliance.category}, ${
              appliance.isActive ? IMPACT_LABELS[impact] : 'paused'
            }`}
          >
            <View style={[s.rank, index === 0 && s.rankFirst]}>
              <Text style={[s.rankTxt, index === 0 && s.rankTxtFirst]}>{rank}</Text>
            </View>
            <View style={s.nameWrap}>
              <Text style={s.name}>{appliance.name}</Text>
              <View style={s.categoryRow}>
                <Text style={s.cat}>{appliance.category}</Text>
                <View style={[s.priorityBadge, impactStyles[impact]]}>
                  <Text style={s.priorityText}>{IMPACT_LABELS[impact]}</Text>
                </View>
              </View>
            </View>
          </View>
          <Switch
            value={appliance.isActive}
            onValueChange={() => toggleAppliance(appliance.id)}
            trackColor={{ false: colors.border, true: colors.primaryLight }}
            thumbColor={appliance.isActive ? colors.primary : colors.switchThumbOff}
            accessibilityLabel={`Track ${appliance.name}`}
            accessibilityHint="Paused appliances don't count toward your totals"
            accessibilityState={{ checked: appliance.isActive }}
          />
        </View>
        {appliance.isActive && (
          <>
            <View
              style={s.specStrip}
              accessible
              accessibilityLabel={`Power ${appliance.powerRating} watts, ${appliance.hoursPerDay} hours per day, quantity ${appliance.quantity}`}
            >
              {[{ l: 'Power', v: `${appliance.powerRating}W` }, { l: 'Hours', v: `${appliance.hoursPerDay}h` }, { l: 'Qty', v: `${appliance.quantity}` }].map(sp => (
                <View key={sp.l} style={s.specItem}>
                  <Text style={s.specVal}>{sp.v}</Text>
                  <Text style={s.specLbl}>{sp.l}</Text>
                </View>
              ))}
            </View>
            <View style={s.consumGrid}>
              <View
                style={s.consumCol}
                accessible
                accessibilityLabel={`Daily: ${formatEnergy(daily)}, ${formatCost(dailyCost, settings.currency)}`}
              >
                <Text style={s.consumTitle}>DAILY</Text>
                <Text style={s.consumVal}>{formatEnergy(daily)}</Text>
                <Text style={s.consumCost}>{formatCost(dailyCost, settings.currency)}</Text>
              </View>
              <View style={s.consumDiv} />
              <View
                style={s.consumCol}
                accessible
                accessibilityLabel={`Monthly: ${formatEnergy(monthly)}, ${formatCost(monthlyCost, settings.currency)}`}
              >
                <Text style={s.consumTitle}>MONTHLY</Text>
                <Text style={s.consumVal}>{formatEnergy(monthly)}</Text>
                <Text style={s.consumCost}>{formatCost(monthlyCost, settings.currency)}</Text>
              </View>
            </View>
          </>
        )}
        {/* Edit and remove stay available while an appliance is paused */}
        <View style={s.actionRow}>
          <AccessibleTouchable
            label={`Edit ${appliance.name}`}
            style={s.editBtn}
            onPress={() => navigation.navigate('EditAppliance', { applianceId: appliance.id })}
            activeOpacity={0.7}
          >
            <Text style={s.editTxt}>Edit Details</Text>
          </AccessibleTouchable>
          <AccessibleTouchable
            label={`Remove ${appliance.name}`}
            hint="Asks for confirmation before removing"
            style={s.delBtn}
            onPress={() => handleDelete(appliance.id, appliance.name)}
            activeOpacity={0.7}
          >
            <Text style={s.delTxt}>Remove</Text>
          </AccessibleTouchable>
        </View>
      </View>
    );
  };

  return (
    <ScrollView style={s.screen} showsVerticalScrollIndicator={false}>
      <FocusAwareStatusBar variant="hero" />
      <LinearGradient colors={colors.heroGradient} style={s.header}>
        <Text style={s.headerLabel}>ENERGY AUDIT</Text>
        <Text style={s.headerTitle} accessibilityRole="header">
          {activeSection ? activeSection.title : 'Live Analysis'}
        </Text>
        <Text style={s.headerSub}>Toggle appliances to see real-time impact</Text>
      </LinearGradient>
      <View style={s.body}>
        {roomsInUse.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={s.filterScroll}
            contentContainerStyle={s.filterRow}
            accessibilityRole="radiogroup"
            accessibilityLabel="Show rooms"
          >
            <Chip key="audit-all" label="All rooms" icon="home-outline" selected={!activeSection} onPress={() => setRoomFilter(null)} />
            {sections.map((section) => (
              <Chip
                key={`audit-${section.key}`}
                label={section.title}
                icon={section.key === `room-${UNASSIGNED}` ? 'help-circle-outline' : 'door'}
                selected={activeSection?.key === section.key}
                onPress={() => setRoomFilter(section.key.slice('room-'.length))}
              />
            ))}
          </ScrollView>
        ) : (
          <Button
            label="Group devices by room"
            variant="ghost"
            size="sm"
            icon="floor-plan"
            hint="Optional: put devices in rooms to see what each room uses"
            onPress={() => navigation.navigate('Rooms')}
            style={s.roomsEntry}
          />
        )}

        {emptyRoom && filterRoom ? (
          <EmptyState
            variant="inline"
            icon="🚪"
            title={`No appliances in ${filterRoom.name} yet`}
            body="Add one here, or pick another room above."
            primaryAction={{
              label: 'Add an appliance here',
              hint: 'Opens the add appliance form with this room picked',
              onPress: () => navigation.navigate('AddAppliance', { roomId: filterRoom.id }),
            }}
          />
        ) : null}

        <Text style={s.basisNote}>
          Estimates: rated watts × your usual hours. Share and rank compare with your whole home.
        </Text>

        {visibleSections.length > 0
          ? visibleSections.map((section) => (
            <View key={section.key} style={s.section}>
              <View
                style={s.sectionHead}
                accessible
                accessibilityRole="header"
                accessibilityLabel={`${section.title}${section.floor ? `, ${section.floor}` : ''}: ${formatEnergy(section.daily)} a day, ${
                  formatCost(section.daily * rate, settings.currency)}, ${section.share.toFixed(0)}% of your home, estimate`}
              >
                <View style={s.sectionText}>
                  <Text style={s.sectionTitle}>{section.title}</Text>
                  <Text style={s.sectionMeta}>
                    {section.floor ? `${section.floor} · ` : ''}{section.rows.length} {section.rows.length === 1 ? 'device' : 'devices'} · {section.share.toFixed(0)}% of home
                  </Text>
                </View>
                <View style={s.sectionRight}>
                  <Text style={s.sectionValue}>{formatEnergy(section.daily)}/day</Text>
                  <Text style={s.sectionCost}>{formatCost(section.daily * 30 * rate, settings.currency)}/mo</Text>
                  <BasisPill basis="estimate" />
                </View>
              </View>
              {section.rows.map(renderRow)}
            </View>
          ))
          : rows.map(renderRow)}
      </View>
    </ScrollView>
  );
};

const createStyles = (c: ThemeColors) => {
  // Neon green is too light for text on light surfaces; the deeper shade keeps the accent readable
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    header: { paddingTop: 54, paddingBottom: 28, paddingHorizontal: Spacing.page, alignItems: 'center' },
    headerLabel: { ...Typography.overline, color: c.primary, marginBottom: 4 },
    headerTitle: { ...Typography.displaySmall, color: c.textOnDark, marginBottom: 6 },
    headerSub: { ...Typography.bodySmall, color: c.textOnDarkSub },
    body: { padding: Spacing.page },
    filterScroll: { marginHorizontal: -Spacing.page, marginBottom: 12 },
    filterRow: { paddingHorizontal: Spacing.page, gap: 8 },
    roomsEntry: { alignSelf: 'flex-start', marginBottom: 8 },
    basisNote: { ...Typography.bodySmall, color: c.textSecondary, marginBottom: 12 },
    section: { marginBottom: 6 },
    sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10, marginTop: 4 },
    sectionText: { flex: 1 },
    sectionTitle: { ...Typography.h2, color: c.text },
    sectionMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 2 },
    sectionRight: { alignItems: 'flex-end', gap: 3 },
    sectionValue: { ...Typography.statSmall, color: c.text, fontVariant: ['tabular-nums'] },
    sectionCost: { ...Typography.bodySmall, color: c.textSecondary },
    card: { backgroundColor: c.card, borderRadius: Radius.card, padding: Spacing.lg, marginBottom: 14, ...Shadows.md },
    cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    cardLeft: { flexDirection: 'row', alignItems: 'center', flex: 1 },
    rank: { width: 30, height: 30, borderRadius: 15, backgroundColor: c.borderLight, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
    rankFirst: { backgroundColor: c.primary },
    rankTxt: { ...Typography.labelSmall, color: c.textSecondary },
    rankTxtFirst: { color: c.onPrimary },
    nameWrap: { flex: 1 },
    name: { ...Typography.h3, color: c.text },
    categoryRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 2 },
    cat: { ...Typography.bodySmall, color: c.textMuted },
    priorityBadge: { borderRadius: Radius.pill, paddingHorizontal: 7, paddingVertical: 2 },
    highPriority: { backgroundColor: c.dangerSoft },
    mediumPriority: { backgroundColor: c.warningSoft },
    lowPriority: { backgroundColor: c.primarySoft },
    // Body text on the soft tints stays readable in both themes; the tint carries the meaning
    priorityText: { ...Typography.labelSmall, color: c.text, fontSize: 10 },
    specStrip: { flexDirection: 'row', justifyContent: 'space-around', backgroundColor: c.background, borderRadius: Radius.sm, paddingVertical: 12, marginTop: 14 },
    specItem: { alignItems: 'center' },
    specVal: { ...Typography.statSmall, color: c.text },
    specLbl: { ...Typography.labelSmall, color: c.textMuted, marginTop: 2 },
    consumGrid: { flexDirection: 'row', marginTop: 14, backgroundColor: c.background, borderRadius: Radius.sm, overflow: 'hidden' },
    consumCol: { flex: 1, alignItems: 'center', paddingVertical: 14 },
    consumDiv: { width: 1, backgroundColor: c.border },
    consumTitle: { ...Typography.overline, color: c.textMuted, marginBottom: 6 },
    consumVal: { ...Typography.stat, color: c.primaryText },
    consumCost: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 2 },
    actionRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
    editBtn: { flex: 1, borderRadius: Radius.sm, paddingVertical: 10, alignItems: 'center', backgroundColor: c.primarySoft, borderWidth: 1, borderColor: c.primaryLight },
    editTxt: { ...Typography.label, color: c.primaryText },
    delBtn: { flex: 1, borderRadius: Radius.sm, paddingVertical: 10, alignItems: 'center', backgroundColor: c.dangerSoft, borderWidth: 1, borderColor: c.dangerBorder },
    delTxt: { ...Typography.label, color: c.dangerText },
  });
};

export default EnergyAuditScreen;
