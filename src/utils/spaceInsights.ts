/**
 * Helpers the insight screens (Dashboard, Trends, Reports, Impact, Hybrid) share to show numbers
 * for the selected room or floor: the totals of one scope, the "By room" share rows and a period
 * summary that falls back to the usual-hours profile when nothing is recorded yet. Pure (no
 * store, no React); every number comes from the records or the appliance profile.
 */
import { Appliance, AppSettings, Floor, Room, SpaceScope, UsageRecord } from '../types';
import { addDayKey, isMeasured, normalizeRecords, summarizeRange, typicalDailyKwh } from './analytics';
import {
  appliancesInScope,
  REMOVED_ROOM,
  roomProfile,
  scopeRecords,
  SpaceBreakdown,
  spaceBreakdown,
  SpaceProfile,
  SpaceTotals,
  UNASSIGNED,
  UNEXPLAINED,
} from './spaces';

type Rates = Pick<AppSettings, 'electricityRate' | 'co2Factor'>;

export interface InsightContext {
  appliances: Appliance[];
  rooms: Room[];
  floors: Floor[];
  settings: Rates;
}

/** Below this the meter gap is rounding of stored totals, not usage. */
export const UNEXPLAINED_MIN_KWH = 0.005;
/** Below this a room's share is not worth a slice. */
const EPSILON = 1e-6;

export const UNEXPLAINED_LABEL = 'Not explained by your devices';

/** The last `days` days ending `todayKey` (inclusive). */
export const lastDays = (days: number, todayKey: string) => ({ from: addDayKey(todayKey, -(days - 1)), to: todayKey });

/** Whole-home, floor or room totals picked out of a breakdown (null if the room/floor is gone). */
export const totalsForScope = (breakdown: SpaceBreakdown, scope: SpaceScope): SpaceTotals | null => {
  if (scope.kind === 'room') return breakdown.rooms.find((row) => row.id === scope.roomId) ?? null;
  if (scope.kind === 'floor') return breakdown.floors.find((row) => row.id === scope.floorId) ?? null;
  return breakdown.home;
};

/** True when the meter gap is real usage worth a line (not rounding). */
export const showUnexplained = (breakdown: SpaceBreakdown): boolean =>
  Math.abs(breakdown.unexplained.kWh) >= UNEXPLAINED_MIN_KWH;

/**
 * Room names as shown in lists: room names are only unique per floor, so a name used twice gets
 * its floor added ("Bedroom · First floor").
 */
export const roomDisplayNames = (rooms: Room[], floors: Floor[]): Map<string, string> => {
  const counts = new Map<string, number>();
  rooms.forEach((room) => counts.set(room.name.toLowerCase(), (counts.get(room.name.toLowerCase()) ?? 0) + 1));
  return new Map(rooms.map((room) => {
    const floor = floors.find((item) => item.id === room.floorId);
    const shared = (counts.get(room.name.toLowerCase()) ?? 0) > 1;
    return [room.id, shared && floor ? `${room.name} · ${floor.name}` : room.name];
  }));
};

/** Basis parts of a row (what BasisPill's basisOf reads). */
export type BasisParts = Pick<SpaceTotals, 'loggedKwh' | 'plugKwh' | 'estimateKwh'>
  & Partial<Pick<SpaceTotals, 'measuredDays' | 'estimateDays' | 'days'>>;

export interface ShareRow {
  /** Unique React key. */
  key: string;
  /** Room id, or a bucket id (UNASSIGNED / REMOVED_ROOM / UNEXPLAINED / 'other'). */
  id: string;
  kind: 'room' | 'other' | 'unassigned' | 'removed' | 'unexplained';
  name: string;
  kWh: number;
  cost: number;
  /** 0..1 of the home total. */
  share: number;
  /** Where the number came from; null for the meter gap (labelled on its own). */
  basis: BasisParts | null;
  /** Placed in a room using today's layout (history from before rooms). */
  inferred: boolean;
}

/**
 * Rows for a "By room" card from recorded days: the biggest rooms, the rest as "Other rooms",
 * then Unassigned, Removed room and the meter gap. Rows with no usage are left out.
 */
export const breakdownShareRows = (breakdown: SpaceBreakdown, names: Map<string, string>, limit = 5): ShareRow[] => {
  const homeKwh = breakdown.home.kWh;
  const share = (kWh: number) => (homeKwh > EPSILON ? kWh / homeKwh : 0);
  const used = breakdown.rooms.filter((row) => row.kWh > EPSILON).sort((a, b) => b.kWh - a.kWh);
  const rows: ShareRow[] = used.slice(0, limit).map((row) => ({
    key: `room-${row.id}`, id: row.id, kind: 'room', name: names.get(row.id) ?? row.name,
    kWh: row.kWh, cost: row.cost, share: share(row.kWh), basis: row, inferred: row.inferred,
  }));
  const rest = used.slice(limit);
  if (rest.length > 0) {
    const sum = (pick: (row: SpaceTotals) => number) => rest.reduce((total, row) => total + pick(row), 0);
    rows.push({
      key: 'bucket-other', id: 'other', kind: 'other',
      name: `${rest.length} other ${rest.length === 1 ? 'room' : 'rooms'}`,
      kWh: sum((row) => row.kWh), cost: sum((row) => row.cost), share: share(sum((row) => row.kWh)),
      basis: { loggedKwh: sum((row) => row.loggedKwh), plugKwh: sum((row) => row.plugKwh), estimateKwh: sum((row) => row.estimateKwh) },
      inferred: rest.some((row) => row.inferred),
    });
  }
  if (breakdown.unassigned && breakdown.unassigned.kWh > EPSILON) {
    const row = breakdown.unassigned;
    rows.push({
      key: `bucket-${UNASSIGNED}`, id: UNASSIGNED, kind: 'unassigned', name: 'Unassigned',
      kWh: row.kWh, cost: row.cost, share: share(row.kWh), basis: row, inferred: false,
    });
  }
  if (breakdown.removed && breakdown.removed.kWh > EPSILON) {
    const row = breakdown.removed;
    rows.push({
      key: `bucket-${REMOVED_ROOM}`, id: REMOVED_ROOM, kind: 'removed', name: 'Removed room',
      kWh: row.kWh, cost: row.cost, share: share(row.kWh), basis: row, inferred: false,
    });
  }
  if (showUnexplained(breakdown)) {
    rows.push({
      key: `bucket-${UNEXPLAINED}`, id: UNEXPLAINED, kind: 'unexplained', name: UNEXPLAINED_LABEL,
      kWh: breakdown.unexplained.kWh, cost: breakdown.unexplained.cost, share: share(breakdown.unexplained.kWh),
      basis: null, inferred: false,
    });
  }
  return rows;
};

/** Same rows from the usual-hours profile (a typical month, always an estimate). */
export const profileShareRows = (profile: SpaceProfile, names: Map<string, string>, limit = 5): ShareRow[] => {
  const estimate = (kWh: number): BasisParts => ({ loggedKwh: 0, plugKwh: 0, estimateKwh: kWh });
  const used = profile.rooms.filter((row) => row.monthlyKwh > EPSILON).sort((a, b) => b.monthlyKwh - a.monthlyKwh);
  const rows: ShareRow[] = used.slice(0, limit).map((row) => ({
    key: `room-${row.id}`, id: row.id, kind: 'room', name: names.get(row.id) ?? row.name,
    kWh: row.monthlyKwh, cost: row.monthlyCost, share: row.share, basis: estimate(row.monthlyKwh), inferred: false,
  }));
  const rest = used.slice(limit);
  if (rest.length > 0) {
    const kWh = rest.reduce((total, row) => total + row.monthlyKwh, 0);
    rows.push({
      key: 'bucket-other', id: 'other', kind: 'other',
      name: `${rest.length} other ${rest.length === 1 ? 'room' : 'rooms'}`,
      kWh, cost: rest.reduce((total, row) => total + row.monthlyCost, 0),
      share: rest.reduce((total, row) => total + row.share, 0), basis: estimate(kWh), inferred: false,
    });
  }
  if (profile.unassigned && profile.unassigned.monthlyKwh > EPSILON) {
    const row = profile.unassigned;
    rows.push({
      key: `bucket-${UNASSIGNED}`, id: UNASSIGNED, kind: 'unassigned', name: 'Unassigned',
      kWh: row.monthlyKwh, cost: row.monthlyCost, share: row.share, basis: estimate(row.monthlyKwh), inferred: false,
    });
  }
  return rows;
};

export interface ScopeSummary {
  kWh: number;
  cost: number;
  co2: number;
  /** Days in the window. */
  days: number;
  /** Days in the window with a record (0 → the numbers are a typical month from the profile). */
  recordedDays: number;
  /** Days logged, metered or measured by plugs for everything in the scope. */
  measuredDays: number;
  /** No record in the window: a typical month from usual hours instead. */
  fromProfile: boolean;
  /** Basis of the numbers (feed to basisOf). */
  basis: BasisParts;
  inferred: boolean;
}

/**
 * Energy, cost and CO₂ of a scope over from..to: from the scope's records (scopeRecords +
 * summarizeRange) when the window has any, otherwise a typical month of the scope's appliances
 * at their usual hours, labelled as an estimate.
 */
export const scopeSummary = (
  records: UsageRecord[], scope: SpaceScope, ctx: InsightContext, from: string, to: string,
): ScopeSummary => {
  const breakdown = spaceBreakdown(records, { from, to, ...ctx });
  const totals = totalsForScope(breakdown, scope);
  if (breakdown.home.days > 0 && totals) {
    const summary = summarizeRange(scopeRecords(records, scope, ctx), from, to, ctx.settings);
    return {
      kWh: summary.kWh, cost: summary.cost, co2: summary.co2,
      days: summary.days, recordedDays: summary.recordedDays, measuredDays: summary.measuredDays,
      fromProfile: false, basis: totals, inferred: totals.inferred,
    };
  }
  const profile = roomProfile(ctx.appliances, ctx.rooms, ctx.floors, ctx.settings);
  const row = scope.kind === 'room'
    ? profile.rooms.find((item) => item.id === scope.roomId)
    : scope.kind === 'floor' ? profile.floors.find((item) => item.id === scope.floorId) : null;
  const month = row ?? (scope.kind === 'home' ? profile.home : null);
  const kWh = month?.monthlyKwh ?? 0;
  return {
    kWh, cost: month?.monthlyCost ?? 0, co2: month?.monthlyCo2 ?? 0,
    days: 30, recordedDays: 0, measuredDays: 0, fromProfile: true,
    basis: { loggedKwh: 0, plugKwh: 0, estimateKwh: kWh, days: kWh > 0 ? 30 : 0 },
    inferred: false,
  };
};

export interface ScopedTypicalDay {
  kWh: number;
  /** Measured days the average is based on (0 → profile estimate). */
  measuredDays: number;
}

/**
 * A normal day for a scope, as typicalDailyKwh sees it: the average of the last 14 measured days
 * when there are at least 3, otherwise the scope's appliances at their usual hours.
 */
export const scopedTypicalDay = (records: UsageRecord[], scope: SpaceScope, ctx: InsightContext): ScopedTypicalDay => {
  const scoped = scopeRecords(records, scope, ctx);
  const measured = normalizeRecords(scoped).filter(isMeasured).slice(-14).length;
  return {
    kWh: typicalDailyKwh(scoped, appliancesInScope(scope, ctx.appliances, ctx.rooms)),
    measuredDays: measured >= 3 ? measured : 0,
  };
};
