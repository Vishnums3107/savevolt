/**
 * Small display helpers shared by the Rooms, Room detail and Floor detail screens: the period
 * selector, the room icon list and the wording for coverage, live watts and goals. Pure (no
 * store, no React) so the screens stay about layout.
 */
import { AppSettings, Challenge, GoalStatus, SpaceScope, UserGoal } from '../types';
import { addDayKey } from './analytics';
import { formatCost, formatEnergy } from './energy';
import { LiveRoomWatts, sameScope, SpaceTotals } from './spaces';

export type SpacePeriod = 'today' | 'week' | 'month';

export const SPACE_PERIODS: { key: SpacePeriod; label: string; days: number }[] = [
  { key: 'today', label: 'Today', days: 1 },
  { key: 'week', label: '7 days', days: 7 },
  { key: 'month', label: '30 days', days: 30 },
];

/** The days a period covers, ending today (inclusive). */
export const periodRange = (period: SpacePeriod, todayKey: string) => {
  const days = SPACE_PERIODS.find((item) => item.key === period)?.days ?? 7;
  return { from: addDayKey(todayKey, -(days - 1)), to: todayKey, days };
};

/** What "the period" reads as in a sentence ("today", "the last 7 days"). */
export const periodPhrase = (period: SpacePeriod): string =>
  period === 'today' ? 'today' : `the last ${SPACE_PERIODS.find((item) => item.key === period)?.days ?? 7} days`;

/** Icons a user can give a room (MaterialCommunityIcons names). */
export const ROOM_ICONS: { name: string; label: string }[] = [
  { name: 'sofa', label: 'Living room' },
  { name: 'bed', label: 'Bedroom' },
  { name: 'fridge', label: 'Kitchen' },
  { name: 'silverware-fork-knife', label: 'Dining' },
  { name: 'shower', label: 'Bathroom' },
  { name: 'washing-machine', label: 'Laundry' },
  { name: 'desk', label: 'Office' },
  { name: 'teddy-bear', label: 'Kids' },
  { name: 'television', label: 'TV room' },
  { name: 'door', label: 'Hall' },
  { name: 'stairs', label: 'Stairs' },
  { name: 'garage', label: 'Garage' },
  { name: 'flower', label: 'Garden' },
  { name: 'dumbbell', label: 'Gym' },
  { name: 'tools', label: 'Workshop' },
  { name: 'home-outline', label: 'Other' },
];

export const DEFAULT_ROOM_ICON = 'door';

export const formatShare = (share: number): string => {
  const pct = share * 100;
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
};

/**
 * How much of a total rests on real data, e.g. "5 of 7 days logged or measured · 2 estimated".
 * Never claims coverage that is not there.
 */
export const coverageText = (totals: Pick<SpaceTotals, 'days' | 'measuredDays' | 'estimateDays'>): string => {
  if (totals.days === 0) return 'No days recorded yet';
  if (totals.measuredDays === totals.days) {
    return totals.days === 1 ? 'Logged or measured' : `All ${totals.days} days logged or measured`;
  }
  if (totals.measuredDays === 0) {
    return totals.days === 1 ? 'Estimated from usual hours' : `${totals.days} days, all estimated from usual hours`;
  }
  return `${totals.measuredDays} of ${totals.days} days logged or measured · ${totals.estimateDays} estimated`;
};

const watts = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)} kW` : `${Math.round(value)} W`);

/** "Now 1.2 kW (measured)" style line for a room's current draw; null when nothing is on. */
export const liveWattsText = (live: LiveRoomWatts): string | null => {
  if (live.total === 0 || live.watts <= 0) return null;
  if (live.measured > 0 && live.estimateWatts <= 0) return `Now ${watts(live.measuredWatts)}, measured`;
  if (live.measured > 0) return `Now ${watts(live.watts)} (${watts(live.measuredWatts)} measured, rest estimated)`;
  return `Now about ${watts(live.estimateWatts)} if everything switched on is running (estimate)`;
};

/** Short form for cards: "≈ 1.2 kW now" / "1.2 kW now". */
export const liveWattsShort = (live: LiveRoomWatts): string | null => {
  if (live.total === 0 || live.watts <= 0) return null;
  return `${live.estimateWatts > 0 ? '≈ ' : ''}${watts(live.watts)} now`;
};

export const GOAL_STATUS_LABEL: Record<GoalStatus, string> = {
  'on-track': 'On track',
  'at-risk': 'At risk',
  over: 'Over the limit',
  achieved: 'Achieved',
  missed: 'Missed',
};

const GOAL_TYPE_LABEL: Record<UserGoal['type'], string> = {
  consumption: 'Energy limit',
  cost: 'Cost limit',
  co2: 'CO₂ limit',
};

export const goalTitle = (goal: UserGoal): string => goal.title?.trim() || GOAL_TYPE_LABEL[goal.type];

/** "12.40 kWh of 30.00 kWh" in the goal's own unit. */
export const goalProgressText = (goal: UserGoal, settings: Pick<AppSettings, 'currency'>): string => {
  const value = (amount: number) => (goal.type === 'consumption'
    ? formatEnergy(amount)
    : goal.type === 'cost' ? formatCost(amount, settings.currency) : `${amount.toFixed(1)} kg CO₂`);
  return `${value(goal.currentValue)} of ${value(goal.target)}`;
};

/** Goals whose scope is exactly this room or floor. */
export const goalsForScope = (goals: UserGoal[], scope: SpaceScope): UserGoal[] =>
  goals.filter((goal) => goal.scope && sameScope(goal.scope, scope));

/** Energy/cost challenges whose scope is exactly this room or floor. */
export const challengesForScope = (challenges: Challenge[], scope: SpaceScope): Challenge[] =>
  challenges.filter((challenge) => challenge.scope && sameScope(challenge.scope, scope));
