import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { format } from 'date-fns';
import { useEnergy } from '../context/EnergyContext';
import { ThemeColors, useTheme, useThemedStyles } from '../context/ThemeContext';
import { Spacing, Typography } from '../theme';
import {
  AreaChart, BarChart, Button, Card, GlassPanel, HeroHeader, ListRow, ProgressBar, Screen, SectionHeader, Segmented,
  Sheet, Toggle, toast,
} from '../components/ui';
import AccessibleTouchable from '../components/AccessibleTouchable';
import EmptyState from '../components/EmptyState';
import BasisPill, { basisOf } from '../components/BasisPill';
import RoomPicker from '../components/RoomPicker';
import {
  addDayKey, applianceDailyKwh, dailySeries, dayKey, normalizeRecords, parseDayKey, recordsInRange, toDayKey,
} from '../utils/analytics';
import { formatCost, formatEnergy } from '../utils/energy';
import { categoryMeta, formatHours } from '../utils/categoryMeta';
import {
  applianceDayKwh, floorOfRoom, LIVE_READING_MAX_AGE_MS, liveRoomWatts, scopeRecords, spaceBreakdown,
} from '../utils/spaces';
import {
  challengesForScope, coverageText, formatShare, GOAL_STATUS_LABEL, goalProgressText, goalsForScope,
  goalTitle, liveWattsText, periodPhrase, periodRange, SPACE_PERIODS, SpacePeriod,
} from '../utils/spacesView';
import { SpaceScope } from '../types';

interface RoomDetailScreenProps {
  navigation: { navigate: (screen: string, params?: object) => void; goBack?: () => void };
  route?: { params?: { roomId?: string } };
}

/** Days of history listed under the chart. */
const HISTORY_DAYS = 14;

/**
 * One room: its usage for a period (with where the numbers came from), a daily chart, its
 * devices (switch on/off, move, edit), its day-by-day history and the goals and reminders that
 * cover it. Every number is this room's share of the same day records the home totals use.
 */
const RoomDetailScreen = ({ navigation, route }: RoomDetailScreenProps) => {
  const {
    appliances, usageRecords, rooms, floors, goals, challenges, reminders, settings, toggleAppliance,
    setAppliancesActive, setApplianceRoom,
  } = useEnergy(
    'appliances', 'usageRecords', 'rooms', 'floors', 'goals', 'challenges', 'reminders', 'settings', 'toggleAppliance',
    'setAppliancesActive', 'setApplianceRoom',
  );
  const s = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [period, setPeriod] = useState<SpacePeriod>('week');
  const [moving, setMoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const roomId = route?.params?.roomId ?? '';
  const room = rooms.find((r) => r.id === roomId);
  const floor = floorOfRoom(room, floors);
  const todayKey = dayKey(new Date());
  const range = periodRange(period, todayKey);
  const scope = useMemo<SpaceScope>(() => ({ kind: 'room', roomId }), [roomId]);

  const breakdown = useMemo(
    () => spaceBreakdown(usageRecords, { from: range.from, to: range.to, appliances, rooms, floors, settings }),
    [usageRecords, range.from, range.to, appliances, rooms, floors, settings],
  );
  const row = breakdown.rooms.find((r) => r.id === roomId);
  const inRoom = useMemo(() => appliances.filter((a) => a.roomId === roomId), [appliances, roomId]);

  // The chart shows at least a week so "Today" still has context
  const chartDays = Math.max(range.days, 7);
  const series = useMemo(() => {
    if (!room) return [];
    const scoped = scopeRecords(usageRecords, scope, { appliances, rooms, floors, settings });
    return dailySeries(scoped, chartDays, todayKey);
  }, [room, usageRecords, scope, appliances, rooms, floors, settings, chartDays, todayKey]);

  // Day-by-day rows for this room, with the basis of each day
  const history = useMemo(() => {
    if (!room) return [];
    const from = addDayKey(todayKey, -(HISTORY_DAYS - 1));
    return recordsInRange(normalizeRecords(usageRecords), from < range.from ? from : range.from, todayKey)
      .map((record) => {
        const rows = applianceDayKwh(record, appliances).filter((r) => r.roomId === roomId);
        const totals = { loggedKwh: 0, plugKwh: 0, estimateKwh: 0, days: rows.length > 0 ? 1 : 0, measuredDays: 0, estimateDays: 0 };
        rows.forEach((r) => {
          if (r.basis === 'plug') totals.plugKwh += r.kWh;
          else if (r.basis === 'logged') totals.loggedKwh += r.kWh;
          else totals.estimateKwh += r.kWh;
        });
        if (rows.length > 0) {
          if (rows.every((r) => r.basis !== 'estimate')) totals.measuredDays = 1; else totals.estimateDays = 1;
        }
        return {
          key: toDayKey(record.date),
          kWh: rows.reduce((sum, r) => sum + r.kWh, 0),
          basis: basisOf(totals),
          inferred: rows.some((r) => r.inferredRoom),
          count: rows.length,
        };
      })
      .filter((day) => day.count > 0)
      .reverse();
  }, [room, usageRecords, appliances, roomId, todayKey, range.from]);

  if (!room) {
    return (
      <Screen statusBar="surface" withBack>
        <EmptyState
          icon="🚪"
          title="This room no longer exists"
          body="It may have been deleted or renamed on another device. Its past days still count in your home totals."
          primaryAction={{ label: 'See all rooms', onPress: () => navigation.navigate('Rooms') }}
        />
      </Screen>
    );
  }

  const live = liveRoomWatts(appliances, roomId);
  const liveText = liveWattsText(live);
  const basis = row ? basisOf(row) : 'none';
  const phrase = periodPhrase(period);
  const anyOn = inRoom.some((a) => a.isActive);
  const roomGoals = goalsForScope(goals, scope);
  const roomChallenges = challengesForScope(challenges, scope);
  const roomReminders = reminders.filter((reminder) => reminder.roomId === roomId);
  const movingAppliance = moving ? appliances.find((a) => a.id === moving) : undefined;

  const loggedPoints = series.filter((p) => p.kWh !== null);
  const measuredPoints = loggedPoints.filter((p) => p.source && p.source !== 'estimate').length;
  const chartLabel = loggedPoints.length === 0
    ? `No days recorded in the last ${chartDays} days`
    : `${room.name} daily use over the last ${chartDays} days: ${loggedPoints.length} days recorded, ` +
      `${measuredPoints} of them logged or measured for this room.`;

  const setAll = async (isActive: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const changed = await setAppliancesActive(inRoom.map((a) => a.id), isActive);
      toast.success(changed > 0
        ? `${changed} device${changed === 1 ? '' : 's'} in ${room.name} switched ${isActive ? 'on' : 'off'}`
        : `Everything in ${room.name} was already ${isActive ? 'on' : 'off'}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update the devices.');
    } finally {
      setBusy(false);
    }
  };

  const moveTo = async (applianceId: string, targetRoomId: string | null) => {
    if (targetRoomId === roomId) { setMoving(null); return; }
    try {
      await setApplianceRoom(applianceId, targetRoomId);
      const target = targetRoomId ? rooms.find((r) => r.id === targetRoomId)?.name : undefined;
      toast.success(target ? `Moved to ${target}` : 'Device no longer in a room');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not move the device.');
    } finally {
      setMoving(null);
    }
  };

  const openGoals = (create: boolean) =>
    navigation.navigate('Goals', { screen: 'Progress', params: { scope, create } });
  const openChallenges = () =>
    navigation.navigate('Goals', { screen: 'Challenges', params: { scope, create: true } });

  return (
    <Screen withBack>
      <HeroHeader
        withBack
        eyebrow={floor ? floor.name.toUpperCase() : 'ROOM'}
        title={room.name}
        subtitle={`${inRoom.length} device${inRoom.length === 1 ? '' : 's'}${liveText ? ` · ${liveText}` : ''}`}
        variant="volt"
      >
        <Segmented
          onDark
          style={s.periods}
          value={period}
          onChange={setPeriod}
          options={SPACE_PERIODS.map((item) => ({ key: item.key, label: item.label }))}
        />
        <GlassPanel style={s.summary}>
          <View
            style={s.flex}
            accessible
            accessibilityLabel={`${room.name} ${phrase}: ${formatEnergy(row?.kWh ?? 0)}, ${formatCost(row?.cost ?? 0, settings.currency)}, ${formatShare(row?.share ?? 0)} of the home. ${coverageText(row ?? { days: 0, measuredDays: 0, estimateDays: 0 })}`}
          >
            <Text style={s.summaryLabel}>{phrase}</Text>
            <Text style={s.summaryValue}>{formatEnergy(row?.kWh ?? 0)}</Text>
            <Text style={s.summarySub}>
              {formatCost(row?.cost ?? 0, settings.currency)} · {formatShare(row?.share ?? 0)} of home
            </Text>
            <Text style={s.summarySub}>{coverageText(row ?? { days: 0, measuredDays: 0, estimateDays: 0 })}</Text>
          </View>
          <BasisPill basis={basis} onDark />
        </GlassPanel>
      </HeroHeader>

      {row?.inferred ? (
        <Text style={s.note}>Some older days are placed in this room from today’s layout, because they were logged before rooms existed.</Text>
      ) : null}

      <View style={s.body}>
        <Card title="Day by day" subtitle={`Last ${chartDays} days · dashed line is this room’s usual day`} icon="chart-areaspline" tone="info">
          {loggedPoints.length === 0 ? (
            <Text style={s.muted}>No days recorded yet. Log a day and this room’s share appears here.</Text>
          ) : chartDays <= 7 ? (
            <>
              <BarChart
                accessibilityLabel={chartLabel}
                formatValue={(v) => v.toFixed(1)}
                data={series.map((p) => ({
                  label: format(p.date, 'EEE'),
                  value: p.kWh,
                  // Logged or measured days in the room's colour; estimated ones muted
                  color: p.source && p.source !== 'estimate' ? colors.primary : colors.textMuted,
                }))}
              />
              <View style={s.legend}>
                <View style={[s.legendDot, { backgroundColor: colors.primary }]} />
                <Text style={s.legendText}>Logged or measured</Text>
                <View style={[s.legendDot, { backgroundColor: colors.textMuted }]} />
                <Text style={s.legendText}>Estimate</Text>
              </View>
            </>
          ) : (
            <>
              <AreaChart
                accessibilityLabel={chartLabel}
                formatValue={formatEnergy}
                data={series.map((p) => ({ label: format(p.date, 'd MMM'), value: p.kWh, reference: p.baseline }))}
              />
              <Text style={s.muted}>{measuredPoints} of {loggedPoints.length} recorded days logged or measured for this room; the rest are estimates.</Text>
            </>
          )}
        </Card>

        <Card
          title="Devices"
          subtitle={inRoom.length === 0 ? 'Nothing in this room yet' : `${inRoom.filter((a) => a.isActive).length} of ${inRoom.length} switched on`}
          icon="power-plug-outline"
          tone="primary"
          action={inRoom.length > 0 ? {
            label: anyOn ? 'Turn all off' : 'Turn all on',
            hint: anyOn ? 'Pauses every device in this room' : 'Switches every device in this room back on',
            onPress: () => setAll(!anyOn),
          } : undefined}
        >
          {inRoom.map((appliance, index) => {
            const meta = categoryMeta(appliance.category);
            const at = appliance.measuredAt ? Date.parse(appliance.measuredAt) : NaN;
            const fresh = typeof appliance.measuredWatts === 'number' && Number.isFinite(at) && Date.now() - at <= LIVE_READING_MAX_AGE_MS;
            const subtitle = [
              `${appliance.quantity > 1 ? `${appliance.quantity} × ` : ''}${appliance.powerRating} W · usually ${formatHours(appliance.hoursPerDay)}`,
              fresh ? `${Math.round(appliance.measuredWatts!)} W now (plug)` : appliance.isActive ? `≈ ${formatEnergy(applianceDailyKwh(appliance))}/day (estimate)` : 'Paused',
            ].join(' · ');
            return (
              <View key={`device-${appliance.id}`} style={[s.device, index < inRoom.length - 1 && s.deviceDivider]}>
                <ListRow
                  icon={meta.icon}
                  tone={meta.tone}
                  title={appliance.name}
                  subtitle={subtitle}
                  right={<Toggle value={appliance.isActive} onValueChange={() => toggleAppliance(appliance.id)} label={`${appliance.name} switched on`} />}
                  last
                />
                <View style={s.deviceActions}>
                  <AccessibleTouchable label={`Move ${appliance.name} to another room`} onPress={() => setMoving(appliance.id)} style={s.linkButton}>
                    <Text style={s.linkText}>Move</Text>
                  </AccessibleTouchable>
                  <AccessibleTouchable label={`Edit ${appliance.name}`} onPress={() => navigation.navigate('EditAppliance', { applianceId: appliance.id })} style={s.linkButton}>
                    <Text style={s.linkText}>Edit</Text>
                  </AccessibleTouchable>
                </View>
              </View>
            );
          })}
          <View style={s.buttonRow}>
            <Button label="Add appliance here" icon="plus" size="sm" variant="secondary" onPress={() => navigation.navigate('AddAppliance', { roomId })} />
            {inRoom.length > 0 ? (
              <Button label="Log this room" icon="pencil-outline" size="sm" onPress={() => navigation.navigate('DailyLog', { roomId })} hint="Confirm how long this room's devices ran" />
            ) : null}
          </View>
        </Card>
      </View>

      <SectionHeader title="History" subtitle={`Days with usage in ${room.name}`} />
      <View style={s.body}>
        <Card padded>
          {history.length === 0 ? (
            <Text style={s.muted}>Nothing recorded for this room recently.</Text>
          ) : history.map((day, index) => (
            <ListRow
              key={`day-${day.key}`}
              title={day.key === todayKey ? 'Today' : format(parseDayKey(day.key), 'EEE d MMM')}
              subtitle={day.inferred ? 'Room from today’s layout' : undefined}
              right={(
                <View style={s.rowRight}>
                  <Text style={s.rowValue}>{formatEnergy(day.kWh)}</Text>
                  <BasisPill basis={day.basis} />
                </View>
              )}
              last={index === history.length - 1}
            />
          ))}
        </Card>
      </View>

      <SectionHeader title="Goals for this room" subtitle="Limits and challenges that only count this room" />
      <View style={s.body}>
        <Card padded>
          {roomGoals.length === 0 && roomChallenges.length === 0 ? (
            <Text style={s.muted}>No goals for {room.name} yet.</Text>
          ) : null}
          {roomGoals.map((goal) => (
            <View key={`goal-${goal.id}`} style={s.goal}>
              <View style={s.goalTop}>
                <Text style={s.goalTitle} numberOfLines={1}>{goalTitle(goal)}</Text>
                {goal.status ? <Text style={s.goalStatus}>{GOAL_STATUS_LABEL[goal.status]}</Text> : null}
              </View>
              <ProgressBar
                progress={goal.target > 0 ? goal.currentValue / goal.target : 0}
                tone={goal.status === 'over' || goal.status === 'missed' ? 'danger' : goal.status === 'at-risk' ? 'warning' : 'primary'}
                label={`${goalTitle(goal)}: ${goalProgressText(goal, settings)}`}
              />
              <Text style={s.muted}>{goalProgressText(goal, settings)}</Text>
            </View>
          ))}
          {roomChallenges.map((challenge) => (
            <ListRow
              key={`challenge-${challenge.id}`}
              icon="flag-checkered"
              tone="warning"
              title={challenge.title}
              subtitle={challenge.isCompleted ? 'Completed' : `${Math.round(challenge.currentProgress * 10) / 10} of ${challenge.target}`}
              last
            />
          ))}
          <View style={s.buttonRow}>
            <Button label="Set a room goal" icon="target" size="sm" onPress={() => openGoals(true)} />
            <Button label="Room challenge" icon="flag-outline" size="sm" variant="secondary" onPress={openChallenges} />
          </View>
        </Card>

        <Card padded>
          <ListRow
            icon="bell-outline"
            tone="warning"
            title="Room reminders"
            subtitle={roomReminders.length === 0 ? `Nothing set for ${room.name}` : `${roomReminders.length} reminder${roomReminders.length === 1 ? '' : 's'} for ${room.name}`}
            hint="Opens reminders for this room"
            onPress={() => navigation.navigate('Account', { screen: 'Reminders', params: { roomId } })}
            last
          />
        </Card>
      </View>

      <Sheet
        visible={Boolean(movingAppliance)}
        onClose={() => setMoving(null)}
        title={`Move ${movingAppliance?.name ?? 'device'}`}
        subtitle="Past days stay in this room; new days count where you move it."
      >
        {movingAppliance ? (
          <RoomPicker value={movingAppliance.roomId ?? null} onChange={(id) => moveTo(movingAppliance.id, id)} />
        ) : null}
      </Sheet>
    </Screen>
  );
};

const createStyles = (c: ThemeColors) => StyleSheet.create({
  flex: { flex: 1 },
  periods: { marginTop: 18 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  summaryLabel: { ...Typography.labelSmall, color: c.textOnDarkSub, textTransform: 'uppercase' },
  summaryValue: { ...Typography.displayMedium, color: c.textOnDark, fontVariant: ['tabular-nums'], marginTop: 2 },
  summarySub: { ...Typography.bodySmall, color: c.textOnDarkSub, marginTop: 2 },
  note: { ...Typography.bodySmall, color: c.textMuted, fontStyle: 'italic', paddingHorizontal: Spacing.page, marginTop: 14 },

  body: { paddingHorizontal: Spacing.page, marginTop: 16, gap: 14 },
  muted: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 6 },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { ...Typography.bodySmall, color: c.textSecondary, marginRight: 10 },

  device: { paddingBottom: 4 },
  deviceDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.divider },
  deviceActions: { flexDirection: 'row', gap: 4, marginLeft: 50, marginTop: -6 },
  linkButton: { paddingHorizontal: 8 },
  linkText: { ...Typography.label, color: c.primaryText },
  buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },

  rowRight: { alignItems: 'flex-end', gap: 4 },
  rowValue: { ...Typography.statSmall, color: c.text, fontVariant: ['tabular-nums'] },

  goal: { gap: 6, paddingVertical: 8 },
  goalTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  goalTitle: { ...Typography.label, fontSize: 15, color: c.text, flex: 1 },
  goalStatus: { ...Typography.labelSmall, color: c.textSecondary },
});

export default RoomDetailScreen;
