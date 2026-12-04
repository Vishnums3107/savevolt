import { Appliance, ApplianceCategory, Floor, HouseholdData, Room, SpaceScope } from '../../types';
import { isScopeValid, migrateSpaces } from '../../utils/spaces';

type Value = Record<string, unknown>;
const object = (value: unknown): value is Value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value: unknown) => typeof value === 'string' && value.length <= 2000;
const id = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const bool = (value: unknown) => typeof value === 'boolean';
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const strings = (value: unknown) => Array.isArray(value) && value.every(text);
const identified = (value: unknown): value is Value => object(value) && id(value.id);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const optionalId = (value: unknown) => value === undefined || id(value);
const appliance = (value: unknown): value is Appliance => identified(value) && text(value.name) &&
  number(value.powerRating) && number(value.hoursPerDay) && value.hoursPerDay <= 24 &&
  number(value.quantity) && Number.isInteger(value.quantity) && value.quantity >= 1 &&
  Object.values(ApplianceCategory).includes(value.category as ApplianceCategory) && date(value.createdAt) && bool(value.isActive) &&
  optionalId(value.roomId);
/** A goal/challenge scope shape (whether its room/floor exists is checked later). */
const scopeShape = (value: unknown) => value === undefined || (object(value) && (
  value.kind === 'home' || (value.kind === 'room' && id(value.roomId)) || (value.kind === 'floor' && id(value.floorId))));

const array = <T,>(value: unknown, check: (item: unknown) => boolean, label: string): T[] => {
  if (!Array.isArray(value) || value.length > 10000 || !value.every(check)) {
    throw new Error(`Invalid ${label} in the household backup.`);
  }
  const ids = value.map(item => (item as Value).id);
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate ${label} in the household backup.`);
  return value as T[];
};

/** Validate remote data before it reaches the store, and drop nonportable settings. */
export const validateHouseholdData = (value: unknown): HouseholdData => {
  if (!object(value) || !object(value.settings) || !object(value.streak)) {
    throw new Error('Invalid household backup.');
  }
  const settings = value.settings;
  if (!number(settings.electricityRate) || !number(settings.co2Factor) || !text(settings.currency) ||
      !(settings.currency as string).trim() || !text(settings.weatherLocation) || !(settings.weatherLocation as string).trim()) {
    throw new Error('Invalid energy settings in the household backup.');
  }
  const streak = value.streak;
  if (![streak.currentStreak, streak.longestStreak, streak.totalDaysActive].every(number) ||
      ![streak.currentStreak, streak.longestStreak, streak.totalDaysActive].every(Number.isInteger) ||
      !(streak.lastActivityDate === '' || date(streak.lastActivityDate))) {
    throw new Error('Invalid streak in the household backup.');
  }
  const appliances = array<HouseholdData['appliances'][number]>(value.appliances, appliance, 'appliances');
  const applianceIds = new Set(appliances.map(item => item.id));
  const reminders = array<HouseholdData['reminders'][number]>(value.reminders, item => identified(item) &&
    text(item.title) && text(item.message) && typeof item.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(item.time) &&
    Array.isArray(item.days) && item.days.length > 0 && item.days.every(day => Number.isInteger(day) && day >= 0 && day <= 6) &&
    bool(item.isActive) && (item.applianceId === undefined || id(item.applianceId)) && optionalId(item.roomId), 'reminders');
  const roomList = array<HouseholdData['rooms'][number]>(value.rooms, item => identified(item) && text(item.name) &&
    strings(item.appliances) && object(item.position) &&
    typeof item.position.x === 'number' && Number.isFinite(item.position.x) &&
    typeof item.position.y === 'number' && Number.isFinite(item.position.y) &&
    optionalId(item.floorId) && (item.icon === undefined || (text(item.icon) && (item.icon as string).length <= 80)) &&
    (item.order === undefined || finite(item.order)) && (item.createdAt === undefined || date(item.createdAt)), 'rooms');

  // Floors are optional (older backups have none); duplicates keep the first
  let floors: Floor[] | undefined;
  if (value.floors !== undefined) {
    if (!Array.isArray(value.floors) || value.floors.length > 1000 || !value.floors.every(item => identified(item) &&
        text(item.name) && (item.name as string).trim().length > 0 && finite(item.order) &&
        (item.createdAt === undefined || date(item.createdAt)))) {
      throw new Error('Invalid floors in the household backup.');
    }
    const seen = new Set<string>();
    floors = (value.floors as Value[]).filter(item => !seen.has(item.id as string) && Boolean(seen.add(item.id as string)))
      .map(item => ({ id: item.id as string, name: item.name as string, order: item.order as number,
        createdAt: date(item.createdAt) ? item.createdAt as string : new Date(0).toISOString() }));
  }
  // Appliance.roomId is the source of truth: clear dangling links, adopt legacy room lists,
  // rebuild each room's appliance list (old backups without rooms or floors come out unchanged)
  const spaces = migrateSpaces(appliances, roomList.map(item => ({
    ...item, appliances: item.appliances.filter(applianceId => applianceIds.has(applianceId)),
  })) as Room[], floors ?? []);
  const rooms = spaces.rooms;
  const roomIds = new Set(rooms.map(item => item.id));
  const scopeOf = <T extends { scope?: SpaceScope }>(item: T): T => {
    if (item.scope === undefined || isScopeValid(item.scope, rooms, floors ?? [])) return item;
    const copy = { ...item };
    delete copy.scope;
    return copy;
  };

  const result: HouseholdData = {
    appliances: spaces.appliances,
    usageRecords: array(value.usageRecords, item => identified(item) && date(item.date) &&
      Array.isArray(item.appliances) && item.appliances.every(appliance) &&
      [item.totalConsumption, item.totalCost, item.totalCO2].every(number) &&
      (item.confirmedAppliances === undefined || (Array.isArray(item.confirmedAppliances) &&
        item.confirmedAppliances.length <= 10000 && item.confirmedAppliances.every(id))), 'usage records'),
    reminders: reminders.map(item => applianceIds.has(item.applianceId ?? '') || !item.applianceId
      ? item : { ...item, applianceId: undefined })
      .map(item => (item.roomId === undefined || roomIds.has(item.roomId) ? item : { ...item, roomId: undefined }))
      // A reminder targets one room or one appliance, never both: the room wins
      .map(item => (item.roomId && item.applianceId ? { ...item, applianceId: undefined } : item)),
    goals: array<HouseholdData['goals'][number]>(value.goals, item => identified(item) && ['consumption', 'cost', 'co2'].includes(item.type as string) &&
      number(item.target) && number(item.currentValue) && date(item.deadline) && date(item.createdAt) && bool(item.isAchieved) &&
      scopeShape(item.scope), 'goals').map(scopeOf),
    streak: { currentStreak: streak.currentStreak as number, longestStreak: streak.longestStreak as number,
      totalDaysActive: streak.totalDaysActive as number, lastActivityDate: streak.lastActivityDate as string },
    badges: array(value.badges, item => identified(item) && text(item.name) && text(item.description) && text(item.icon) &&
      bool(item.isEarned) && (item.earnedAt === undefined || date(item.earnedAt)), 'badges'),
    rooms,
    communityGoals: array(value.communityGoals, item => identified(item) && text(item.title) && text(item.description) &&
      number(item.targetEnergy) && number(item.currentEnergy) && strings(item.participants) && date(item.deadline) &&
      date(item.createdAt) && text(item.createdBy) && bool(item.isAchieved), 'community goals'),
    challenges: array<HouseholdData['challenges'][number]>(value.challenges, item => identified(item) && text(item.title) && text(item.description) &&
      ['energy', 'cost', 'streak', 'custom'].includes(item.type as string) && number(item.target) && number(item.currentProgress) &&
      number(item.duration) && date(item.startDate) && date(item.endDate) && bool(item.isCompleted) && text(item.createdBy) &&
      (item.participants === undefined || strings(item.participants)) && scopeShape(item.scope), 'challenges').map(scopeOf),
    snapshots: array(value.snapshots, item => identified(item) && date(item.date) &&
      [item.energyConsumed, item.moneySaved, item.co2Avoided, item.streakDays].every(number) && text(item.topSavingAction), 'snapshots'),
    activeTimers: array(value.activeTimers, item => identified(item) && id(item.goalId) && text(item.goalTitle) &&
      date(item.targetTime) && date(item.currentTime) &&
      [item.remainingHours, item.remainingMinutes, item.targetValue, item.currentValue].every(number) && text(item.unit) && bool(item.isActive), 'timers'),
    settings: { electricityRate: settings.electricityRate as number, co2Factor: settings.co2Factor as number,
      currency: settings.currency as string, weatherLocation: settings.weatherLocation as string },
  };

  // Newer, optional sections: validated when present so older backups still restore.
  if (floors) result.floors = floors;
  if (value.meterReadings !== undefined) {
    result.meterReadings = array(value.meterReadings, item => identified(item) && date(item.takenAt) &&
      number(item.value) && (item.note === undefined || text(item.note)), 'meter readings');
  }
  if (value.points !== undefined) {
    const points = value.points;
    if (!object(points) || !number(points.total) || !Array.isArray(points.events) || points.events.length > 1000 ||
        !points.events.every(e => identified(e) && date(e.date) && typeof e.points === 'number' && Number.isFinite(e.points) &&
          text(e.reason) && text(e.key))) {
      throw new Error('Invalid points in the household backup.');
    }
    result.points = { total: points.total as number, events: points.events as NonNullable<HouseholdData['points']>['events'] };
  }
  if (value.insightState !== undefined) {
    const state = value.insightState;
    const dates = (map: unknown) => object(map) && Object.keys(map).length <= 5000 && Object.values(map).every(date);
    if (!object(state) || !dates(state.dismissed) || !dates(state.done) || !dates(state.saved) || !object(state.undo)) {
      throw new Error('Invalid tip history in the household backup.');
    }
    const undo = Object.fromEntries(Object.entries(state.undo).filter(([, entry]) => object(entry) &&
      id(entry.applianceId) && applianceIds.has(entry.applianceId as string) && object(entry.before) &&
      date(entry.appliedAt) && typeof entry.savingsKwh === 'number'));
    result.insightState = { dismissed: state.dismissed as Record<string, string>, done: state.done as Record<string, string>,
      saved: state.saved as Record<string, string>, undo: undo as NonNullable<HouseholdData['insightState']>['undo'] };
  }
  if (value.certificates !== undefined) {
    result.certificates = array(value.certificates, item => identified(item) && date(item.issuedAt) &&
      date(item.periodStart) && date(item.periodEnd) && [item.kWhSaved, item.co2AvoidedKg, item.moneySaved, item.daysCounted].every(number) &&
      typeof item.previousHash === 'string' && /^[0-9a-f]{64}$/.test(item.previousHash) &&
      typeof item.hash === 'string' && /^[0-9a-f]{64}$/.test(item.hash), 'certificates');
  }
  if (value.bills !== undefined) {
    result.bills = array(value.bills, item => identified(item) && date(item.periodStart) && date(item.periodEnd) &&
      number(item.kWh) && number(item.amount) && date(item.createdAt), 'bills');
  }
  // Return a detached copy so callers cannot mutate the validated backup later.
  return JSON.parse(JSON.stringify(result)) as HouseholdData;
};
