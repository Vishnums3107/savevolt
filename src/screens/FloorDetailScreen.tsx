import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { format } from 'date-fns';
import { useEnergy } from '../context/EnergyContext';
import { ThemeColors, useTheme, useThemedStyles } from '../context/ThemeContext';
import { Spacing, Typography } from '../theme';
import {
  AreaChart, BarChart, Button, Card, GlassPanel, HeroHeader, IconBubble, ListRow, ProgressBar, Screen, SectionHeader,
  Segmented,
} from '../components/ui';
import AccessibleTouchable from '../components/AccessibleTouchable';
import EmptyState from '../components/EmptyState';
import BasisPill, { BASIS_LABELS, basisOf } from '../components/BasisPill';
import { dailySeries, dayKey } from '../utils/analytics';
import { formatCost, formatEnergy } from '../utils/energy';
import { liveRoomWatts, scopeRecords, spaceBreakdown } from '../utils/spaces';
import {
  challengesForScope, coverageText, DEFAULT_ROOM_ICON, formatShare, GOAL_STATUS_LABEL, goalProgressText, goalsForScope,
  goalTitle, liveWattsShort, periodPhrase, periodRange, SPACE_PERIODS, SpacePeriod,
} from '../utils/spacesView';
import { SpaceScope } from '../types';

interface FloorDetailScreenProps {
  navigation: { navigate: (screen: string, params?: object) => void; goBack?: () => void };
  route?: { params?: { floorId?: string } };
}

/**
 * One floor: its usage for a period (the sum of its rooms, labelled by basis), its rooms ranked
 * by use, a daily chart and the goals that cover the floor.
 */
const FloorDetailScreen = ({ navigation, route }: FloorDetailScreenProps) => {
  const { appliances, usageRecords, rooms, floors, goals, challenges, settings } = useEnergy(
    'appliances', 'usageRecords', 'rooms', 'floors', 'goals', 'challenges', 'settings',
  );
  const s = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [period, setPeriod] = useState<SpacePeriod>('week');

  const floorId = route?.params?.floorId ?? '';
  const floor = floors.find((f) => f.id === floorId);
  const todayKey = dayKey(new Date());
  const range = periodRange(period, todayKey);
  const scope = useMemo<SpaceScope>(() => ({ kind: 'floor', floorId }), [floorId]);

  const breakdown = useMemo(
    () => spaceBreakdown(usageRecords, { from: range.from, to: range.to, appliances, rooms, floors, settings }),
    [usageRecords, range.from, range.to, appliances, rooms, floors, settings],
  );
  const row = breakdown.floors.find((f) => f.id === floorId);
  const ranked = useMemo(() => [...(row?.rooms ?? [])].sort((a, b) => b.kWh - a.kWh), [row]);

  const chartDays = Math.max(range.days, 7);
  const series = useMemo(() => {
    if (!floor) return [];
    return dailySeries(scopeRecords(usageRecords, scope, { appliances, rooms, floors, settings }), chartDays, todayKey);
  }, [floor, usageRecords, scope, appliances, rooms, floors, settings, chartDays, todayKey]);

  if (!floor) {
    return (
      <Screen statusBar="surface" withBack>
        <EmptyState
          icon="🏢"
          title="This floor no longer exists"
          body="It may have been deleted on another device. Its rooms and their history are still in your home."
          primaryAction={{ label: 'See all rooms', onPress: () => navigation.navigate('Rooms') }}
        />
      </Screen>
    );
  }

  const phrase = periodPhrase(period);
  const totals = row ?? { kWh: 0, cost: 0, share: 0, days: 0, measuredDays: 0, estimateDays: 0, loggedKwh: 0, plugKwh: 0, estimateKwh: 0 };
  const floorGoals = goalsForScope(goals, scope);
  const floorChallenges = challengesForScope(challenges, scope);
  const deviceCount = appliances.filter((a) => ranked.some((r) => r.id === a.roomId)).length;

  const recorded = series.filter((p) => p.kWh !== null);
  const measured = recorded.filter((p) => p.source && p.source !== 'estimate').length;
  const chartLabel = recorded.length === 0
    ? `No days recorded in the last ${chartDays} days`
    : `${floor.name} daily use over the last ${chartDays} days: ${recorded.length} days recorded, ${measured} logged or measured for every room.`;

  return (
    <Screen withBack>
      <HeroHeader
        withBack
        eyebrow="FLOOR"
        title={floor.name}
        subtitle={`${ranked.length} room${ranked.length === 1 ? '' : 's'} · ${deviceCount} device${deviceCount === 1 ? '' : 's'}`}
        variant="grape"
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
            accessibilityLabel={`${floor.name} ${phrase}: ${formatEnergy(totals.kWh)}, ${formatCost(totals.cost, settings.currency)}, ${formatShare(totals.share)} of the home. ${coverageText(totals)}`}
          >
            <Text style={s.summaryLabel}>{phrase}</Text>
            <Text style={s.summaryValue}>{formatEnergy(totals.kWh)}</Text>
            <Text style={s.summarySub}>{formatCost(totals.cost, settings.currency)} · {formatShare(totals.share)} of home</Text>
            <Text style={s.summarySub}>{coverageText(totals)}</Text>
          </View>
          <BasisPill basis={basisOf(totals)} onDark />
        </GlassPanel>
      </HeroHeader>

      {row?.inferred ? (
        <Text style={s.note}>Some older days are placed on this floor from today’s room layout.</Text>
      ) : null}

      <SectionHeader title="Rooms by use" subtitle={`Share of ${floor.name}, ${phrase}`} action={{ label: 'Manage', onPress: () => navigation.navigate('Rooms') }} />
      <View style={s.body}>
        <Card padded>
          {ranked.length === 0 ? (
            <Text style={s.muted}>No rooms on this floor yet. Add them from Rooms & floors.</Text>
          ) : ranked.map((room, index) => {
            const share = totals.kWh > 0 ? room.kWh / totals.kWh : 0;
            const basis = basisOf(room);
            const icon = rooms.find((r) => r.id === room.id)?.icon || DEFAULT_ROOM_ICON;
            const live = liveWattsShort(liveRoomWatts(appliances, room.id));
            return (
              <AccessibleTouchable
                key={`rank-${room.id}`}
                label={`${index + 1}. ${room.name}: ${formatEnergy(room.kWh)}, ${formatShare(share)} of this floor${basis === 'none' ? '' : `, ${BASIS_LABELS[basis]}`}`}
                hint="Opens the room"
                onPress={() => navigation.navigate('RoomDetail', { roomId: room.id })}
                style={[s.rank, index < ranked.length - 1 && s.rankDivider]}
              >
                <View style={s.rankTop}>
                  <Text style={s.rankNumber}>{index + 1}</Text>
                  <IconBubble icon={icon} size={34} />
                  <View style={s.flex}>
                    <Text style={s.rankName} numberOfLines={1}>{room.name}</Text>
                    {live ? <Text style={s.rankMeta}>{live}</Text> : null}
                  </View>
                  <View style={s.rowRight}>
                    <Text style={s.rowValue}>{formatEnergy(room.kWh)}</Text>
                    <BasisPill basis={basis} />
                  </View>
                </View>
                <ProgressBar progress={share} height={5} style={s.rankBar} />
              </AccessibleTouchable>
            );
          })}
        </Card>

        <Card title="Day by day" subtitle={`Last ${chartDays} days · all rooms on this floor`} icon="chart-areaspline" tone="accent">
          {recorded.length === 0 ? (
            <Text style={s.muted}>No days recorded yet.</Text>
          ) : chartDays <= 7 ? (
            <>
              <BarChart
                accessibilityLabel={chartLabel}
                formatValue={(v) => v.toFixed(1)}
                data={series.map((p) => ({
                  label: format(p.date, 'EEE'),
                  value: p.kWh,
                  color: p.source && p.source !== 'estimate' ? colors.accent : colors.textMuted,
                }))}
              />
              <View style={s.legend}>
                <View style={[s.legendDot, { backgroundColor: colors.accent }]} />
                <Text style={s.legendText}>Logged or measured</Text>
                <View style={[s.legendDot, { backgroundColor: colors.textMuted }]} />
                <Text style={s.legendText}>Estimate</Text>
              </View>
            </>
          ) : (
            <>
              <AreaChart
                accessibilityLabel={chartLabel}
                color={colors.accent}
                formatValue={formatEnergy}
                data={series.map((p) => ({ label: format(p.date, 'd MMM'), value: p.kWh, reference: p.baseline }))}
              />
              <Text style={s.muted}>{measured} of {recorded.length} recorded days logged or measured for every room; the rest include estimates.</Text>
            </>
          )}
        </Card>
      </View>

      <SectionHeader title="Goals for this floor" subtitle="Limits and challenges that only count this floor" />
      <View style={s.body}>
        <Card padded>
          {floorGoals.length === 0 && floorChallenges.length === 0 ? (
            <Text style={s.muted}>No goals for {floor.name} yet.</Text>
          ) : null}
          {floorGoals.map((goal) => (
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
          {floorChallenges.map((challenge) => (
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
            <Button label="Set a floor goal" icon="target" size="sm" onPress={() => navigation.navigate('Goals', { screen: 'Progress', params: { scope, create: true } })} />
            <Button label="Floor challenge" icon="flag-outline" size="sm" variant="secondary" onPress={() => navigation.navigate('Goals', { screen: 'Challenges', params: { scope, create: true } })} />
          </View>
        </Card>
      </View>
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

  body: { paddingHorizontal: Spacing.page, gap: 14 },
  muted: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 6 },

  rank: { paddingVertical: 10 },
  rankDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.divider },
  rankTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rankNumber: { ...Typography.label, color: c.textMuted, width: 16, textAlign: 'center' },
  rankName: { ...Typography.label, fontSize: 15, color: c.text },
  rankMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 1 },
  rankBar: { marginTop: 8, marginLeft: 26 },
  rowRight: { alignItems: 'flex-end', gap: 4 },
  rowValue: { ...Typography.statSmall, color: c.text, fontVariant: ['tabular-nums'] },

  legend: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { ...Typography.bodySmall, color: c.textSecondary, marginRight: 10 },

  goal: { gap: 6, paddingVertical: 8 },
  goalTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  goalTitle: { ...Typography.label, fontSize: 15, color: c.text, flex: 1 },
  goalStatus: { ...Typography.labelSmall, color: c.textSecondary },
  buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
});

export default FloorDetailScreen;
