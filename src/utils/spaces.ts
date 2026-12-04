/**
 * Spaces: rooms and floors.
 *
 * A home is divided into user-named rooms, optionally grouped into floors. Each appliance is in
 * at most one room; `Appliance.roomId` is the source of truth and `Room.appliances` is only a
 * compatibility copy rebuilt from it (older builds and backups still read that list).
 *
 * Every day record keeps a snapshot of the appliances as they were (including their roomId), so
 * history stays in the room it happened in even when an appliance moves later. Room numbers are
 * split from the same records as the whole-home numbers and always add back up to them:
 *   Σ rooms + unassigned + removed room + unexplained = home = Σ record.totalConsumption.
 * Each row says where it came from (smart plug, logged hours, or the profile estimate), so a room
 * never looks measured when it was not. Nothing here reads the store.
 */
import {
  Appliance,
  AppSettings,
  Floor,
  Room,
  SpaceScope,
  UsageRecord,
} from '../types';
import {
  applianceDailyKwh,
  isMeasured,
  normalizeRecords,
  recordSource,
  recordsInRange,
  toDayKey,
} from './analytics';

/** Bucket id: appliances without a room. */
export const UNASSIGNED = 'unassigned';
/** Bucket id: history whose room no longer exists. */
export const REMOVED_ROOM = 'removed';
/** Bucket id: rooms without a floor (only shown when the home has floors). */
export const NO_FLOOR = 'no-floor';
/** Bucket id: meter kWh not explained by device hours. */
export const UNEXPLAINED = 'unexplained';

export const MAX_SPACE_NAME = 40;
/** A smart-plug reading older than this is no longer "live". */
export const LIVE_READING_MAX_AGE_MS = 15 * 60 * 1000;

export const HOME_SCOPE: SpaceScope = { kind: 'home' };

type Rates = Pick<AppSettings, 'electricityRate' | 'co2Factor'>;

/** What scoped helpers need to know about the home right now. */
export interface SpaceContext {
  appliances: Appliance[];
  rooms: Room[];
  floors?: Floor[];
  settings: Rates;
}

// ─── Names, lookups and ordering ─────────────────────────────────

/**
 * Cleans a room or floor name and checks it: 1-40 characters and not already used
 * (case-insensitive) in `existingNames`. Throws an Error with a message fit for the user.
 * For rooms the caller passes the names on the same floor only.
 */
export const validateSpaceName = (name: string, existingNames: string[], kind: 'room' | 'floor'): string => {
  const cleaned = (name ?? '').trim().replace(/\s+/g, ' ');
  if (!cleaned) throw new Error(`Give the ${kind} a name.`);
  if (cleaned.length > MAX_SPACE_NAME) throw new Error(`Keep the ${kind} name to ${MAX_SPACE_NAME} characters or fewer.`);
  const lower = cleaned.toLowerCase();
  if (existingNames.some((existing) => existing.trim().toLowerCase() === lower)) {
    throw new Error(kind === 'room'
      ? `There is already a room called “${cleaned}” here.`
      : `There is already a floor called “${cleaned}”.`);
  }
  return cleaned;
};

export const roomOf = (appliance: Pick<Appliance, 'roomId'>, rooms: Room[]): Room | undefined =>
  appliance.roomId ? rooms.find((room) => room.id === appliance.roomId) : undefined;

/** Display name of a room id, including the Unassigned / Removed room buckets. */
export const roomName = (roomId: string | undefined, rooms: Room[]): string => {
  if (!roomId || roomId === UNASSIGNED) return 'Unassigned';
  if (roomId === REMOVED_ROOM) return 'Removed room';
  return rooms.find((room) => room.id === roomId)?.name ?? 'Removed room';
};

export const floorOfRoom = (room: Pick<Room, 'floorId'> | undefined, floors: Floor[]): Floor | undefined =>
  room?.floorId ? floors.find((floor) => floor.id === room.floorId) : undefined;

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Floors lowest first (then by name). */
export const sortFloors = (floors: Floor[]): Floor[] =>
  [...floors].sort((a, b) => (a.order - b.order) || byName(a, b));

/**
 * Rooms by floor order (floorless rooms last), then room order (rooms without one after those
 * with one), then name.
 */
export const sortRooms = (rooms: Room[], floors: Floor[]): Room[] => {
  const floorRank = new Map(sortFloors(floors).map((floor, index) => [floor.id, index]));
  const rank = (room: Room) => (room.floorId && floorRank.has(room.floorId) ? floorRank.get(room.floorId)! : floors.length);
  const order = (room: Room) => (typeof room.order === 'number' && Number.isFinite(room.order) ? room.order : Number.MAX_SAFE_INTEGER);
  return [...rooms].sort((a, b) => (rank(a) - rank(b)) || (order(a) - order(b)) || byName(a, b));
};

// ─── Scopes ──────────────────────────────────────────────────────

/** Ids of the current rooms a scope covers (null = whole home). */
const roomIdsInScope = (scope: SpaceScope, rooms: Room[]): Set<string> | null => {
  if (scope.kind === 'room') return new Set([scope.roomId]);
  if (scope.kind === 'floor') return new Set(rooms.filter((room) => room.floorId === scope.floorId).map((room) => room.id));
  return null;
};

/** Appliances a scope covers: home → all; floor → those in the floor's rooms; room → that room's. */
export const appliancesInScope = (scope: SpaceScope, appliances: Appliance[], rooms: Room[]): Appliance[] => {
  const ids = roomIdsInScope(scope, rooms);
  if (!ids) return appliances;
  return appliances.filter((appliance) => Boolean(appliance.roomId && ids.has(appliance.roomId)));
};

export const isScopeValid = (scope: SpaceScope | undefined | null, rooms: Room[], floors: Floor[]): boolean => {
  if (!scope || typeof scope !== 'object') return false;
  if (scope.kind === 'home') return true;
  if (scope.kind === 'room') return typeof scope.roomId === 'string' && rooms.some((room) => room.id === scope.roomId);
  if (scope.kind === 'floor') return typeof scope.floorId === 'string' && floors.some((floor) => floor.id === scope.floorId);
  return false;
};

/** The scope itself when it still points at an existing room/floor, otherwise the whole home. */
export const normalizeScope = (scope: SpaceScope | undefined | null, rooms: Room[], floors: Floor[]): SpaceScope =>
  scope && isScopeValid(scope, rooms, floors) ? scope : HOME_SCOPE;

export const isHomeScope = (scope: SpaceScope | undefined | null): boolean => !scope || scope.kind === 'home';

export const sameScope = (a: SpaceScope | undefined | null, b: SpaceScope | undefined | null): boolean => {
  const left = a ?? HOME_SCOPE;
  const right = b ?? HOME_SCOPE;
  if (left.kind !== right.kind) return false;
  if (left.kind === 'room') return left.roomId === (right as { roomId: string }).roomId;
  if (left.kind === 'floor') return left.floorId === (right as { floorId: string }).floorId;
  return true;
};

/** 'Whole home' | floor name | room name (invalid scopes read as the whole home). */
export const scopeLabel = (scope: SpaceScope | undefined | null, rooms: Room[], floors: Floor[]): string => {
  const valid = normalizeScope(scope, rooms, floors);
  if (valid.kind === 'room') return rooms.find((room) => room.id === valid.roomId)!.name;
  if (valid.kind === 'floor') return floors.find((floor) => floor.id === valid.floorId)!.name;
  return 'Whole home';
};

/**
 * Room-aware appliance name: 'Bedroom · AC'. Bare name when unassigned or when the name already
 * mentions the room (case-insensitive), e.g. 'Bedroom AC'.
 */
export const applianceLabel = (appliance: Pick<Appliance, 'name' | 'roomId'>, rooms: Room[]): string => {
  const room = roomOf(appliance, rooms);
  if (!room || appliance.name.toLowerCase().includes(room.name.toLowerCase())) return appliance.name;
  return `${room.name} · ${appliance.name}`;
};

// ─── Membership ──────────────────────────────────────────────────

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Rebuilds every room's `appliances` copy from Appliance.roomId (in appliance order). Rooms whose
 * list is already right are returned unchanged (same object).
 */
export const deriveRoomCopies = (appliances: Appliance[], rooms: Room[]): Room[] =>
  rooms.map((room) => {
    const ids = appliances.filter((appliance) => appliance.roomId === room.id).map((appliance) => appliance.id);
    return Array.isArray(room.appliances) && sameIds(room.appliances, ids) ? room : { ...room, appliances: ids };
  });

const withoutKey = <T extends object>(value: T, key: keyof T): T => {
  const copy = { ...value };
  delete copy[key];
  return copy;
};

/**
 * Brings rooms and appliances into the current model (run on load and on restore):
 *  - an appliance whose roomId points at an existing room keeps it;
 *  - one without a roomId adopts the FIRST room (stored order) whose `appliances` list has it
 *    (legacy data, or edits made by an older app version);
 *  - a roomId pointing at a room that no longer exists is cleared;
 *  - each room's `appliances` copy is rebuilt from roomId;
 *  - a room floorId pointing at a missing floor is cleared.
 * Idempotent. Unchanged appliances and rooms keep their identity, and `changed` says whether
 * anything needs saving.
 */
export const migrateSpaces = (
  appliances: Appliance[], rooms: Room[], floors: Floor[],
): { appliances: Appliance[]; rooms: Room[]; changed: boolean } => {
  const roomIds = new Set(rooms.map((room) => room.id));
  const floorIds = new Set(floors.map((floor) => floor.id));
  let changed = false;

  const migratedAppliances = appliances.map((appliance) => {
    if (appliance.roomId && roomIds.has(appliance.roomId)) return appliance;
    const adopted = rooms.find((room) => Array.isArray(room.appliances) && room.appliances.includes(appliance.id));
    if (adopted) {
      changed = true;
      return { ...appliance, roomId: adopted.id };
    }
    if (appliance.roomId !== undefined) {
      changed = true;
      return withoutKey(appliance, 'roomId');
    }
    return appliance;
  });

  const floored = rooms.map((room) => {
    if (room.floorId !== undefined && !floorIds.has(room.floorId)) {
      changed = true;
      return withoutKey(room, 'floorId');
    }
    return room;
  });
  const migratedRooms = deriveRoomCopies(migratedAppliances, floored);
  if (migratedRooms.some((room, index) => room !== floored[index])) changed = true;

  return changed
    ? { appliances: migratedAppliances, rooms: migratedRooms, changed }
    : { appliances, rooms, changed };
};

// ─── Per-appliance day rows ──────────────────────────────────────

/**
 * Where a row's kWh came from:
 *  - plug:     measured by a linked smart plug
 *  - logged:   hours the user confirmed that day × the appliance's watts
 *  - estimate: the profile (usual hours), or hours nobody confirmed
 */
export type KwhBasis = 'plug' | 'logged' | 'estimate';

export interface ApplianceDayKwh {
  applianceId: string;
  name: string;
  roomId?: string;
  kWh: number;
  basis: KwhBasis;
  /** What this appliance would use on a typical day (0 when it was paused). */
  baselineKwh: number;
  /** roomId came from today's layout because the snapshot predates rooms. */
  inferredRoom?: boolean;
}

/**
 * Splits one day record into per-appliance rows, using the record's OWN snapshot copies
 * (watts, quantity, isActive, roomId as they were that day):
 *  - estimate (or no source): the profile day for active copies, 0 for paused ones → estimate
 *  - logged: watts × logged hours → logged (estimate for appliances outside confirmedAppliances)
 *  - smart-plug: plug kWh → plug; others use logged hours when present, else the profile
 *  - meter: logged hours when present (logged/estimate as above), else the profile → estimate
 *    (the meter total is split in spaceBreakdown; what devices do not explain stays unexplained)
 * A legacy record whose snapshot has no roomId at all borrows each appliance's current room
 * (inferredRoom = true) so old history still shows up per room.
 */
export const applianceDayKwh = (record: UsageRecord, currentAppliances: Appliance[]): ApplianceDayKwh[] => {
  const copies = Array.isArray(record.appliances) ? record.appliances : [];
  const legacy = !copies.some((copy) => copy.roomId);
  const current = new Map(currentAppliances.map((appliance) => [appliance.id, appliance]));
  const confirmed = record.confirmedAppliances ? new Set(record.confirmedAppliances) : null;
  const source = recordSource(record);
  const hours = record.applianceHours;
  const plug = source === 'smart-plug' ? record.plugKwh : undefined;

  return copies.map((copy) => {
    const baselineKwh = copy.isActive ? applianceDailyKwh(copy) : 0;
    let kWh = baselineKwh;
    let basis: KwhBasis = 'estimate';
    if (plug && typeof plug[copy.id] === 'number' && Number.isFinite(plug[copy.id])) {
      kWh = Math.max(plug[copy.id], 0);
      basis = 'plug';
    } else if (source !== 'estimate' && hours && typeof hours[copy.id] === 'number' && Number.isFinite(hours[copy.id])) {
      kWh = applianceDailyKwh(copy, hours[copy.id]);
      basis = !confirmed || confirmed.has(copy.id) ? 'logged' : 'estimate';
    }
    let roomId = copy.roomId;
    let inferredRoom = false;
    if (!roomId && legacy) {
      roomId = current.get(copy.id)?.roomId;
      inferredRoom = Boolean(roomId);
    }
    return {
      applianceId: copy.id,
      name: copy.name,
      ...(roomId ? { roomId } : {}),
      kWh,
      basis,
      baselineKwh,
      ...(inferredRoom ? { inferredRoom: true } : {}),
    };
  });
};

/** Effective price and CO₂ per kWh of a day: the record's own when it has them, else the settings. */
const recordRates = (record: UsageRecord, settings: Rates) => ({
  rate: record.totalConsumption > 0 && record.totalCost > 0 ? record.totalCost / record.totalConsumption : settings.electricityRate,
  co2: record.totalConsumption > 0 && record.totalCO2 > 0 ? record.totalCO2 / record.totalConsumption : settings.co2Factor,
});

const rowMeasured = (row: ApplianceDayKwh) => row.basis !== 'estimate';

// ─── Breakdown by room and floor ─────────────────────────────────

export interface SpaceTotals {
  kWh: number;
  cost: number;
  co2: number;
  /** Typical-day kWh of the covered appliances over the same days. */
  baselineKwh: number;
  loggedKwh: number;
  plugKwh: number;
  estimateKwh: number;
  /**
   * Home only: meter kWh that no device row explains (net, can be negative). Rooms: always 0.
   * For the home, kWh ≈ logged + plug + estimate + meter (up to rounding of stored totals).
   */
  meterKwh: number;
  /** Days where everything in scope was measured (home: a logged/meter/plug record). */
  measuredDays: number;
  /** Days with data in scope that relied on estimates. */
  estimateDays: number;
  /** Days with data in scope. */
  days: number;
  /**
   * Net kWh saved vs baseline (negative = used more), only from days where every row in scope
   * was logged/plug (home: measured records). Never from estimates or away days.
   */
  savedKwh: number;
  /** Some rows were placed in a room using today's layout (history from before rooms). */
  inferred: boolean;
}

export interface RoomRow extends SpaceTotals {
  id: string;
  name: string;
  floorId?: string;
  /** 0..1 of home kWh. */
  share: number;
}

export interface FloorRow extends SpaceTotals {
  id: string;
  name: string;
  rooms: RoomRow[];
  share: number;
}

export interface SpaceBreakdown {
  home: SpaceTotals;
  /** Sorted floors, plus a NO_FLOOR bucket when the home has floors and some rooms have none. */
  floors: FloorRow[];
  /** Every current room (sorted), including rooms with no data. */
  rooms: RoomRow[];
  /** Appliances without a room (null when there is no such data and every appliance has a room). */
  unassigned: RoomRow | null;
  /** History of rooms that were deleted (null when there is none). */
  removed: RoomRow | null;
  /** Record total minus device rows: meter usage no device explains (negative if devices over-explain). */
  unexplained: { kWh: number; cost: number; co2: number };
}

export interface BreakdownOptions {
  from: string;
  to: string;
  appliances: Appliance[];
  rooms: Room[];
  floors: Floor[];
  settings: Rates;
}

const emptyTotals = (): SpaceTotals => ({
  kWh: 0, cost: 0, co2: 0, baselineKwh: 0, loggedKwh: 0, plugKwh: 0, estimateKwh: 0, meterKwh: 0,
  measuredDays: 0, estimateDays: 0, days: 0, savedKwh: 0, inferred: false,
});

/** Adds one day's rows (all in the same scope) to a running total. */
const addDay = (totals: SpaceTotals, rows: ApplianceDayKwh[], record: UsageRecord, rates: { rate: number; co2: number }) => {
  if (rows.length === 0) return;
  let kWh = 0; let baseline = 0;
  for (const row of rows) {
    kWh += row.kWh;
    baseline += row.baselineKwh;
    if (row.basis === 'plug') totals.plugKwh += row.kWh;
    else if (row.basis === 'logged') totals.loggedKwh += row.kWh;
    else totals.estimateKwh += row.kWh;
    if (row.inferredRoom) totals.inferred = true;
  }
  const measured = rows.every(rowMeasured);
  totals.kWh += kWh;
  totals.cost += kWh * rates.rate;
  totals.co2 += kWh * rates.co2;
  totals.baselineKwh += baseline;
  totals.days += 1;
  if (measured) {
    totals.measuredDays += 1;
    if (!record.away && baseline > 0) totals.savedKwh += baseline - kWh;
  } else {
    totals.estimateDays += 1;
  }
};

/**
 * Whole-home, per-floor and per-room totals for the days from..to (inclusive). One record per
 * day (normalizeRecords). Rows go to their room, to Unassigned (no room) or to Removed room (a
 * room that no longer exists). On every day the record total minus the device rows goes to
 * `unexplained`: on meter days that is what devices do not explain (negative when the devices'
 * hours add up to more than the meter, nothing is scaled); on other days it is only rounding of
 * the stored total. So Σ rooms + unassigned + removed + unexplained = home = Σ totalConsumption.
 * Floor totals count a day as measured only if every room row in the floor was measured.
 */
export const spaceBreakdown = (records: UsageRecord[], options: BreakdownOptions): SpaceBreakdown => {
  const { from, to, appliances, rooms, floors, settings } = options;
  const roomIds = new Set(rooms.map((room) => room.id));
  const floorIds = new Set(floors.map((floor) => floor.id));
  const roomFloor = new Map(rooms.map((room) => [room.id, room.floorId && floorIds.has(room.floorId) ? room.floorId : NO_FLOOR]));

  const home = emptyTotals();
  const byRoom = new Map<string, SpaceTotals>(rooms.map((room) => [room.id, emptyTotals()]));
  const byFloor = new Map<string, SpaceTotals>();
  const unassigned = emptyTotals();
  const removed = emptyTotals();
  const unexplained = { kWh: 0, cost: 0, co2: 0 };

  for (const record of recordsInRange(normalizeRecords(records), from, to)) {
    const rates = recordRates(record, settings);
    const rows = applianceDayKwh(record, appliances);
    const total = record.totalConsumption;

    // Home: the record itself is the truth
    home.kWh += total;
    home.cost += total * rates.rate;
    home.co2 += total * rates.co2;
    home.days += 1;
    const rowBaseline = rows.reduce((sum, row) => sum + row.baselineKwh, 0);
    const baseline = record.baselineKwh ?? rowBaseline;
    home.baselineKwh += baseline;
    for (const row of rows) {
      if (row.basis === 'plug') home.plugKwh += row.kWh;
      else if (row.basis === 'logged') home.loggedKwh += row.kWh;
      else home.estimateKwh += row.kWh;
      if (row.inferredRoom) home.inferred = true;
    }
    const residual = total - rows.reduce((sum, row) => sum + row.kWh, 0);
    if (recordSource(record) === 'meter') home.meterKwh += residual;
    if (isMeasured(record)) {
      home.measuredDays += 1;
      if (!record.away && baseline > 0) home.savedKwh += baseline - total;
    } else {
      home.estimateDays += 1;
    }
    unexplained.kWh += residual;
    unexplained.cost += residual * rates.rate;
    unexplained.co2 += residual * rates.co2;

    // Rooms and buckets
    const groups = new Map<string, ApplianceDayKwh[]>();
    for (const row of rows) {
      const key = !row.roomId ? UNASSIGNED : roomIds.has(row.roomId) ? row.roomId : REMOVED_ROOM;
      const list = groups.get(key);
      if (list) list.push(row); else groups.set(key, [row]);
    }
    const floorRows = new Map<string, ApplianceDayKwh[]>();
    for (const [key, list] of groups) {
      if (key === UNASSIGNED) addDay(unassigned, list, record, rates);
      else if (key === REMOVED_ROOM) addDay(removed, list, record, rates);
      else {
        addDay(byRoom.get(key)!, list, record, rates);
        const floorKey = roomFloor.get(key)!;
        floorRows.set(floorKey, [...(floorRows.get(floorKey) ?? []), ...list]);
      }
    }
    for (const [floorKey, list] of floorRows) {
      if (!byFloor.has(floorKey)) byFloor.set(floorKey, emptyTotals());
      addDay(byFloor.get(floorKey)!, list, record, rates);
    }
  }

  const share = (kWh: number) => (home.kWh > 0 ? kWh / home.kWh : 0);
  const roomRows: RoomRow[] = sortRooms(rooms, floors).map((room) => {
    const totals = byRoom.get(room.id)!;
    return {
      ...totals,
      id: room.id,
      name: room.name,
      ...(room.floorId && floorIds.has(room.floorId) ? { floorId: room.floorId } : {}),
      share: share(totals.kWh),
    };
  });

  const floorRowsOut: FloorRow[] = [];
  if (floors.length > 0) {
    const floorEntries: { id: string; name: string }[] = sortFloors(floors).map((floor) => ({ id: floor.id, name: floor.name }));
    if (rooms.some((room) => roomFloor.get(room.id) === NO_FLOOR)) floorEntries.push({ id: NO_FLOOR, name: 'No floor' });
    for (const entry of floorEntries) {
      const totals = byFloor.get(entry.id) ?? emptyTotals();
      floorRowsOut.push({
        ...totals,
        id: entry.id,
        name: entry.name,
        rooms: roomRows.filter((row) => (row.floorId ?? NO_FLOOR) === entry.id),
        share: share(totals.kWh),
      });
    }
  }

  const hasUnassignedNow = appliances.some((appliance) => !appliance.roomId || !roomIds.has(appliance.roomId));
  return {
    home,
    floors: floorRowsOut,
    rooms: roomRows,
    unassigned: unassigned.days > 0 || hasUnassignedNow
      ? { ...unassigned, id: UNASSIGNED, name: 'Unassigned', share: share(unassigned.kWh) }
      : null,
    removed: removed.days > 0
      ? { ...removed, id: REMOVED_ROOM, name: 'Removed room', share: share(removed.kWh) }
      : null,
    unexplained,
  };
};

// ─── Scoped records ──────────────────────────────────────────────

const pickKeys = <T,>(map: Record<string, T> | undefined, ids: Set<string>): Record<string, T> | undefined =>
  map ? Object.fromEntries(Object.entries(map).filter(([key]) => ids.has(key))) : undefined;

/**
 * Records as seen from one room or floor, so the existing analytics (summarizeRange, dailySeries,
 * typicalDailyKwh, evaluateGoal, challengeProgress, weekdayProfile) work per space unchanged.
 *  - Home scope: the records themselves (same array, no change in behaviour).
 *  - Room/floor: one projected record per day (normalized) with totals, cost, CO₂ and baseline
 *    restricted to the rows in scope. The source is kept only when every row in scope was
 *    measured (logged/plug; a meter day becomes 'logged' because the hours, not the meter, give
 *    the room's share); otherwise it is downgraded to 'estimate' so it never counts as a saving.
 *    Days with no rows in scope are kept with 0 kWh (the space had nothing running).
 */
export const scopeRecords = (records: UsageRecord[], scope: SpaceScope | undefined | null, ctx: SpaceContext): UsageRecord[] => {
  if (!scope || scope.kind === 'home') return records;
  const ids = roomIdsInScope(scope, ctx.rooms)!;
  return normalizeRecords(records).map((record) => {
    const rates = recordRates(record, ctx.settings);
    const rows = applianceDayKwh(record, ctx.appliances).filter((row) => Boolean(row.roomId && ids.has(row.roomId)));
    const inScope = new Set(rows.map((row) => row.applianceId));
    const kWh = rows.reduce((sum, row) => sum + row.kWh, 0);
    const baseline = rows.reduce((sum, row) => sum + row.baselineKwh, 0);
    const original = recordSource(record);
    const measured = rows.length > 0 && rows.every(rowMeasured);
    const source = !measured || original === 'estimate' ? 'estimate' : original === 'meter' ? 'logged' : original;
    const applianceHours = pickKeys(record.applianceHours, inScope);
    const plugKwh = pickKeys(record.plugKwh, inScope);
    const projected: UsageRecord = {
      id: record.id,
      date: toDayKey(record.date),
      appliances: (Array.isArray(record.appliances) ? record.appliances : []).filter((copy) => inScope.has(copy.id)),
      totalConsumption: kWh,
      totalCost: kWh * rates.rate,
      totalCO2: kWh * rates.co2,
      source,
      baselineKwh: baseline,
      ...(applianceHours ? { applianceHours } : {}),
      ...(plugKwh ? { plugKwh } : {}),
      ...(record.confirmedAppliances ? { confirmedAppliances: record.confirmedAppliances.filter((id) => inScope.has(id)) } : {}),
      ...(record.away ? { away: true } : {}),
      ...(record.note ? { note: record.note } : {}),
    };
    return projected;
  });
};

// ─── Live and profile views ──────────────────────────────────────

export interface LiveRoomWatts {
  /** measuredWatts + estimateWatts. */
  watts: number;
  /** Appliances with a fresh smart-plug reading. */
  measured: number;
  /** Appliances in the room. */
  total: number;
  /** Watts from fresh plug readings. */
  measuredWatts: number;
  /** Rated watts × quantity of the other active appliances (an estimate). */
  estimateWatts: number;
}

/**
 * What a room draws right now: fresh plug readings where linked (measured), rated watts × quantity
 * for other switched-on appliances (estimate). Pass UNASSIGNED for appliances without a room.
 */
export const liveRoomWatts = (appliances: Appliance[], roomId: string, now: number = Date.now()): LiveRoomWatts => {
  const inRoom = appliances.filter((appliance) => (roomId === UNASSIGNED ? !appliance.roomId : appliance.roomId === roomId));
  let measuredWatts = 0; let estimateWatts = 0; let measured = 0;
  for (const appliance of inRoom) {
    const at = appliance.measuredAt ? Date.parse(appliance.measuredAt) : NaN;
    const fresh = typeof appliance.measuredWatts === 'number' && Number.isFinite(appliance.measuredWatts) &&
      Number.isFinite(at) && now - at <= LIVE_READING_MAX_AGE_MS;
    if (fresh) {
      measured += 1;
      measuredWatts += appliance.measuredWatts!;
    } else if (appliance.isActive) {
      estimateWatts += appliance.powerRating * appliance.quantity;
    }
  }
  return { watts: measuredWatts + estimateWatts, measured, total: inRoom.length, measuredWatts, estimateWatts };
};

export interface ProfileRow {
  id: string;
  name: string;
  floorId?: string;
  /** Typical day from the profile (active appliances at usual hours). */
  dailyKwh: number;
  monthlyKwh: number;
  monthlyCost: number;
  monthlyCo2: number;
  /** 0..1 of the home's profile. */
  share: number;
  applianceCount: number;
  activeCount: number;
  basis: 'estimate';
}

export interface FloorProfileRow extends ProfileRow {
  rooms: ProfileRow[];
}

export interface SpaceProfile {
  home: { dailyKwh: number; monthlyKwh: number; monthlyCost: number; monthlyCo2: number; basis: 'estimate' };
  floors: FloorProfileRow[];
  rooms: ProfileRow[];
  unassigned: ProfileRow | null;
}

/** Days in the app's "month" (matches utils/energy). */
const MONTH_DAYS = 30;

/**
 * Monthly profile estimate per room and floor (rated watts × usual hours of active appliances,
 * × 30 days). Always an estimate: use it for the dashboard, the map and tips when no history is
 * needed. Same buckets as spaceBreakdown (rooms sorted, NO_FLOOR when floors exist).
 */
export const roomProfile = (appliances: Appliance[], rooms: Room[], floors: Floor[], settings: Rates): SpaceProfile => {
  const homeDaily = appliances.reduce((sum, a) => sum + (a.isActive ? applianceDailyKwh(a) : 0), 0);
  const floorIds = new Set(floors.map((floor) => floor.id));
  const row = (id: string, name: string, members: Appliance[], floorId?: string): ProfileRow => {
    const daily = members.reduce((sum, a) => sum + (a.isActive ? applianceDailyKwh(a) : 0), 0);
    return {
      id, name, ...(floorId ? { floorId } : {}),
      dailyKwh: daily,
      monthlyKwh: daily * MONTH_DAYS,
      monthlyCost: daily * MONTH_DAYS * settings.electricityRate,
      monthlyCo2: daily * MONTH_DAYS * settings.co2Factor,
      share: homeDaily > 0 ? daily / homeDaily : 0,
      applianceCount: members.length,
      activeCount: members.filter((a) => a.isActive).length,
      basis: 'estimate',
    };
  };
  const roomRows = sortRooms(rooms, floors).map((room) => row(
    room.id, room.name, appliances.filter((a) => a.roomId === room.id),
    room.floorId && floorIds.has(room.floorId) ? room.floorId : undefined,
  ));
  const floorRows: FloorProfileRow[] = [];
  if (floors.length > 0) {
    const entries = sortFloors(floors).map((floor) => ({ id: floor.id, name: floor.name }));
    if (roomRows.some((r) => !r.floorId)) entries.push({ id: NO_FLOOR, name: 'No floor' });
    for (const entry of entries) {
      const memberRooms = roomRows.filter((r) => (r.floorId ?? NO_FLOOR) === entry.id);
      const ids = new Set(memberRooms.map((r) => r.id));
      floorRows.push({
        ...row(entry.id, entry.name, appliances.filter((a) => Boolean(a.roomId && ids.has(a.roomId)))),
        rooms: memberRooms,
      });
    }
  }
  const roomIds = new Set(rooms.map((room) => room.id));
  const loose = appliances.filter((a) => !a.roomId || !roomIds.has(a.roomId));
  return {
    home: {
      dailyKwh: homeDaily,
      monthlyKwh: homeDaily * MONTH_DAYS,
      monthlyCost: homeDaily * MONTH_DAYS * settings.electricityRate,
      monthlyCo2: homeDaily * MONTH_DAYS * settings.co2Factor,
      basis: 'estimate',
    },
    floors: floorRows,
    rooms: roomRows,
    unassigned: loose.length > 0 ? row(UNASSIGNED, 'Unassigned', loose) : null,
  };
};
