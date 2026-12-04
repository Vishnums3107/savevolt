import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Appliance,
  UsageRecord,
  DashboardData,
  EnergyTip,
  Reminder,
  UserGoal,
  Streak,
  Badge,
  AppSettings,
  WeatherData,
  Room,
  CommunityGoal,
  CommunityContribution,
  Challenge,
  DailySnapshot,
  CountdownTimer,
  Household,
  HouseholdData,
  MeterReading,
  PointsLedger,
  InsightState,
  SavingsCertificate,
  UtilityBill,
  FriendScore,
  ChatMessage,
  SmartHomeConfig,
  DEVICE_SETTING_KEYS,
  DeviceSettingKey,
  Floor,
  SpaceScope,
} from '../types';
import {
  calculateEnergyConsumptions,
  calculateConsumptionByCategory,
  getTopConsumers,
  calculateCost,
  calculateCO2Emissions,
  co2ToTrees,
} from '../utils/energy';
import { generateEnergyTips, getWeatherBasedTips } from '../utils/tips';
import { fetchWeatherData } from '../services/api/weatherApi';
import { PredictionEngine } from '../services/ai/predictionEngine';
import { generateDemoData } from '../services/demo/demoDataGenerator';
import { ACTIVE_HOUSEHOLD_KEY, DEFAULT_HOUSEHOLD, HOUSEHOLDS_KEY, householdStorageKey, isHousehold, validateHouseholdName } from './householdStorage';
import { validateHouseholdData } from '../services/sync/householdData';
import {
  addDayKey,
  buildDayRecord,
  dayKey,
  evaluateChallenge,
  evaluateGoal,
  isMeasured,
  meterDailyUsage,
  normalizeRecords,
  periodLastDay,
  profileDailyKwh,
  recordSavings,
  recordsInRange,
  round,
  summarizeRange,
  toDayKey,
  typicalDailyKwh,
  validateMeterReading,
} from '../utils/analytics';
import { BADGE_DEFINITIONS, challengePoints, EMPTY_LEDGER, levelFor, mergeBadges, POINTS } from '../utils/gamification';
import { decodeShareCode, encodeShareCode } from '../utils/shareCodes';
import { draftCertificate, issueCertificate } from '../utils/certificates';
import {
  appliancesInScope,
  deriveRoomCopies,
  HOME_SCOPE,
  isHomeScope,
  isScopeValid,
  MAX_SPACE_NAME,
  migrateSpaces,
  normalizeScope,
  scopeRecords,
  validateSpaceName,
} from '../utils/spaces';

/** Per-home keys (the original home keeps the bare key; others get a `:homeId` suffix). */
const STORAGE_KEYS = {
  APPLIANCES: '@energy_app_appliances',
  USAGE_RECORDS: '@energy_app_usage_records',
  REMINDERS: '@energy_app_reminders',
  GOALS: '@energy_app_goals',
  STREAK: '@energy_app_streak',
  BADGES: '@energy_app_badges',
  SETTINGS: '@energy_app_settings',
  ROOMS: '@energy_app_rooms',
  FLOORS: '@energy_app_floors',
  COMMUNITY_GOALS: '@energy_app_community_goals',
  CHALLENGES: '@energy_app_challenges',
  SNAPSHOTS: '@energy_app_snapshots',
  TIMERS: '@energy_app_timers',
  METER_READINGS: '@energy_app_meter_readings',
  POINTS: '@energy_app_points',
  INSIGHTS: '@energy_app_insights',
  CERTIFICATES: '@energy_app_certificates',
  BILLS: '@energy_app_bills',
  CHAT: '@energy_app_chat',
  SMART_HOME: '@energy_app_smart_home',
  ONBOARDING: '@energy_app_onboarding',
  DEMO: '@energy_app_demo_data',
};

/** Device-wide keys: shared by every home on this phone. */
const GLOBAL_KEYS = {
  ONBOARDING: STORAGE_KEYS.ONBOARDING,
  DEVICE_SETTINGS: '@energy_app_device_settings',
  FRIENDS: '@energy_app_friends',
  PROFILE_ID: '@energy_app_profile_id',
};
const GLOBAL_KEY_SET = new Set(Object.values(GLOBAL_KEYS));

const DEFAULT_SETTINGS: AppSettings = {
  electricityRate: 0.12,
  currency: '$',
  co2Factor: 0.92,
  notificationsEnabled: true,
  weatherLocation: 'New York',
  darkMode: false,
  voiceEnabled: false,
  geminiApiKey: '',
};

const EMPTY_INSIGHTS: InsightState = { dismissed: {}, done: {}, saved: {}, undo: {} };
const DEFAULT_SMART_HOME: SmartHomeConfig = { provider: 'virtual', shellyDevices: [] };
const EMPTY_STREAK: Streak = { currentStreak: 0, longestStreak: 0, lastActivityDate: '', totalDaysActive: 0 };
const MAX_CHAT_MESSAGES = 120;
const MAX_POINT_EVENTS = 250;

/**
 * Parses a persisted JSON value, falling back when it is missing or corrupt so
 * one bad key cannot prevent the rest of the app data from loading.
 */
const parseStored = <T,>(raw: string | null, fallback: T): T => {
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    // A list that was saved as something else would crash every screen that maps over it
    if (Array.isArray(fallback) && !Array.isArray(parsed)) return fallback;
    return parsed as T;
  } catch (error) {
    console.warn('Ignoring unreadable stored value:', error);
    return fallback;
  }
};

const isDeviceKey = (key: string): key is DeviceSettingKey => (DEVICE_SETTING_KEYS as readonly string[]).includes(key);

const pickDeviceSettings = (settings: Partial<AppSettings>) =>
  Object.fromEntries(Object.entries(settings).filter(([key]) => isDeviceKey(key))) as Partial<AppSettings>;

const pickHomeSettings = (settings: Partial<AppSettings>) =>
  Object.fromEntries(Object.entries(settings).filter(([key]) => !isDeviceKey(key))) as Partial<AppSettings>;

/** Copy of a record without one key. */
const omit = <T extends object>(value: T, key: string): T => {
  const copy = { ...value } as Record<string, unknown>;
  delete copy[key];
  return copy as T;
};

const uid = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
const today = () => dayKey(new Date());
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'member';

const INITIAL_BADGES: Badge[] = BADGE_DEFINITIONS.map((badge) => ({ ...badge }));

/** A full Room object (legacy addRoom callers) rather than the new { name, floorId, icon } input. */
const isLegacyRoom = (input: RoomInput | Room): input is Room =>
  typeof (input as Room).id === 'string' && Array.isArray((input as Room).appliances);

/** Next display order after the highest one in the list. */
const nextOrder = (items: { order?: number }[]) =>
  items.reduce((next, item) => (typeof item.order === 'number' && Number.isFinite(item.order) ? Math.max(next, item.order + 1) : next), items.length);

export interface ScoreSummary {
  name: string;
  points: number;
  level: number;
  levelName: string;
  weekSavedKwh: number;
  savingsPercent: number;
  streak: number;
  badges: number;
}

/** A new room. A full legacy Room object is also accepted (older callers pass one). */
export interface RoomInput {
  name: string;
  floorId?: string;
  icon?: string;
}

/**
 * Changes to a room. `floorId: null` (or '') takes it off its floor. `appliances` is the legacy
 * way to set membership: listed appliances move into the room, others in it leave.
 */
export type RoomUpdate = Partial<Omit<Room, 'id' | 'floorId'>> & { floorId?: string | null };

export interface ImportResult {
  kind: 'score' | 'goal' | 'contribution';
  title: string;
  message: string;
}

export interface EnergyStore {
  // State
  households: Household[];
  activeHouseholdId: string;
  isSwitchingHousehold: boolean;
  appliances: Appliance[];
  usageRecords: UsageRecord[];
  tips: EnergyTip[];
  reminders: Reminder[];
  goals: UserGoal[];
  streak: Streak;
  badges: Badge[];
  settings: AppSettings;
  weatherData: WeatherData | null;
  dashboardData: DashboardData | null;
  rooms: Room[];
  floors: Floor[];
  /** Room/floor the insight screens are filtered to. UI state only: not saved, back to home on load or home switch. */
  insightScope: SpaceScope;
  communityGoals: CommunityGoal[];
  challenges: Challenge[];
  snapshots: DailySnapshot[];
  activeTimers: CountdownTimer[];
  meterReadings: MeterReading[];
  points: PointsLedger;
  insightState: InsightState;
  certificates: SavingsCertificate[];
  bills: UtilityBill[];
  chatMessages: ChatMessage[];
  smartHome: SmartHomeConfig;
  friends: FriendScore[];
  profileId: string;
  hasSeenOnboarding: boolean;
  isLoading: boolean;
  /** Message from the last failed loadAllData (null when the last load worked). The app must not start on it. */
  loadError: string | null;
  /** True while this home holds generated sample data (set by loadDemoData, cleared by clearDemoData). */
  isDemoData: boolean;
  isWeatherLoading: boolean;

  // Homes
  createHousehold: (name: string) => Promise<string>;
  switchHousehold: (id: string) => Promise<void>;
  renameHousehold: (id: string, name: string) => Promise<void>;
  deleteHousehold: (id: string) => Promise<void>;
  updateHouseholdCloudLink: (id: string, ownerId: string, cloudId: string, revision: number) => Promise<void>;
  exportHouseholdData: () => HouseholdData;
  captureHouseholdData: () => Promise<{ household: Household; data: HouseholdData }>;
  restoreHousehold: (name: string, data: HouseholdData, cloud?: { ownerId: string; id: string; revision: number }) => Promise<string>;
  resetHouseholdData: () => Promise<void>;
  loadAllData: () => Promise<void>;
  loadDemoData: () => Promise<void>;
  /** Removes generated sample data (devices, records, rooms...) while keeping settings. No-op for real homes. */
  clearDemoData: () => Promise<void>;
  refreshDashboard: () => void;
  syncGoals: () => void;
  /** Recomputes goals, challenges and shared goals from the latest data. */
  syncProgress: () => void;

  // Appliances
  addAppliance: (appliance: Omit<Appliance, 'id' | 'createdAt'>) => Promise<string>;
  /** Adds several appliances with one write, one dashboard refresh and one badge/streak update. */
  addAppliances: (items: Omit<Appliance, 'id' | 'createdAt'>[]) => Promise<string[]>;
  updateAppliance: (id: string, updates: Partial<Appliance>) => Promise<void>;
  deleteAppliance: (id: string) => Promise<void>;
  toggleAppliance: (id: string) => Promise<void>;
  setMeasuredWatts: (id: string, watts: number | null) => Promise<void>;
  /** Switches several appliances on or off with one write; returns how many changed. */
  setAppliancesActive: (ids: string[], isActive: boolean) => Promise<number>;

  // Usage
  /**
   * Saves what actually ran on a day (hours per appliance). With `roomId`, only that room's
   * appliances are confirmed: the rest keep the day's earlier hours (or their usual hours).
   */
  logDay: (date: string, hours: Record<string, number>, note?: string, opts?: { roomId?: string }) => Promise<UsageRecord>;
  deleteUsageRecord: (id: string) => Promise<void>;
  addMeterReading: (reading: { value: number; takenAt: string; note?: string }) => Promise<{ daysUpdated: number }>;
  deleteMeterReading: (id: string) => Promise<void>;
  addBill: (bill: Omit<UtilityBill, 'id' | 'createdAt'>) => Promise<void>;
  deleteBill: (id: string) => Promise<void>;
  /** Legacy: saves today's profile estimate (never replaces a logged or metered day). */
  saveUsageRecord: () => Promise<void>;

  // Reminders
  addReminder: (reminder: Omit<Reminder, 'id'>) => Promise<void>;
  updateReminder: (id: string, updates: Partial<Reminder>) => Promise<void>;
  deleteReminder: (id: string) => Promise<void>;

  // Goals
  addGoal: (goal: Omit<UserGoal, 'id' | 'createdAt' | 'currentValue' | 'isAchieved'>) => Promise<void>;
  updateGoal: (id: string, updates: Partial<UserGoal>) => Promise<void>;
  deleteGoal: (id: string) => Promise<void>;

  // Rooms and floors
  /** Creates a room and returns its id. Names are unique per floor. */
  addRoom: (input: RoomInput | Room) => Promise<string>;
  updateRoom: (id: string, updates: RoomUpdate) => Promise<void>;
  /** Deletes a room; its appliances become unassigned (or move to `moveToRoomId`). */
  deleteRoom: (id: string, moveToRoomId?: string) => Promise<void>;
  assignApplianceToRoom: (applianceId: string, roomId: string) => Promise<void>;
  unassignAppliance: (applianceId: string) => Promise<void>;
  /** Moves an appliance to a room, or out of every room with null. */
  setApplianceRoom: (applianceId: string, roomId: string | null) => Promise<void>;
  addFloor: (name: string) => Promise<string>;
  updateFloor: (id: string, updates: { name?: string; order?: number }) => Promise<void>;
  /** Deletes a floor; its rooms stay, without a floor. */
  deleteFloor: (id: string) => Promise<void>;
  moveRoomToFloor: (roomId: string, floorId: string | null) => Promise<void>;
  /** Orders floors as listed (lowest first); unlisted floors keep their order after them. */
  reorderFloors: (ids: string[]) => Promise<void>;
  setInsightScope: (scope: SpaceScope) => void;

  // Shared goals
  addCommunityGoal: (goal: Omit<CommunityGoal, 'id' | 'createdAt' | 'currentEnergy' | 'isAchieved'> & { id?: string; createdAt?: string }) => Promise<string>;
  updateCommunityGoal: (id: string, updates: Partial<CommunityGoal>) => Promise<void>;
  deleteCommunityGoal: (id: string) => Promise<void>;
  addContribution: (goalId: string, contribution: { participant: string; kWh: number; note?: string }) => Promise<void>;
  removeContribution: (goalId: string, contributionId: string) => Promise<void>;

  // Challenges
  addChallenge: (challenge: Omit<Challenge, 'id' | 'currentProgress' | 'isCompleted'>) => Promise<void>;
  updateChallenge: (id: string, updates: Partial<Challenge>) => Promise<void>;
  completeChallenge: (id: string) => Promise<void>;
  deleteChallenge: (id: string) => Promise<void>;
  checkInChallenge: (id: string) => Promise<void>;

  // Impact
  generateDailySnapshot: () => Promise<DailySnapshot>;
  saveDailySnapshot: (snapshot: DailySnapshot) => Promise<void>;
  issueSavingsCertificate: () => Promise<SavingsCertificate>;
  addCountdownTimer: (timer: Omit<CountdownTimer, 'id'>) => Promise<void>;
  updateTimer: (id: string) => Promise<void>;
  removeTimer: (id: string) => Promise<void>;

  // Insights (tips and recommendations)
  dismissInsight: (id: string) => Promise<void>;
  restoreInsight: (id: string) => Promise<void>;
  markInsightDone: (id: string, reason?: string) => Promise<void>;
  undoInsightDone: (id: string) => Promise<void>;
  toggleInsightSaved: (id: string) => Promise<void>;
  applyApplianceChange: (insightId: string, applianceId: string, changes: Partial<Appliance>, savingsKwh: number, reason: string) => Promise<void>;
  undoInsight: (insightId: string) => Promise<void>;

  // Social
  getScoreSummary: () => ScoreSummary;
  getScoreCode: () => string;
  getGoalInviteCode: (goalId: string) => string;
  getContributionCode: (goalId: string) => string;
  importShareCode: (text: string) => Promise<ImportResult>;
  removeFriend: (id: string) => Promise<void>;

  // Assistant & smart home
  appendChatMessages: (messages: ChatMessage[]) => Promise<void>;
  updateChatMessage: (id: string, updates: Partial<ChatMessage>) => Promise<void>;
  clearChat: () => Promise<void>;
  updateSmartHome: (updates: Partial<SmartHomeConfig>) => Promise<void>;

  // Settings, streaks, badges, points
  updateSettings: (updates: Partial<AppSettings>) => Promise<void>;
  refreshWeatherData: () => Promise<void>;
  updateStreak: () => Promise<void>;
  awardBadge: (badgeId: string) => Promise<void>;
  awardBadges: (badgeIds: string[]) => Promise<void>;
  checkPerformanceBadges: (records: UsageRecord[]) => Promise<void>;
  checkAchievements: () => Promise<void>;
  awardPoints: (key: string, points: number, reason: string) => Promise<void>;
  completeOnboarding: () => Promise<void>;
  /** Shows the intro and setup again on next render (Settings → Replay intro). */
  resetOnboarding: () => Promise<void>;
}

export const useEnergyStore = create<EnergyStore>((set, get) => {
  const pendingMutations = new Set<Promise<unknown>>();
  let transitioning = false;
  let weatherRequest = 0;
  const storageKey = (key: string, id = get().activeHouseholdId) =>
    GLOBAL_KEY_SET.has(key) ? key : householdStorageKey(key, id);

  const writeHomeData = (key: string, value: string, id = get().activeHouseholdId) => {
    const operation = AsyncStorage.setItem(storageKey(key, id), value);
    pendingMutations.add(operation);
    return operation.finally(() => pendingMutations.delete(operation));
  };
  const writeJson = (key: string, value: unknown) => writeHomeData(key, JSON.stringify(value));
  /** Fire-and-forget write used by synchronous recalculations. */
  const persist = (key: string, value: unknown) => { writeJson(key, value).catch(console.error); };

  // Finish outstanding writes before changing homes. While loading the next home,
  // block writes; actions already running can finish their nested actions first.
  const transition = async <T,>(work: () => Promise<T>): Promise<T> => {
    if (transitioning) throw new Error('Please wait for the current home operation to finish.');
    transitioning = true;
    set({ isSwitchingHousehold: true });
    try {
      while (pendingMutations.size) await Promise.allSettled([...pendingMutations]);
      return await work();
    } finally {
      transitioning = false;
      set({ isSwitchingHousehold: false });
    }
  };

  // ── Internal helpers (not wrapped, safe to call from sync recalculations) ──

  /** Awards points once per key. */
  const grantPoints = (key: string, points: number, reason: string) => {
    const ledger = get().points;
    // Sample data is never measured, so it cannot earn points
    if (get().isDemoData || points <= 0 || ledger.events.some((event) => event.key === key)) return;
    const event = { id: uid('pts'), date: new Date().toISOString(), points, reason, key };
    const updated: PointsLedger = {
      total: ledger.total + points,
      events: [event, ...ledger.events].slice(0, MAX_POINT_EVENTS),
    };
    set({ points: updated });
    persist(STORAGE_KEYS.POINTS, updated);
  };

  const revokePoints = (key: string) => {
    const ledger = get().points;
    const event = ledger.events.find((item) => item.key === key);
    if (!event) return;
    const updated: PointsLedger = {
      total: Math.max(ledger.total - event.points, 0),
      events: ledger.events.filter((item) => item.key !== key),
    };
    set({ points: updated });
    persist(STORAGE_KEYS.POINTS, updated);
  };

  const saveInsights = (insightState: InsightState) => {
    set({ insightState });
    return writeJson(STORAGE_KEYS.INSIGHTS, insightState);
  };

  const myName = () => get().settings.displayName?.trim() || 'You';

  /** Rebuilds metered days from the readings, restoring logged days a removed reading covered. */
  const rebuildMeterRecords = async (): Promise<number> => {
    const { meterReadings, appliances, settings } = get();
    const usage = meterDailyUsage(meterReadings);
    const profile = profileDailyKwh(appliances);
    let records = get().usageRecords.flatMap((record): UsageRecord[] => {
      if (record.source !== 'meter' || usage.has(toDayKey(record.date))) return [record];
      if (record.applianceHours) {
        return [{
          ...buildDayRecord({
            id: record.id, date: toDayKey(record.date), appliances: record.appliances, hours: record.applianceHours,
            settings, source: 'logged', note: record.note,
          }),
          // Room-by-room logs keep which hours were confirmed
          ...(record.confirmedAppliances ? { confirmedAppliances: record.confirmedAppliances } : {}),
        }];
      }
      return [];
    });
    for (const [day, kWh] of usage) {
      const index = records.findIndex((r) => toDayKey(r.date) === day);
      const existing = index >= 0 ? records[index] : undefined;
      const meterRecord: UsageRecord = {
        id: existing?.id ?? `record-${day}-meter`,
        date: day,
        appliances: existing?.appliances ?? appliances.map((a) => ({ ...a })),
        totalConsumption: kWh,
        totalCost: round(kWh * settings.electricityRate, 4),
        totalCO2: round(kWh * settings.co2Factor, 4),
        source: 'meter',
        baselineKwh: existing?.baselineKwh ?? round(profile, 4),
        ...(existing?.applianceHours ? { applianceHours: existing.applianceHours } : {}),
        ...(existing?.applianceHours && existing.confirmedAppliances ? { confirmedAppliances: existing.confirmedAppliances } : {}),
        ...(existing?.note ? { note: existing.note } : {}),
      };
      if (index >= 0) records[index] = meterRecord;
      else records.push(meterRecord);
    }
    records = records.sort((a, b) => toDayKey(a.date).localeCompare(toDayKey(b.date)));
    set({ usageRecords: records });
    await writeJson(STORAGE_KEYS.USAGE_RECORDS, records);
    return usage.size;
  };

  /**
   * Records and appliances a goal or challenge scope covers. Home (or a scope whose room/floor is
   * gone) gets the store's own lists, so whole-home results are exactly as before. Results are
   * cached per scope for one sync pass.
   */
  const scopeResolver = () => {
    const { usageRecords, appliances, rooms, floors, settings } = get();
    const cache = new Map<string, { records: UsageRecord[]; appliances: Appliance[] }>();
    return (scope: SpaceScope | undefined) => {
      const valid = normalizeScope(scope, rooms, floors);
      if (valid.kind === 'home') return { records: usageRecords, appliances };
      const key = valid.kind === 'room' ? `room:${valid.roomId}` : `floor:${valid.floorId}`;
      let data = cache.get(key);
      if (!data) {
        data = {
          records: scopeRecords(usageRecords, valid, { appliances, rooms, floors, settings }),
          appliances: appliancesInScope(valid, appliances, rooms),
        };
        cache.set(key, data);
      }
      return data;
    };
  };

  /** Scope to store on a goal/challenge: absent for the whole home; throws when the room/floor is gone. */
  const cleanScope = (scope: SpaceScope | undefined): SpaceScope | undefined => {
    if (!scope || isHomeScope(scope)) return undefined;
    if (!isScopeValid(scope, get().rooms, get().floors)) throw new Error('That room or floor no longer exists.');
    return scope;
  };

  /**
   * A reminder targets General, one room or one appliance: a roomId whose room is gone is
   * cleared, and when both targets are set only `prefer` is kept.
   */
  const tidyReminder = (reminder: Reminder, prefer: 'room' | 'appliance'): Reminder => {
    let next = reminder;
    if ('roomId' in next && !(next.roomId && get().rooms.some((room) => room.id === next.roomId))) next = omit(next, 'roomId');
    if ('applianceId' in next && !next.applianceId) next = omit(next, 'applianceId');
    if (next.roomId && next.applianceId) next = omit(next, prefer === 'room' ? 'applianceId' : 'roomId');
    return next;
  };

  /** An appliance's roomId only when that room exists (unknown rooms are cleared). */
  const withKnownRoom = (appliance: Appliance): Appliance =>
    appliance.roomId && get().rooms.some((room) => room.id === appliance.roomId)
      ? appliance
      : 'roomId' in appliance ? omit(appliance, 'roomId') : appliance;

  /**
   * Saves rooms/floors/appliances after a membership change: rebuilds every room's appliance
   * copy from Appliance.roomId and writes only the lists that changed.
   */
  const commitSpaces = async (next: { appliances?: Appliance[]; rooms?: Room[]; floors?: Floor[] }) => {
    const state = get();
    const appliances = next.appliances ?? state.appliances;
    const floors = next.floors ?? state.floors;
    const derived = deriveRoomCopies(appliances, next.rooms ?? state.rooms);
    const roomsChanged = derived.length !== state.rooms.length || derived.some((room, index) => room !== state.rooms[index]);
    const rooms = roomsChanged ? derived : state.rooms;
    set({ appliances, rooms, floors, insightScope: normalizeScope(state.insightScope, rooms, floors) });
    const writes: Promise<void>[] = [];
    if (appliances !== state.appliances) writes.push(writeJson(STORAGE_KEYS.APPLIANCES, appliances));
    if (roomsChanged) writes.push(writeJson(STORAGE_KEYS.ROOMS, rooms));
    if (floors !== state.floors) writes.push(writeJson(STORAGE_KEYS.FLOORS, floors));
    await Promise.all(writes);
  };

  /** Moves goals and challenges whose scope matches to `replacement` (home = no scope). */
  const rescopeTargets = async (matches: (scope: SpaceScope) => boolean, replacement: SpaceScope) => {
    const apply = <T extends { scope?: SpaceScope }>(item: T): T => {
      if (!item.scope || !matches(item.scope)) return item;
      return isHomeScope(replacement) ? omit(item, 'scope') : { ...item, scope: replacement };
    };
    const { goals, challenges } = get();
    const nextGoals = goals.map(apply);
    const nextChallenges = challenges.map(apply);
    if (nextGoals.some((goal, index) => goal !== goals[index])) {
      set({ goals: nextGoals });
      await writeJson(STORAGE_KEYS.GOALS, nextGoals);
    }
    if (nextChallenges.some((challenge, index) => challenge !== challenges[index])) {
      set({ challenges: nextChallenges });
      await writeJson(STORAGE_KEYS.CHALLENGES, nextChallenges);
    }
  };

  const syncChallengesInternal = () => {
    const { challenges, usageRecords, settings } = get();
    if (challenges.length === 0) return;
    const now = new Date();
    const newlyCompleted: Challenge[] = [];
    let changed = false;
    const resolve = scopeResolver();
    const updated = challenges.map((challenge) => {
      // Only energy/cost challenges can cover a room or floor; streaks and habits are home-wide
      const records = challenge.type === 'energy' || challenge.type === 'cost' ? resolve(challenge.scope).records : usageRecords;
      const result = evaluateChallenge(challenge, records, settings.electricityRate, now);
      if (result.currentProgress === challenge.currentProgress && result.status === challenge.status &&
          result.isCompleted === challenge.isCompleted && result.completedAt === challenge.completedAt) {
        return challenge;
      }
      changed = true;
      if (result.isCompleted && !challenge.isCompleted) newlyCompleted.push(challenge);
      return { ...challenge, ...result };
    });
    if (!changed) return;
    set({ challenges: updated });
    persist(STORAGE_KEYS.CHALLENGES, updated);
    for (const challenge of newlyCompleted) {
      grantPoints(`challenge:${challenge.id}`, challenge.points ?? challengePoints(challenge), `Completed “${challenge.title}”`);
    }
  };

  const syncCommunityInternal = () => {
    const { communityGoals, usageRecords } = get();
    if (communityGoals.length === 0) return;
    const now = new Date();
    const todayKey = dayKey(now);
    let changed = false;
    const updated = communityGoals.map((goal) => {
      const me = goal.me || myName();
      const last = periodLastDay(goal.createdAt, goal.deadline);
      const to = last < todayKey ? last : todayKey;
      const auto = round(recordsInRange(normalizeRecords(usageRecords), toDayKey(goal.createdAt), to)
        .reduce((sum, r) => sum + Math.max(0, recordSavings(r)), 0), 3);
      const others = (goal.contributions ?? []).filter((c) => c.source !== 'auto');
      const contributions: CommunityContribution[] = auto > 0
        ? [{ id: `auto-${goal.id}`, participant: me, kWh: auto, date: now.toISOString(), source: 'auto' }, ...others]
        : others;
      const currentEnergy = round(contributions.reduce((sum, c) => sum + c.kWh, 0), 3);
      const participants = [...new Set([...goal.participants, ...contributions.map((c) => c.participant)])];
      const isAchieved = goal.targetEnergy > 0 && currentEnergy >= goal.targetEnergy;
      const previousAuto = goal.contributions?.find((c) => c.source === 'auto')?.kWh ?? 0;
      if (currentEnergy === goal.currentEnergy && isAchieved === goal.isAchieved && previousAuto === auto &&
          participants.length === goal.participants.length) {
        return goal;
      }
      changed = true;
      if (isAchieved && !goal.isAchieved) grantPoints(`community:${goal.id}`, POINTS.communityGoal, `Reached “${goal.title}” together`);
      return {
        ...goal, contributions, currentEnergy, participants, isAchieved,
        achievedAt: isAchieved ? goal.achievedAt ?? now.toISOString() : undefined,
      };
    });
    if (!changed) return;
    set({ communityGoals: updated });
    persist(STORAGE_KEYS.COMMUNITY_GOALS, updated);
  };

  const trackActions = (state: EnergyStore): EnergyStore => {
    const keys = [
      'loadDemoData', 'addAppliance', 'updateAppliance', 'deleteAppliance', 'toggleAppliance', 'setMeasuredWatts',
      'logDay', 'deleteUsageRecord', 'addMeterReading', 'deleteMeterReading', 'addBill', 'deleteBill',
      'addReminder', 'updateReminder', 'deleteReminder', 'addGoal', 'updateGoal', 'deleteGoal',
      'updateSettings', 'saveUsageRecord', 'updateStreak', 'awardBadge', 'awardBadges',
      'checkPerformanceBadges', 'checkAchievements', 'awardPoints', 'addRoom', 'updateRoom', 'deleteRoom',
      'assignApplianceToRoom', 'unassignAppliance', 'addCommunityGoal', 'updateCommunityGoal', 'deleteCommunityGoal',
      'addContribution', 'removeContribution', 'addChallenge', 'updateChallenge', 'completeChallenge',
      'deleteChallenge', 'checkInChallenge', 'saveDailySnapshot', 'issueSavingsCertificate', 'addCountdownTimer',
      'updateTimer', 'removeTimer', 'dismissInsight', 'restoreInsight', 'markInsightDone', 'undoInsightDone',
      'toggleInsightSaved', 'applyApplianceChange', 'undoInsight', 'importShareCode', 'removeFriend',
      'appendChatMessages', 'updateChatMessage', 'clearChat', 'updateSmartHome', 'resetHouseholdData',
      'resetOnboarding', 'addAppliances', 'clearDemoData', 'setApplianceRoom', 'addFloor', 'updateFloor',
      'deleteFloor', 'moveRoomToFloor', 'reorderFloors', 'setAppliancesActive',
    ] as const;
    for (const key of keys) {
      const action = state[key] as (...args: unknown[]) => Promise<unknown>;
      Object.assign(state, { [key]: (...args: unknown[]) => {
        if (transitioning && pendingMutations.size === 0) {
          return Promise.reject(new Error('Please wait while your home is loading.'));
        }
        const operation = action(...args);
        pendingMutations.add(operation);
        return operation.finally(() => pendingMutations.delete(operation));
      } });
    }
    return state;
  };

  const HOME_DATA_KEYS = Object.values(STORAGE_KEYS).filter((key) => !GLOBAL_KEY_SET.has(key));

  return trackActions({
  households: [DEFAULT_HOUSEHOLD],
  activeHouseholdId: DEFAULT_HOUSEHOLD.id,
  isSwitchingHousehold: false,
  appliances: [],
  usageRecords: [],
  tips: [],
  reminders: [],
  goals: [],
  streak: EMPTY_STREAK,
  badges: INITIAL_BADGES,
  settings: DEFAULT_SETTINGS,
  weatherData: null,
  dashboardData: null,
  rooms: [],
  floors: [],
  insightScope: HOME_SCOPE,
  communityGoals: [],
  challenges: [],
  snapshots: [],
  activeTimers: [],
  meterReadings: [],
  points: EMPTY_LEDGER,
  insightState: EMPTY_INSIGHTS,
  certificates: [],
  bills: [],
  chatMessages: [],
  smartHome: DEFAULT_SMART_HOME,
  friends: [],
  profileId: '',
  hasSeenOnboarding: false,
  isLoading: true,
  loadError: null,
  isDemoData: false,
  isWeatherLoading: false,

  // ─── Homes ──────────────────────────────────────────────────────

  createHousehold: (name) => transition(async () => {
    const cleaned = validateHouseholdName(name, get().households);
    const id = `home-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const household: Household = { id, name: cleaned, createdAt: new Date().toISOString() };
    await AsyncStorage.setItem(storageKey(STORAGE_KEYS.SETTINGS, id), JSON.stringify(pickHomeSettings(get().settings)));
    const households = [...get().households, household];
    await AsyncStorage.setItem(HOUSEHOLDS_KEY, JSON.stringify(households));
    set({ households });
    return id;
  }),

  switchHousehold: (id) => transition(async () => {
    if (!get().households.some(home => home.id === id)) throw new Error('Home not found.');
    if (id === get().activeHouseholdId) return;
    const previousId = get().activeHouseholdId;
    ++weatherRequest;
    await AsyncStorage.setItem(ACTIVE_HOUSEHOLD_KEY, id);
    try {
      await get().loadAllData();
    } catch (error) {
      await AsyncStorage.setItem(ACTIVE_HOUSEHOLD_KEY, previousId);
      throw error;
    }
  }),

  renameHousehold: (id, name) => transition(async () => {
    if (!get().households.some(home => home.id === id)) throw new Error('Home not found.');
    const cleaned = validateHouseholdName(name, get().households, id);
    const households = get().households.map(home => home.id === id ? { ...home, name: cleaned } : home);
    await AsyncStorage.setItem(HOUSEHOLDS_KEY, JSON.stringify(households));
    set({ households });
  }),

  deleteHousehold: (id) => transition(async () => {
    if (id === get().activeHouseholdId) throw new Error('Switch to another home before deleting this one.');
    if (!get().households.some(home => home.id === id)) throw new Error('Home not found.');
    const households = get().households.filter(home => home.id !== id);
    if (!households.length) throw new Error('Keep at least one home.');
    await AsyncStorage.setItem(HOUSEHOLDS_KEY, JSON.stringify(households));
    set({ households });
    // Only this home's data is removed; device-wide keys are shared by all homes.
    await AsyncStorage.multiRemove(HOME_DATA_KEYS.map(key => storageKey(key, id)));
  }),

  updateHouseholdCloudLink: (id, ownerId, cloudId, revision) => transition(async () => {
    const households = get().households.map(home => home.id === id
      ? { ...home, cloudOwnerId: ownerId, cloudId, cloudRevision: revision } : home);
    await AsyncStorage.setItem(HOUSEHOLDS_KEY, JSON.stringify(households));
    set({ households });
  }),

  exportHouseholdData: () => {
    const state = get();
    const { electricityRate, currency, co2Factor, weatherLocation } = state.settings;
    return JSON.parse(JSON.stringify({
      appliances: state.appliances, usageRecords: state.usageRecords, reminders: state.reminders,
      goals: state.goals, streak: state.streak, badges: state.badges, rooms: state.rooms, floors: state.floors,
      communityGoals: state.communityGoals, challenges: state.challenges, snapshots: state.snapshots,
      activeTimers: state.activeTimers, settings: { electricityRate, currency, co2Factor, weatherLocation },
      meterReadings: state.meterReadings, points: state.points, insightState: state.insightState,
      certificates: state.certificates, bills: state.bills,
    })) as HouseholdData;
  },

  captureHouseholdData: () => transition(async () => ({
    household: { ...get().households.find(home => home.id === get().activeHouseholdId)! },
    data: get().exportHouseholdData(),
  })),

  restoreHousehold: (name, input, cloud) => transition(async () => {
    const data = validateHouseholdData(input);
    const cleaned = validateHouseholdName(name, get().households);
    const id = `home-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const household: Household = { id, name: cleaned, createdAt: new Date().toISOString(),
      ...(cloud ? { cloudId: cloud.id, cloudOwnerId: cloud.ownerId, cloudRevision: cloud.revision } : {}),
    };
    const values: [string, unknown][] = [
      [STORAGE_KEYS.APPLIANCES, data.appliances], [STORAGE_KEYS.USAGE_RECORDS, data.usageRecords],
      [STORAGE_KEYS.REMINDERS, data.reminders], [STORAGE_KEYS.GOALS, data.goals],
      [STORAGE_KEYS.STREAK, data.streak], [STORAGE_KEYS.BADGES, data.badges],
      [STORAGE_KEYS.ROOMS, data.rooms], [STORAGE_KEYS.COMMUNITY_GOALS, data.communityGoals],
      [STORAGE_KEYS.CHALLENGES, data.challenges], [STORAGE_KEYS.SNAPSHOTS, data.snapshots],
      [STORAGE_KEYS.TIMERS, data.activeTimers],
      [STORAGE_KEYS.SETTINGS, { ...pickHomeSettings(get().settings), ...data.settings }],
    ];
    if (data.meterReadings) values.push([STORAGE_KEYS.METER_READINGS, data.meterReadings]);
    if (data.points) values.push([STORAGE_KEYS.POINTS, data.points]);
    if (data.insightState) values.push([STORAGE_KEYS.INSIGHTS, data.insightState]);
    if (data.certificates) values.push([STORAGE_KEYS.CERTIFICATES, data.certificates]);
    if (data.bills) values.push([STORAGE_KEYS.BILLS, data.bills]);
    if (data.floors) values.push([STORAGE_KEYS.FLOORS, data.floors]);
    await AsyncStorage.multiSet(values.map(([key, value]) => [storageKey(key, id), JSON.stringify(value)]));
    const households = [...get().households, household];
    await AsyncStorage.setItem(HOUSEHOLDS_KEY, JSON.stringify(households));
    set({ households });
    return id;
  }),

  resetHouseholdData: async () => {
    const keys = HOME_DATA_KEYS.filter((key) => key !== STORAGE_KEYS.SETTINGS && key !== STORAGE_KEYS.SMART_HOME);
    await AsyncStorage.multiRemove(keys.map((key) => storageKey(key)));
    set({
      appliances: [], usageRecords: [], reminders: [], goals: [], streak: EMPTY_STREAK, badges: mergeBadges([]),
      rooms: [], floors: [], insightScope: HOME_SCOPE, communityGoals: [], challenges: [], snapshots: [],
      activeTimers: [], meterReadings: [], points: EMPTY_LEDGER, insightState: EMPTY_INSIGHTS, certificates: [],
      bills: [], chatMessages: [], isDemoData: false,
    });
    get().refreshDashboard();
  },

  clearDemoData: async () => {
    if (!get().isDemoData) return;
    await get().resetHouseholdData();
  },

  // ─── Derived data ───────────────────────────────────────────────

  refreshDashboard: () => {
    const { appliances, settings, weatherData, rooms } = get();
    if (appliances.length === 0) {
      set({ dashboardData: null, tips: [] });
      get().syncProgress();
      return;
    }

    const consumptions = calculateEnergyConsumptions(
      appliances,
      settings.electricityRate,
      settings.co2Factor,
    );
    const categoryConsumptions = calculateConsumptionByCategory(appliances, settings.electricityRate);
    const topConsumers = getTopConsumers(consumptions, 3);
    const totalEnergyConsumed = consumptions.reduce((sum, consumption) => sum + consumption.monthlyConsumption, 0);
    const totalCost = calculateCost(totalEnergyConsumed, settings.electricityRate);
    const totalCO2 = calculateCO2Emissions(totalEnergyConsumed, settings.co2Factor);

    set({
      dashboardData: {
        totalEnergyConsumed,
        totalCost,
        totalCO2Saved: totalCO2,
        treesEquivalent: co2ToTrees(totalCO2),
        topConsumers,
        consumptionByCategory: categoryConsumptions,
      }
    });

    // Rooms only add room names, appliance/room tags and room-level tips; ids never change
    const energyTips = generateEnergyTips(appliances, consumptions, rooms);
    const weatherTips = weatherData
      ? getWeatherBasedTips(weatherData.temperature, weatherData.season, weatherData.humidity, appliances)
      : [];
    const predictiveTips = PredictionEngine.generatePredictiveTips(
      appliances, weatherData, settings.electricityRate, settings.co2Factor, settings.currency, rooms,
    );
    // One tip per id: the first source wins
    const seen = new Set<string>();
    const tips = [...energyTips, ...weatherTips, ...predictiveTips].filter((tip) => {
      if (seen.has(tip.id)) return false;
      seen.add(tip.id);
      return true;
    });
    set({ tips });
    get().syncProgress();
  },

  syncGoals: () => {
    const { goals, usageRecords, appliances, settings } = get();
    if (goals.length === 0) return;
    const now = new Date();
    const resolve = scopeResolver();
    const updatedGoals = goals.map((goal) => {
      // Room/floor goals see only that space's share of each day (home goals: unchanged)
      const scoped = goal.scope ? resolve(goal.scope) : { records: usageRecords, appliances };
      const result = evaluateGoal(goal, scoped.records, scoped.appliances, settings, now);
      return {
        ...goal,
        currentValue: result.currentValue,
        projectedValue: result.projectedValue,
        status: result.status,
        isAchieved: result.isAchieved,
        loggedDays: result.loggedDays,
      };
    });

    const hasChanged = updatedGoals.some((goal, index) => {
      const before = goals[index];
      return goal.currentValue !== before.currentValue || goal.isAchieved !== before.isAchieved ||
        goal.status !== before.status || goal.projectedValue !== before.projectedValue || goal.loggedDays !== before.loggedDays;
    });

    if (hasChanged) {
      set({ goals: updatedGoals });
      writeHomeData(STORAGE_KEYS.GOALS, JSON.stringify(updatedGoals)).catch(console.error);
    }
  },

  syncProgress: () => {
    get().syncGoals();
    syncChallengesInternal();
    syncCommunityInternal();
  },

  loadAllData: async () => {
    try {
      if (!get().isSwitchingHousehold) set({ isLoading: true });
      set({ loadError: null });
      const [rawHomes, storedActive, rawDevice, rawFriends, storedProfileId] = await Promise.all([
        AsyncStorage.getItem(HOUSEHOLDS_KEY), AsyncStorage.getItem(ACTIVE_HOUSEHOLD_KEY),
        AsyncStorage.getItem(GLOBAL_KEYS.DEVICE_SETTINGS), AsyncStorage.getItem(GLOBAL_KEYS.FRIENDS),
        AsyncStorage.getItem(GLOBAL_KEYS.PROFILE_ID),
      ]);
      const parsedHomes = parseStored<unknown>(rawHomes, [DEFAULT_HOUSEHOLD]);
      const households = Array.isArray(parsedHomes) && parsedHomes.length > 0 && parsedHomes.every(isHousehold)
        ? parsedHomes : [DEFAULT_HOUSEHOLD];
      const activeHouseholdId = households.some(home => home.id === storedActive)
        ? storedActive! : households[0].id;
      const read = (key: string) => AsyncStorage.getItem(storageKey(key, activeHouseholdId));

      const [
        storedAppliances, storedRecords, storedReminders, storedGoals,
        storedStreak, storedBadges, storedSettings, storedRooms,
        storedCommunityGoals, storedChallenges, storedSnapshots, storedTimers,
        storedOnboarding, storedMeter, storedPoints, storedInsights, storedCertificates,
        storedBills, storedChat, storedSmartHome, storedDemo, storedFloors,
      ] = await Promise.all([
        read(STORAGE_KEYS.APPLIANCES),
        read(STORAGE_KEYS.USAGE_RECORDS),
        read(STORAGE_KEYS.REMINDERS),
        read(STORAGE_KEYS.GOALS),
        read(STORAGE_KEYS.STREAK),
        read(STORAGE_KEYS.BADGES),
        read(STORAGE_KEYS.SETTINGS),
        read(STORAGE_KEYS.ROOMS),
        read(STORAGE_KEYS.COMMUNITY_GOALS),
        read(STORAGE_KEYS.CHALLENGES),
        read(STORAGE_KEYS.SNAPSHOTS),
        read(STORAGE_KEYS.TIMERS),
        read(STORAGE_KEYS.ONBOARDING),
        read(STORAGE_KEYS.METER_READINGS),
        read(STORAGE_KEYS.POINTS),
        read(STORAGE_KEYS.INSIGHTS),
        read(STORAGE_KEYS.CERTIFICATES),
        read(STORAGE_KEYS.BILLS),
        read(STORAGE_KEYS.CHAT),
        read(STORAGE_KEYS.SMART_HOME),
        read(STORAGE_KEYS.DEMO),
        read(STORAGE_KEYS.FLOORS),
      ]);

      const homeSettings = parseStored<Partial<AppSettings>>(storedSettings, {});
      // Device preferences used to live in each home's settings; the first load migrates them.
      const deviceSettings = rawDevice !== null
        ? parseStored<Partial<AppSettings>>(rawDevice, {})
        : pickDeviceSettings(homeSettings);
      const loadedSettings: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...pickHomeSettings(homeSettings),
        ...pickDeviceSettings(deviceSettings),
      };
      if (rawDevice === null && Object.keys(deviceSettings).length > 0) {
        AsyncStorage.setItem(GLOBAL_KEYS.DEVICE_SETTINGS, JSON.stringify(deviceSettings)).catch(console.error);
      }
      let profileId = storedProfileId ?? '';
      if (!/^[a-zA-Z0-9_-]{6,60}$/.test(profileId)) {
        profileId = `sv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        AsyncStorage.setItem(GLOBAL_KEYS.PROFILE_ID, profileId).catch(console.error);
      }
      const ledger = parseStored<PointsLedger>(storedPoints, EMPTY_LEDGER);
      const insights = parseStored<InsightState>(storedInsights, EMPTY_INSIGHTS);
      const smartHome = parseStored<SmartHomeConfig>(storedSmartHome, DEFAULT_SMART_HOME);
      // Rooms: Appliance.roomId is the source of truth; legacy room lists are adopted once
      const floors = parseStored<Floor[]>(storedFloors, []).filter((floor) =>
        Boolean(floor) && typeof floor.id === 'string' && typeof floor.name === 'string');
      const spaces = migrateSpaces(
        parseStored<Appliance[]>(storedAppliances, []),
        parseStored<Room[]>(storedRooms, []).filter((room) => Boolean(room) && typeof room.id === 'string'),
        floors,
      );
      if (spaces.changed) {
        writeHomeData(STORAGE_KEYS.APPLIANCES, JSON.stringify(spaces.appliances), activeHouseholdId).catch(console.error);
        writeHomeData(STORAGE_KEYS.ROOMS, JSON.stringify(spaces.rooms), activeHouseholdId).catch(console.error);
      }

      set({
        households, activeHouseholdId,
        weatherData: null,
        appliances: spaces.appliances,
        usageRecords: parseStored(storedRecords, []),
        reminders: parseStored(storedReminders, []),
        goals: parseStored(storedGoals, []),
        streak: parseStored(storedStreak, EMPTY_STREAK),
        badges: mergeBadges(parseStored(storedBadges, INITIAL_BADGES)),
        settings: loadedSettings,
        rooms: spaces.rooms,
        floors,
        insightScope: HOME_SCOPE,
        communityGoals: parseStored(storedCommunityGoals, []),
        challenges: parseStored(storedChallenges, []),
        snapshots: parseStored(storedSnapshots, []),
        activeTimers: parseStored(storedTimers, []),
        meterReadings: parseStored(storedMeter, []),
        points: ledger && Array.isArray(ledger.events) ? ledger : EMPTY_LEDGER,
        insightState: { ...EMPTY_INSIGHTS, ...(insights && typeof insights === 'object' ? insights : {}) },
        certificates: parseStored(storedCertificates, []),
        bills: parseStored(storedBills, []),
        chatMessages: parseStored(storedChat, []),
        smartHome: { ...DEFAULT_SMART_HOME, ...(smartHome && typeof smartHome === 'object' ? smartHome : {}) },
        friends: parseStored(rawFriends, []),
        profileId,
        hasSeenOnboarding: storedOnboarding === 'true',
        isDemoData: storedDemo === 'true',
      });

      // After load, fetch weather in the background (never blocks startup)
      set({ isWeatherLoading: true });
      const request = ++weatherRequest;
      fetchWeatherData(loadedSettings.weatherLocation)
        .then(data => {
          if (request !== weatherRequest || get().activeHouseholdId !== activeHouseholdId) return;
          set({ weatherData: data });
          get().refreshDashboard();
        })
        .catch(error => console.warn('Weather refresh failed:', error))
        .finally(() => { if (request === weatherRequest) set({ isWeatherLoading: false }); });

      get().refreshDashboard();
    } catch (error) {
      console.error('Error loading data:', error);
      if (get().isSwitchingHousehold) throw error;
      // Stay on a failure screen instead of starting as a brand-new install over unread data
      set({ loadError: error instanceof Error && error.message ? error.message : 'Could not read saved data.' });
    } finally {
      set({ isLoading: false });
    }
  },

  loadDemoData: async () => {
    const demo = generateDemoData(get().settings);
    // Sample rooms/floors only fill an empty layout; the user's own rooms are never replaced
    const useDemoRooms = get().rooms.length === 0;
    const useDemoFloors = useDemoRooms && get().floors.length === 0;
    const floors = useDemoFloors ? demo.floors : get().floors;
    const spaces = migrateSpaces(demo.appliances, useDemoRooms ? demo.rooms : get().rooms, floors);
    // With the user's own rooms kept, the sample rooms do not exist: the history's snapshot copies
    // follow the appliances (unassigned) instead of pointing at missing rooms
    const roomOfAppliance = new Map(spaces.appliances.map((a) => [a.id, a.roomId]));
    const usageRecords = useDemoRooms ? demo.usageRecords : demo.usageRecords.map((record) => ({
      ...record,
      appliances: record.appliances.map((copy) => {
        const roomId = roomOfAppliance.get(copy.id);
        return roomId ? { ...copy, roomId } : omit(copy, 'roomId');
      }),
    }));
    set({ appliances: spaces.appliances, usageRecords, isDemoData: true });
    await writeHomeData(STORAGE_KEYS.DEMO, 'true');
    await writeHomeData(STORAGE_KEYS.APPLIANCES, JSON.stringify(spaces.appliances));
    await writeHomeData(STORAGE_KEYS.USAGE_RECORDS, JSON.stringify(usageRecords));
    if (useDemoRooms || spaces.rooms !== get().rooms) {
      set({ rooms: spaces.rooms });
      await writeJson(STORAGE_KEYS.ROOMS, spaces.rooms);
    }
    if (useDemoFloors) {
      set({ floors });
      await writeJson(STORAGE_KEYS.FLOORS, floors);
    }
    set({ insightScope: normalizeScope(get().insightScope, get().rooms, get().floors) });
    get().refreshDashboard();
  },

  // ─── Appliances ─────────────────────────────────────────────────

  addAppliance: async (applianceData) => {
    const { appliances, awardBadge, updateStreak, refreshDashboard } = get();
    const newAppliance: Appliance = withKnownRoom({
      ...applianceData,
      id: uid('appliance'),
      createdAt: new Date().toISOString(),
    });
    const updated = [...appliances, newAppliance];
    await commitSpaces({ appliances: updated });
    if (updated.length === 1) await awardBadge('badge-1');
    await updateStreak();
    refreshDashboard();
    if (newAppliance.roomId) await get().checkAchievements();
    return newAppliance.id;
  },

  addAppliances: async (items) => {
    if (items.length === 0) return [];
    const { appliances } = get();
    const createdAt = new Date().toISOString();
    const created: Appliance[] = items.map((item) => withKnownRoom({ ...item, id: uid('appliance'), createdAt }));
    const updated = [...appliances, ...created];
    await commitSpaces({ appliances: updated });
    if (appliances.length === 0) await get().awardBadge('badge-1');
    await get().updateStreak();
    get().refreshDashboard();
    if (created.some((appliance) => appliance.roomId)) await get().checkAchievements();
    return created.map((appliance) => appliance.id);
  },

  updateAppliance: async (id, updates) => {
    const { appliances, refreshDashboard } = get();
    const movesRoom = 'roomId' in updates;
    const updated = appliances.map((app) => {
      if (app.id !== id) return app;
      const next = { ...app, ...updates };
      return movesRoom ? withKnownRoom(next) : next;
    });
    if (movesRoom) {
      await commitSpaces({ appliances: updated });
    } else {
      set({ appliances: updated });
      await writeHomeData(STORAGE_KEYS.APPLIANCES, JSON.stringify(updated));
    }
    refreshDashboard();
    if (updates.hardwareLink || (movesRoom && updates.roomId)) await get().checkAchievements();
  },

  deleteAppliance: async (id) => {
    const { appliances, rooms, reminders, refreshDashboard } = get();
    const updated = appliances.filter((app) => app.id !== id);
    set({ appliances: updated });
    await writeHomeData(STORAGE_KEYS.APPLIANCES, JSON.stringify(updated));

    // Drop references to the removed appliance so rooms and reminders stay consistent
    if (rooms.some((room) => room.appliances.includes(id))) {
      const updatedRooms = rooms.map((room) => ({
        ...room,
        appliances: room.appliances.filter((applianceId) => applianceId !== id),
      }));
      set({ rooms: updatedRooms });
      await writeHomeData(STORAGE_KEYS.ROOMS, JSON.stringify(updatedRooms));
    }
    if (reminders.some((reminder) => reminder.applianceId === id)) {
      const updatedReminders = reminders.map((reminder) =>
        reminder.applianceId === id ? { ...reminder, applianceId: undefined } : reminder,
      );
      set({ reminders: updatedReminders });
      await writeHomeData(STORAGE_KEYS.REMINDERS, JSON.stringify(updatedReminders));
    }
    refreshDashboard();
  },

  toggleAppliance: async (id) => {
    const app = get().appliances.find((a) => a.id === id);
    if (app) await get().updateAppliance(id, { isActive: !app.isActive });
  },

  setMeasuredWatts: async (id, watts) => {
    const updated = get().appliances.map((app) => {
      if (app.id !== id) return app;
      if (watts === null || !Number.isFinite(watts)) return omit(omit(app, 'measuredWatts'), 'measuredAt');
      return { ...app, measuredWatts: Math.max(round(watts, 1), 0), measuredAt: new Date().toISOString() };
    });
    set({ appliances: updated });
    await writeJson(STORAGE_KEYS.APPLIANCES, updated);
  },

  setAppliancesActive: async (ids, isActive) => {
    const targets = new Set(ids);
    let changed = 0;
    const updated = get().appliances.map((app) => {
      if (!targets.has(app.id) || app.isActive === isActive) return app;
      changed += 1;
      return { ...app, isActive };
    });
    if (changed === 0) return 0;
    set({ appliances: updated });
    await writeJson(STORAGE_KEYS.APPLIANCES, updated);
    get().refreshDashboard();
    return changed;
  },

  // ─── Usage ──────────────────────────────────────────────────────

  logDay: async (date, hours, note, opts) => {
    const { appliances, settings, usageRecords, rooms } = get();
    if (appliances.length === 0) throw new Error('Add an appliance before logging a day.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Choose a valid day.');
    if (date > today()) throw new Error('You can only log today or earlier.');
    const existing: UsageRecord | undefined = normalizeRecords(usageRecords.filter((r) => toDayKey(r.date) === date))[0];
    let dayAppliances = appliances;
    let dayHours = hours;
    let confirmedAppliances: string[] | undefined;
    let dayNote = note?.trim() || undefined;
    if (opts?.roomId) {
      // Room-by-room logging: confirm this room, keep everything else as the day already had it
      if (!rooms.some((room) => room.id === opts.roomId)) throw new Error('This room no longer exists.');
      const roomAppliances = appliances.filter((a) => a.roomId === opts.roomId);
      if (roomAppliances.length === 0) throw new Error('Add an appliance to this room before logging it.');
      const current = new Map(roomAppliances.map((a) => [a.id, a]));
      // Outside the room the day keeps its own snapshot copies (their room, watts and devices
      // deleted since), so logging one room never rewrites another room's history
      const base = existing ? existing.appliances : appliances;
      dayAppliances = [
        ...base.map((copy) => current.get(copy.id) ?? copy),
        ...roomAppliances.filter((a) => !base.some((copy) => copy.id === a.id)),
      ];
      const previous = existing?.applianceHours;
      // An earlier full log confirmed everything; an earlier room log confirmed its own list
      const before = new Set(previous && existing && isMeasured(existing) ? existing.confirmedAppliances ?? Object.keys(previous) : []);
      // Unconfirmed devices run at their snapshot's usual hours, exactly what the baseline counts,
      // so a partial day only books savings from the hours the user confirmed
      dayHours = Object.fromEntries(dayAppliances.map((a) => [a.id, current.has(a.id)
        ? hours[a.id] ?? 0
        : before.has(a.id) && previous?.[a.id] !== undefined ? previous[a.id] : a.isActive ? a.hoursPerDay : 0]));
      const confirmed = new Set([...before, ...current.keys()]);
      confirmedAppliances = dayAppliances.every((a) => confirmed.has(a.id))
        ? undefined
        : dayAppliances.filter((a) => confirmed.has(a.id)).map((a) => a.id);
      dayNote = dayNote ?? existing?.note;
    }
    let record = buildDayRecord({
      id: existing?.id ?? `record-${date}`, date, appliances: dayAppliances, hours: dayHours, settings, source: 'logged', note: dayNote,
    });
    if (confirmedAppliances) record = { ...record, confirmedAppliances };
    if (existing?.source === 'meter') {
      // The meter is ground truth for the total; keep the hours as the breakdown
      record = { ...record, source: 'meter', totalConsumption: existing.totalConsumption, totalCost: existing.totalCost, totalCO2: existing.totalCO2 };
    }
    const updated = [...usageRecords.filter((r) => toDayKey(r.date) !== date), record]
      .sort((a, b) => toDayKey(a.date).localeCompare(toDayKey(b.date)));
    set({ usageRecords: updated });
    await writeJson(STORAGE_KEYS.USAGE_RECORDS, updated);
    grantPoints(`log:${date}`, POINTS.dailyLog, `Logged ${date}`);
    await get().updateStreak();
    await get().checkPerformanceBadges(updated);
    get().syncProgress();
    await get().checkAchievements();
    return record;
  },

  deleteUsageRecord: async (id) => {
    const updated = get().usageRecords.filter((r) => r.id !== id);
    set({ usageRecords: updated });
    await writeJson(STORAGE_KEYS.USAGE_RECORDS, updated);
    get().syncProgress();
  },

  addMeterReading: async ({ value, takenAt, note }) => {
    const error = validateMeterReading(get().meterReadings, value, takenAt);
    if (error) throw new Error(error);
    const reading: MeterReading = { id: uid('meter'), takenAt, value, ...(note?.trim() ? { note: note.trim() } : {}) };
    const readings = [...get().meterReadings, reading].sort((a, b) => a.takenAt.localeCompare(b.takenAt));
    set({ meterReadings: readings });
    await writeJson(STORAGE_KEYS.METER_READINGS, readings);
    const before = new Set(get().usageRecords.filter((r) => r.source === 'meter').map((r) => toDayKey(r.date)));
    await rebuildMeterRecords();
    const daysUpdated = get().usageRecords.filter((r) => r.source === 'meter' && !before.has(toDayKey(r.date))).length;
    grantPoints(`meter:${toDayKey(takenAt)}`, POINTS.meterReading, 'Meter reading');
    await get().updateStreak();
    get().syncProgress();
    await get().checkAchievements();
    return { daysUpdated };
  },

  deleteMeterReading: async (id) => {
    const readings = get().meterReadings.filter((r) => r.id !== id);
    set({ meterReadings: readings });
    await writeJson(STORAGE_KEYS.METER_READINGS, readings);
    await rebuildMeterRecords();
    get().syncProgress();
  },

  addBill: async ({ periodStart, periodEnd, kWh, amount }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd) || periodEnd < periodStart) {
      throw new Error('Choose a billing period that ends after it starts.');
    }
    if (!Number.isFinite(kWh) || kWh <= 0) throw new Error('Enter the kWh printed on your bill.');
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter the amount you were charged.');
    const bill: UtilityBill = { id: uid('bill'), periodStart, periodEnd, kWh, amount, createdAt: new Date().toISOString() };
    const updated = [...get().bills, bill].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    set({ bills: updated });
    await writeJson(STORAGE_KEYS.BILLS, updated);
  },

  deleteBill: async (id) => {
    const updated = get().bills.filter((b) => b.id !== id);
    set({ bills: updated });
    await writeJson(STORAGE_KEYS.BILLS, updated);
  },

  saveUsageRecord: async () => {
    const { appliances, settings, usageRecords, updateStreak, checkPerformanceBadges } = get();
    if (appliances.length === 0) return;
    const date = today();
    const existing = usageRecords.find((item) => toDayKey(item.date) === date);
    if (existing && isMeasured(existing)) return;
    const consumptions = calculateEnergyConsumptions(appliances, settings.electricityRate, settings.co2Factor);
    const totalConsumption = consumptions.reduce((sum, c) => sum + c.dailyConsumption, 0);
    const totalCost = calculateCost(totalConsumption, settings.electricityRate);
    const totalCO2 = calculateCO2Emissions(totalConsumption, settings.co2Factor);

    const record: UsageRecord = {
      id: `record-${Date.now()}`,
      date,
      appliances: [...appliances],
      totalConsumption,
      totalCost,
      totalCO2,
      source: 'estimate',
      baselineKwh: totalConsumption,
    };

    const updated = [...usageRecords.filter((item) => toDayKey(item.date) !== record.date), record]
      .sort((a, b) => a.date.localeCompare(b.date));
    set({ usageRecords: updated });
    await writeHomeData(STORAGE_KEYS.USAGE_RECORDS, JSON.stringify(updated));
    await updateStreak();
    await checkPerformanceBadges(updated);
  },

  // ─── Reminders ──────────────────────────────────────────────────

  addReminder: async (reminderData) => {
    const newReminder = tidyReminder({ ...reminderData, id: uid('reminder') }, 'room');
    const updated = [...get().reminders, newReminder];
    set({ reminders: updated });
    await writeHomeData(STORAGE_KEYS.REMINDERS, JSON.stringify(updated));
  },

  updateReminder: async (id, updates) => {
    // The target the update names wins when both a room and an appliance end up set
    const prefer = updates.applianceId && !updates.roomId ? 'appliance' : 'room';
    const updated = get().reminders.map((r) => (r.id === id ? tidyReminder({ ...r, ...updates, id }, prefer) : r));
    set({ reminders: updated });
    await writeHomeData(STORAGE_KEYS.REMINDERS, JSON.stringify(updated));
  },

  deleteReminder: async (id) => {
    const updated = get().reminders.filter((r) => r.id !== id);
    set({ reminders: updated });
    await writeHomeData(STORAGE_KEYS.REMINDERS, JSON.stringify(updated));
  },

  // ─── Goals ──────────────────────────────────────────────────────

  addGoal: async (goalData) => {
    if (!Number.isFinite(goalData.target) || goalData.target <= 0) throw new Error('Enter a limit greater than zero.');
    const scope = cleanScope(goalData.scope);
    const newGoal: UserGoal = {
      ...omit(goalData, 'scope'),
      ...(scope ? { scope } : {}),
      id: uid('goal'),
      currentValue: 0,
      isAchieved: false,
      createdAt: new Date().toISOString(),
    };
    const updated = [...get().goals, newGoal];
    set({ goals: updated });
    await writeHomeData(STORAGE_KEYS.GOALS, JSON.stringify(updated));
    get().syncGoals();
  },

  updateGoal: async (id, updates) => {
    const changesScope = 'scope' in updates;
    const scope = changesScope ? cleanScope(updates.scope) : undefined;
    const updated = get().goals.map((g) => {
      if (g.id !== id) return g;
      const next = { ...g, ...updates };
      if (!changesScope) return next;
      return scope ? { ...next, scope } : omit(next, 'scope');
    });
    set({ goals: updated });
    await writeHomeData(STORAGE_KEYS.GOALS, JSON.stringify(updated));
    get().syncGoals();
  },

  deleteGoal: async (id) => {
    const updated = get().goals.filter((g) => g.id !== id);
    set({ goals: updated });
    await writeHomeData(STORAGE_KEYS.GOALS, JSON.stringify(updated));
    if (get().activeTimers.some((t) => t.goalId === id)) {
      const timers = get().activeTimers.filter((t) => t.goalId !== id);
      set({ activeTimers: timers });
      await writeJson(STORAGE_KEYS.TIMERS, timers);
    }
  },

  // ─── Settings ───────────────────────────────────────────────────

  updateSettings: async (updates) => {
    const { settings, refreshDashboard } = get();
    const updated = { ...settings, ...updates };
    set({ settings: updated });
    const deviceUpdates = pickDeviceSettings(updates);
    const homeUpdates = pickHomeSettings(updates);
    if (Object.keys(deviceUpdates).length > 0) {
      const operation = AsyncStorage.setItem(GLOBAL_KEYS.DEVICE_SETTINGS, JSON.stringify(pickDeviceSettings(updated)));
      pendingMutations.add(operation);
      await operation.finally(() => pendingMutations.delete(operation));
    }
    if (Object.keys(homeUpdates).length > 0 || Object.keys(deviceUpdates).length === 0) {
      await writeHomeData(STORAGE_KEYS.SETTINGS, JSON.stringify(pickHomeSettings(updated)));
    }
    if (updates.weatherLocation !== undefined && updates.weatherLocation !== settings.weatherLocation) {
      await get().refreshWeatherData();
      return;
    }
    refreshDashboard();
  },

  refreshWeatherData: async () => {
    const request = ++weatherRequest;
    const householdId = get().activeHouseholdId;
    const location = get().settings.weatherLocation;
    set({ isWeatherLoading: true });
    try {
      const data = await fetchWeatherData(location);
      if (request === weatherRequest && householdId === get().activeHouseholdId) set({ weatherData: data });
    } catch (error) {
      // fetchWeatherData falls back on its own; this only guards callers such as pull-to-refresh
      console.warn('Weather refresh failed:', error);
    } finally {
      if (request === weatherRequest) set({ isWeatherLoading: false });
    }
    if (request === weatherRequest && householdId === get().activeHouseholdId) get().refreshDashboard();
  },

  // ─── Streaks, badges and points ─────────────────────────────────

  updateStreak: async () => {
    const { streak, awardBadge } = get();
    const todayKey = today();
    if (streak.lastActivityDate === todayKey) return;

    const newStreak = { ...streak };
    if (streak.lastActivityDate === addDayKey(todayKey, -1)) {
      newStreak.currentStreak += 1;
      newStreak.longestStreak = Math.max(newStreak.longestStreak, newStreak.currentStreak);
    } else if (streak.lastActivityDate === '') {
      newStreak.currentStreak = 1;
      newStreak.longestStreak = 1;
    } else {
      newStreak.currentStreak = 1;
      newStreak.longestStreak = Math.max(newStreak.longestStreak, 1);
    }
    newStreak.lastActivityDate = todayKey;
    newStreak.totalDaysActive += 1;

    set({ streak: newStreak });
    await writeHomeData(STORAGE_KEYS.STREAK, JSON.stringify(newStreak));
    if (newStreak.currentStreak >= 7) await awardBadge('badge-2');
    if (newStreak.currentStreak >= 30) await awardBadge('badge-8');
  },

  awardBadges: async (badgeIds) => {
    const currentBadges = get().badges;
    const updated = currentBadges.map((badge) =>
      badgeIds.includes(badge.id) && !badge.isEarned
        ? { ...badge, isEarned: true, earnedAt: new Date().toISOString() }
        : badge
    );
    const newlyEarned = updated.filter((badge, i) => badge.isEarned !== currentBadges[i].isEarned);
    if (newlyEarned.length > 0) {
      set({ badges: updated });
      await writeHomeData(STORAGE_KEYS.BADGES, JSON.stringify(updated));
      for (const badge of newlyEarned) grantPoints(`badge:${badge.id}`, POINTS.badge, `Badge: ${badge.name}`);
    }
  },

  awardBadge: async (badgeId) => get().awardBadges([badgeId]),

  checkPerformanceBadges: async (records) => {
    const measured = normalizeRecords(records).filter(isMeasured);
    if (measured.length === 0) return;
    const { settings, awardBadges } = get();
    const latest = measured[measured.length - 1];
    const badgeIds: string[] = [];
    if (latest.baselineKwh && latest.baselineKwh > 0 && latest.totalConsumption <= latest.baselineKwh * 0.8) {
      badgeIds.push('badge-3');
    }
    const avoidedCO2 = measured.reduce((sum, record) => sum + Math.max(recordSavings(record), 0) * settings.co2Factor, 0);
    if (co2ToTrees(avoidedCO2) >= 10) badgeIds.push('badge-4');
    if (measured.length >= 30) badgeIds.push('badge-12');
    if (badgeIds.length > 0) await awardBadges(badgeIds);
  },

  checkAchievements: async () => {
    const { appliances, meterReadings, rooms, challenges, points, communityGoals, streak } = get();
    const ids: string[] = [];
    if (appliances.length > 0) ids.push('badge-1');
    if (streak.currentStreak >= 7) ids.push('badge-2');
    if (meterReadings.length > 0) ids.push('badge-5');
    // Room Planner: three rooms with at least one appliance in each
    const usedRooms = new Set(appliances.filter((a) => a.roomId && rooms.some((room) => room.id === a.roomId)).map((a) => a.roomId));
    if (usedRooms.size >= 3) ids.push('badge-6');
    if (challenges.some((c) => c.isCompleted)) ids.push('badge-7');
    if (streak.currentStreak >= 30) ids.push('badge-8');
    if (points.events.filter((e) => e.key.startsWith('rec:')).length >= 3) ids.push('badge-9');
    if (communityGoals.some((g) => (g.contributions ?? []).some((c) => c.source === 'auto' ||
        (c.source === 'manual' && c.participant === (g.me || myName()))))) ids.push('badge-10');
    if (appliances.some((a) => a.hardwareLink)) ids.push('badge-11');
    const unearned = ids.filter((id) => !get().badges.find((b) => b.id === id)?.isEarned);
    if (unearned.length > 0) await get().awardBadges(unearned);
  },

  awardPoints: async (key, points, reason) => { grantPoints(key, points, reason); },

  // ─── Rooms ──────────────────────────────────────────────────────

  addRoom: async (input) => {
    const { rooms, floors, appliances } = get();
    const legacy = isLegacyRoom(input) ? input : null;
    const floorId = input.floorId || undefined;
    if (floorId && !floors.some((floor) => floor.id === floorId)) throw new Error('That floor no longer exists.');
    const name = validateSpaceName(input.name, rooms.filter((r) => (r.floorId ?? '') === (floorId ?? '')).map((r) => r.name), 'room');
    // Older callers pass their own id; keep it unless it is malformed or taken
    const id = legacy && /^[a-zA-Z0-9_-]{1,160}$/.test(legacy.id) && !rooms.some((r) => r.id === legacy.id) ? legacy.id : uid('room');
    const position = legacy?.position && Number.isFinite(legacy.position.x) && Number.isFinite(legacy.position.y)
      ? legacy.position
      : { x: rooms.length % 2, y: Math.floor(rooms.length / 2) };
    const icon = input.icon?.trim();
    const room: Room = {
      id, name, appliances: [], position,
      ...(floorId ? { floorId } : {}),
      ...(icon ? { icon } : {}),
      order: nextOrder(rooms),
      createdAt: legacy?.createdAt ?? new Date().toISOString(),
    };
    // Legacy objects may list appliances: those without a room join it
    const listed = new Set(legacy?.appliances ?? []);
    const updatedAppliances = listed.size === 0 ? appliances : appliances.map((a) =>
      listed.has(a.id) && !(a.roomId && rooms.some((r) => r.id === a.roomId)) ? { ...a, roomId: id } : a);
    await commitSpaces({ appliances: updatedAppliances, rooms: [...rooms, room] });
    if (updatedAppliances !== appliances) get().syncProgress();
    await get().checkAchievements();
    return id;
  },
  updateRoom: async (id, updates) => {
    const { rooms, floors, appliances } = get();
    const room = rooms.find((r) => r.id === id);
    if (!room) throw new Error('This room no longer exists.');
    const floorId = 'floorId' in updates ? updates.floorId || undefined : room.floorId;
    if (floorId && floorId !== room.floorId && !floors.some((floor) => floor.id === floorId)) throw new Error('That floor no longer exists.');
    const movesFloor = floorId !== room.floorId;
    // Re-check the name only when it really changes (or the room joins other neighbours), so a
    // sheet that sends the unchanged name back still saves next to an older duplicate
    const clean = (text: string) => (text ?? '').trim().replace(/\s+/g, ' ');
    const renames = updates.name !== undefined && clean(updates.name).toLowerCase() !== clean(room.name).toLowerCase();
    const name = renames || movesFloor
      ? validateSpaceName(updates.name ?? room.name,
        rooms.filter((r) => r.id !== id && (r.floorId ?? '') === (floorId ?? '')).map((r) => r.name), 'room')
      : updates.name !== undefined ? clean(updates.name) : room.name;
    let next: Room = { ...room, name };
    next = floorId ? { ...next, floorId } : omit(next, 'floorId');
    if ('icon' in updates) next = updates.icon?.trim() ? { ...next, icon: updates.icon.trim() } : omit(next, 'icon');
    if (typeof updates.order === 'number' && Number.isFinite(updates.order)) next.order = updates.order;
    if (updates.position && Number.isFinite(updates.position.x) && Number.isFinite(updates.position.y)) next.position = updates.position;
    // Legacy membership edit: listed appliances move here, the rest leave
    let updatedAppliances = appliances;
    if (Array.isArray(updates.appliances)) {
      const listed = new Set(updates.appliances);
      updatedAppliances = appliances.map((a) => {
        if (listed.has(a.id)) return a.roomId === id ? a : { ...a, roomId: id };
        return a.roomId === id ? omit(a, 'roomId') : a;
      });
    }
    await commitSpaces({ appliances: updatedAppliances, rooms: rooms.map((r) => (r.id === id ? next : r)) });
    // A room changing floor changes what floor-scoped goals and challenges cover
    if (updatedAppliances !== appliances || movesFloor) get().syncProgress();
    if (updatedAppliances !== appliances) await get().checkAchievements();
  },
  deleteRoom: async (id, moveToRoomId) => {
    const { rooms, floors, appliances, reminders } = get();
    const room = rooms.find((r) => r.id === id);
    if (!room) return;
    if (moveToRoomId && (moveToRoomId === id || !rooms.some((r) => r.id === moveToRoomId))) {
      throw new Error('Choose another room to move the devices to.');
    }
    const updatedAppliances = appliances.map((a) => {
      if (a.roomId !== id) return a;
      return moveToRoomId ? { ...a, roomId: moveToRoomId } : omit(a, 'roomId');
    });
    await commitSpaces({ appliances: updatedAppliances, rooms: rooms.filter((r) => r.id !== id) });
    if (reminders.some((reminder) => reminder.roomId === id)) {
      const updatedReminders = reminders.map((reminder) => (reminder.roomId === id ? omit(reminder, 'roomId') : reminder));
      set({ reminders: updatedReminders });
      await writeJson(STORAGE_KEYS.REMINDERS, updatedReminders);
    }
    // Goals and challenges for this room now cover its floor (or the whole home)
    const fallback: SpaceScope = room.floorId && floors.some((floor) => floor.id === room.floorId)
      ? { kind: 'floor', floorId: room.floorId }
      : HOME_SCOPE;
    await rescopeTargets((scope) => scope.kind === 'room' && scope.roomId === id, fallback);
    get().refreshDashboard();
  },
  assignApplianceToRoom: async (applianceId, roomId) => {
    const { appliances, rooms } = get();
    if (!rooms.some((room) => room.id === roomId)) throw new Error('This room no longer exists.');
    const appliance = appliances.find((a) => a.id === applianceId);
    if (!appliance) throw new Error('That appliance was removed.');
    await commitSpaces({
      appliances: appliance.roomId === roomId ? appliances : appliances.map((a) => (a.id === applianceId ? { ...a, roomId } : a)),
    });
    get().syncProgress();
    await get().checkAchievements();
  },
  unassignAppliance: async (applianceId) => {
    const { appliances } = get();
    const appliance = appliances.find((a) => a.id === applianceId);
    await commitSpaces({
      appliances: appliance?.roomId !== undefined ? appliances.map((a) => (a.id === applianceId ? omit(a, 'roomId') : a)) : appliances,
    });
    get().syncProgress();
  },
  setApplianceRoom: async (applianceId, roomId) => {
    if (roomId) await get().assignApplianceToRoom(applianceId, roomId);
    else await get().unassignAppliance(applianceId);
  },
  addFloor: async (name) => {
    const { floors } = get();
    const cleaned = validateSpaceName(name, floors.map((floor) => floor.name), 'floor');
    const floor: Floor = { id: uid('floor'), name: cleaned, order: nextOrder(floors), createdAt: new Date().toISOString() };
    await commitSpaces({ floors: [...floors, floor] });
    return floor.id;
  },
  updateFloor: async (id, updates) => {
    const { floors } = get();
    const floor = floors.find((f) => f.id === id);
    if (!floor) throw new Error('This floor no longer exists.');
    const name = updates.name !== undefined
      ? validateSpaceName(updates.name, floors.filter((f) => f.id !== id).map((f) => f.name), 'floor')
      : floor.name;
    const order = typeof updates.order === 'number' && Number.isFinite(updates.order) ? updates.order : floor.order;
    await commitSpaces({ floors: floors.map((f) => (f.id === id ? { ...f, name, order } : f)) });
  },
  deleteFloor: async (id) => {
    const { floors, rooms } = get();
    const floor = floors.find((f) => f.id === id);
    if (!floor) return;
    // Its rooms join the floorless ones; a clashing name gets the old floor's name added
    // ("Bedroom (First floor)") so room names stay unique there
    const taken = new Set(rooms.filter((room) => !room.floorId).map((room) => room.name.trim().toLowerCase()));
    const suffix = floor.name.slice(0, 20).trim();
    const freeName = (name: string): string => {
      if (!taken.has(name.trim().toLowerCase())) return name;
      for (let n = 1; n < 1000; n += 1) {
        const tail = n === 1 ? ` (${suffix})` : ` (${suffix} ${n})`;
        const candidate = `${name.slice(0, MAX_SPACE_NAME - tail.length).trimEnd()}${tail}`;
        if (!taken.has(candidate.toLowerCase())) return candidate;
      }
      return name;
    };
    await commitSpaces({
      floors: floors.filter((f) => f.id !== id),
      rooms: rooms.map((room) => {
        if (room.floorId !== id) return room;
        const name = freeName(room.name);
        taken.add(name.trim().toLowerCase());
        return { ...omit(room, 'floorId'), name };
      }),
    });
    await rescopeTargets((scope) => scope.kind === 'floor' && scope.floorId === id, HOME_SCOPE);
    get().syncProgress();
  },
  moveRoomToFloor: async (roomId, floorId) => {
    await get().updateRoom(roomId, { floorId });
  },
  reorderFloors: async (ids) => {
    const { floors } = get();
    const listed = ids.filter((id, index) => ids.indexOf(id) === index && floors.some((floor) => floor.id === id));
    const rest = floors.filter((floor) => !listed.includes(floor.id)).sort((a, b) => a.order - b.order);
    const position = new Map([...listed, ...rest.map((floor) => floor.id)].map((id, index) => [id, index]));
    await commitSpaces({ floors: floors.map((floor) => ({ ...floor, order: position.get(floor.id)! })) });
  },
  setInsightScope: (scope) => {
    set({ insightScope: normalizeScope(scope, get().rooms, get().floors) });
  },

  // ─── Shared goals ───────────────────────────────────────────────

  addCommunityGoal: async (goalData) => {
    if (!goalData.title?.trim()) throw new Error('Give the goal a name.');
    if (!Number.isFinite(goalData.targetEnergy) || goalData.targetEnergy <= 0) throw new Error('Enter a kWh target greater than zero.');
    if (!Number.isFinite(Date.parse(goalData.deadline))) throw new Error('Choose a deadline.');
    const id = goalData.id ?? uid('community-goal');
    if (get().communityGoals.some((g) => g.id === id)) throw new Error('You have already joined this goal.');
    const contributions = goalData.contributions ?? [];
    const newGoal: CommunityGoal = {
      ...goalData,
      id,
      title: goalData.title.trim(),
      participants: [...new Set(goalData.participants.map((p) => p.trim()).filter(Boolean))],
      contributions,
      currentEnergy: round(contributions.reduce((sum, c) => sum + c.kWh, 0), 3),
      isAchieved: false,
      createdAt: goalData.createdAt ?? new Date().toISOString(),
    };
    const updated = [...get().communityGoals, newGoal];
    set({ communityGoals: updated });
    await writeHomeData(STORAGE_KEYS.COMMUNITY_GOALS, JSON.stringify(updated));
    syncCommunityInternal();
    return id;
  },
  updateCommunityGoal: async (id, updates) => {
    const updated = get().communityGoals.map((g) => (g.id === id ? { ...g, ...updates } : g));
    set({ communityGoals: updated });
    await writeHomeData(STORAGE_KEYS.COMMUNITY_GOALS, JSON.stringify(updated));
    syncCommunityInternal();
  },
  deleteCommunityGoal: async (id) => {
    const updated = get().communityGoals.filter((g) => g.id !== id);
    set({ communityGoals: updated });
    await writeJson(STORAGE_KEYS.COMMUNITY_GOALS, updated);
  },
  addContribution: async (goalId, { participant, kWh, note }) => {
    const name = participant.trim();
    if (!name) throw new Error('Who saved this energy?');
    if (!Number.isFinite(kWh) || kWh <= 0) throw new Error('Enter the kWh saved (more than zero).');
    const goal = get().communityGoals.find((g) => g.id === goalId);
    if (!goal) throw new Error('This goal no longer exists.');
    const contribution: CommunityContribution = {
      id: uid('contribution'), participant: name, kWh: round(kWh, 3), date: new Date().toISOString(), source: 'manual',
      ...(note?.trim() ? { note: note.trim() } : {}),
    };
    await get().updateCommunityGoal(goalId, {
      contributions: [...(goal.contributions ?? []), contribution],
      participants: [...new Set([...goal.participants, name])],
    });
    if (name === (goal.me || myName())) grantPoints(`contrib:${goalId}:${today()}`, POINTS.contribution, `Contributed to “${goal.title}”`);
    await get().checkAchievements();
  },
  removeContribution: async (goalId, contributionId) => {
    const goal = get().communityGoals.find((g) => g.id === goalId);
    if (!goal) return;
    await get().updateCommunityGoal(goalId, {
      contributions: (goal.contributions ?? []).filter((c) => c.id !== contributionId),
    });
  },

  // ─── Challenges ─────────────────────────────────────────────────

  addChallenge: async (challengeData) => {
    if (!challengeData.title?.trim()) throw new Error('Give the challenge a name.');
    if (!Number.isFinite(challengeData.target) || challengeData.target <= 0) throw new Error('Enter a target greater than zero.');
    if (!Number.isFinite(challengeData.duration) || challengeData.duration < 1) throw new Error('A challenge lasts at least one day.');
    // Only energy/cost challenges can cover a room or floor
    const scope = challengeData.type === 'energy' || challengeData.type === 'cost' ? cleanScope(challengeData.scope) : undefined;
    const { records: usageRecords, appliances } = scopeResolver()(scope);
    const newChallenge: Challenge = {
      ...omit(challengeData, 'scope'),
      ...(scope ? { scope } : {}),
      title: challengeData.title.trim(),
      id: uid('challenge'),
      currentProgress: 0,
      isCompleted: false,
      status: 'active',
      checkIns: challengeData.checkIns ?? [],
      baselineDaily: challengeData.baselineDaily ?? round(typicalDailyKwh(usageRecords, appliances, toDayKey(challengeData.startDate)), 3),
      points: challengeData.points ?? challengePoints(challengeData),
    };
    const updated = [...get().challenges, newChallenge];
    set({ challenges: updated });
    await writeHomeData(STORAGE_KEYS.CHALLENGES, JSON.stringify(updated));
    syncChallengesInternal();
  },
  updateChallenge: async (id, updates) => {
    const updated = get().challenges.map((c) => (c.id === id ? { ...c, ...updates } : c));
    set({ challenges: updated });
    await writeHomeData(STORAGE_KEYS.CHALLENGES, JSON.stringify(updated));
  },
  completeChallenge: async (id) => {
    const challenge = get().challenges.find((c) => c.id === id);
    if (!challenge || challenge.isCompleted) return;
    await get().updateChallenge(id, { isCompleted: true, status: 'completed', completedAt: new Date().toISOString() });
    grantPoints(`challenge:${id}`, challenge.points ?? challengePoints(challenge), `Completed “${challenge.title}”`);
    await get().checkAchievements();
  },
  deleteChallenge: async (id) => {
    const updated = get().challenges.filter((c) => c.id !== id);
    set({ challenges: updated });
    await writeHomeData(STORAGE_KEYS.CHALLENGES, JSON.stringify(updated));
  },
  checkInChallenge: async (id) => {
    const challenge = get().challenges.find((c) => c.id === id);
    if (!challenge) throw new Error('This challenge no longer exists.');
    if (challenge.type !== 'custom') throw new Error('This challenge tracks itself from your logs.');
    if (challenge.isCompleted) return;
    const todayKey = today();
    if (todayKey < toDayKey(challenge.startDate) || todayKey > periodLastDay(challenge.startDate, challenge.endDate)) {
      throw new Error('This challenge is not running today.');
    }
    if ((challenge.checkIns ?? []).includes(todayKey)) throw new Error('Already checked in today. Come back tomorrow!');
    await get().updateChallenge(id, { checkIns: [...(challenge.checkIns ?? []), todayKey] });
    grantPoints(`checkin:${id}:${todayKey}`, POINTS.checkIn, `Checked in: ${challenge.title}`);
    await get().updateStreak();
    syncChallengesInternal();
    await get().checkAchievements();
  },

  // ─── Impact ─────────────────────────────────────────────────────

  generateDailySnapshot: async () => {
    const { appliances, settings, streak, usageRecords } = get();
    const date = today();
    const record = normalizeRecords(usageRecords).find((r) => toDayKey(r.date) === date);
    const profile = profileDailyKwh(appliances);
    const energy = record ? record.totalConsumption : profile;
    const saved = record ? recordSavings(record) : 0;
    const consumptions = calculateEnergyConsumptions(appliances, settings.electricityRate, settings.co2Factor);
    const top = [...consumptions].sort((a, b) => b.dailyConsumption - a.dailyConsumption)[0];
    // Name the biggest real cut today (logged hours below usual), else the biggest consumer to watch
    let action = top ? `Watch ${top.applianceName}: ${round(top.dailyConsumption, 1)} kWh a day` : 'Add appliances to get started';
    if (record?.applianceHours) {
      const cuts = appliances
        .map((a) => ({ a, kWh: ((a.isActive ? a.hoursPerDay : 0) - (record.applianceHours![a.id] ?? 0)) * a.powerRating * a.quantity / 1000 }))
        .filter((x) => x.kWh > 0.05)
        .sort((x, y) => y.kWh - x.kWh);
      if (cuts[0]) action = `Cut ${cuts[0].a.name} by ${round(cuts[0].kWh, 2)} kWh`;
    }
    return {
      id: `snapshot-${Date.now()}`,
      date,
      energyConsumed: round(energy, 3),
      moneySaved: round(Math.max(saved, 0) * settings.electricityRate, 3),
      co2Avoided: round(Math.max(saved, 0) * settings.co2Factor, 3),
      energySaved: round(saved, 3),
      topSavingAction: action,
      streakDays: streak.currentStreak,
      source: record?.source ?? 'estimate',
    };
  },
  saveDailySnapshot: async (snapshot) => {
    const updated = [...get().snapshots.filter((s) => s.date !== snapshot.date), snapshot];
    set({ snapshots: updated });
    await writeHomeData(STORAGE_KEYS.SNAPSHOTS, JSON.stringify(updated));
  },

  issueSavingsCertificate: async () => {
    if (get().isDemoData) throw new Error('Certificates need real measured savings. Clear the sample data first.');
    const { usageRecords, certificates, settings } = get();
    const draft = draftCertificate(usageRecords, certificates, settings, today());
    if (!draft) {
      throw new Error('There are no new measured savings to certify yet. Log a few days below your usual use (today is certified tomorrow).');
    }
    const certificate = issueCertificate(draft, certificates, new Date());
    const updated = [...certificates, certificate];
    set({ certificates: updated });
    await writeJson(STORAGE_KEYS.CERTIFICATES, updated);
    grantPoints(`cert:${certificate.id}`, POINTS.certificate, 'Savings certificate');
    return certificate;
  },

  addCountdownTimer: async (timerData) => {
    const newTimer: CountdownTimer = { ...timerData, id: uid('timer') };
    const updated = [...get().activeTimers.filter((t) => t.goalId !== timerData.goalId), newTimer];
    set({ activeTimers: updated });
    await writeHomeData(STORAGE_KEYS.TIMERS, JSON.stringify(updated));
  },
  updateTimer: async (id) => {
    const timer = get().activeTimers.find(t => t.id === id);
    if (!timer) return;
    const now = new Date();
    const target = new Date(timer.targetTime);
    const diff = target.getTime() - now.getTime();
    if (diff <= 0) {
      await get().removeTimer(id);
      return;
    }
    const remainingHours = Math.floor(diff / (1000 * 60 * 60));
    const remainingMinutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    // Progress follows the linked goal, whose value syncGoals keeps current
    const goal = get().goals.find((g) => g.id === timer.goalId);
    const currentValue = goal ? goal.currentValue : timer.currentValue;
    const updated = get().activeTimers.map((t) => t.id === id
      ? { ...t, remainingHours, remainingMinutes, currentValue, currentTime: now.toISOString() }
      : t);
    set({ activeTimers: updated });
    await writeHomeData(STORAGE_KEYS.TIMERS, JSON.stringify(updated));
  },
  removeTimer: async (id) => {
    const updated = get().activeTimers.filter(t => t.id !== id);
    set({ activeTimers: updated });
    await writeHomeData(STORAGE_KEYS.TIMERS, JSON.stringify(updated));
  },

  // ─── Insights ───────────────────────────────────────────────────

  dismissInsight: async (id) => {
    const s = get().insightState;
    await saveInsights({ ...s, dismissed: { ...s.dismissed, [id]: new Date().toISOString() } });
  },
  restoreInsight: async (id) => {
    const s = get().insightState;
    await saveInsights({ ...s, dismissed: omit(s.dismissed, id) });
  },
  markInsightDone: async (id, reason = 'Put a tip into practice') => {
    const s = get().insightState;
    if (s.done[id]) return;
    await saveInsights({ ...s, done: { ...s.done, [id]: new Date().toISOString() } });
    grantPoints(`tip:${id}`, POINTS.tipDone, reason);
  },
  undoInsightDone: async (id) => {
    const s = get().insightState;
    await saveInsights({ ...s, done: omit(s.done, id) });
    revokePoints(`tip:${id}`);
  },
  toggleInsightSaved: async (id) => {
    const s = get().insightState;
    if (s.saved[id]) {
      await saveInsights({ ...s, saved: omit(s.saved, id) });
    } else {
      await saveInsights({ ...s, saved: { ...s.saved, [id]: new Date().toISOString() } });
    }
  },
  applyApplianceChange: async (insightId, applianceId, changes, savingsKwh, reason) => {
    const appliance = get().appliances.find((a) => a.id === applianceId);
    if (!appliance) throw new Error('That appliance was removed.');
    const before = Object.fromEntries(
      Object.keys(changes).map((key) => [key, appliance[key as keyof Appliance]]),
    ) as Partial<Appliance>;
    await get().updateAppliance(applianceId, changes);
    const s = get().insightState;
    await saveInsights({
      ...s,
      done: { ...s.done, [insightId]: new Date().toISOString() },
      undo: { ...s.undo, [insightId]: { applianceId, before, appliedAt: new Date().toISOString(), savingsKwh: round(savingsKwh, 3) } },
    });
    grantPoints(`rec:${insightId}`, POINTS.recommendation, reason);
    await get().checkAchievements();
  },
  undoInsight: async (insightId) => {
    const s = get().insightState;
    const entry = s.undo[insightId];
    if (entry && get().appliances.some((a) => a.id === entry.applianceId)) {
      await get().updateAppliance(entry.applianceId, entry.before);
    }
    await saveInsights({ ...get().insightState, undo: omit(s.undo, insightId), done: omit(s.done, insightId) });
    revokePoints(`rec:${insightId}`);
  },

  // ─── Social ─────────────────────────────────────────────────────

  getScoreSummary: () => {
    const { usageRecords, settings, points, streak, badges } = get();
    const todayKey = today();
    const week = summarizeRange(usageRecords, addDayKey(todayKey, -6), todayKey, settings);
    const month = summarizeRange(usageRecords, addDayKey(todayKey, -29), todayKey, settings);
    const level = levelFor(points.total);
    return {
      name: myName(),
      points: points.total,
      level: level.level,
      levelName: level.name,
      weekSavedKwh: round(Math.max(week.netSavedKwh, 0), 2),
      savingsPercent: month.baselineKwh > 0 ? round((month.netSavedKwh / month.baselineKwh) * 100, 1) : 0,
      streak: streak.currentStreak,
      badges: badges.filter((b) => b.isEarned).length,
    };
  },
  getScoreCode: () => {
    const score = get().getScoreSummary();
    return encodeShareCode('S', {
      v: 1, id: get().profileId || 'sv-anonymous', name: score.name.slice(0, 40), points: score.points, level: score.level,
      weekSavedKwh: score.weekSavedKwh, savingsPercent: Math.max(Math.min(score.savingsPercent, 100), -100),
      streak: score.streak, badges: score.badges, at: new Date().toISOString(),
    });
  },
  getGoalInviteCode: (goalId) => {
    const goal = get().communityGoals.find((g) => g.id === goalId);
    if (!goal) throw new Error('This goal no longer exists.');
    return encodeShareCode('G', {
      v: 1, id: goal.id, title: goal.title.slice(0, 80), description: goal.description.slice(0, 500),
      targetEnergy: goal.targetEnergy, deadline: goal.deadline, createdBy: goal.createdBy.slice(0, 40), createdAt: goal.createdAt,
    });
  },
  getContributionCode: (goalId) => {
    const goal = get().communityGoals.find((g) => g.id === goalId);
    if (!goal) throw new Error('This goal no longer exists.');
    const me = goal.me || myName();
    const kWh = round((goal.contributions ?? []).filter((c) => c.participant === me && c.source !== 'import')
      .reduce((sum, c) => sum + c.kWh, 0), 3);
    return encodeShareCode('C', { v: 1, goalId: goal.id, participant: me.slice(0, 40), kWh, at: new Date().toISOString() });
  },
  importShareCode: async (text) => {
    const decoded = decodeShareCode(text);
    if (decoded.kind === 'S') {
      const p = decodeShareCode(text, 'S').payload;
      if (p.id === get().profileId) throw new Error('That is your own score card. Share it with friends instead.');
      const friend: FriendScore = {
        id: p.id, name: p.name.trim(), points: p.points, level: p.level, weekSavedKwh: p.weekSavedKwh,
        savingsPercent: p.savingsPercent, streak: p.streak, badges: p.badges, generatedAt: p.at,
        importedAt: new Date().toISOString(),
      };
      const existing = get().friends.find((f) => f.id === p.id);
      if (existing && existing.generatedAt > p.at) throw new Error(`You already have a newer score from ${existing.name}.`);
      const friends = [...get().friends.filter((f) => f.id !== p.id), friend];
      set({ friends });
      const operation = AsyncStorage.setItem(GLOBAL_KEYS.FRIENDS, JSON.stringify(friends));
      pendingMutations.add(operation);
      await operation.finally(() => pendingMutations.delete(operation));
      return { kind: 'score', title: friend.name, message: existing ? `Updated ${friend.name}'s score.` : `${friend.name} joined your leaderboard.` };
    }
    if (decoded.kind === 'G') {
      const p = decodeShareCode(text, 'G').payload;
      const me = myName();
      await get().addCommunityGoal({
        id: p.id, title: p.title, description: p.description, targetEnergy: p.targetEnergy, deadline: p.deadline,
        createdBy: p.createdBy, createdAt: p.createdAt, participants: [p.createdBy, me], contributions: [], me,
      });
      return { kind: 'goal', title: p.title, message: `You joined “${p.title}”. Your logged savings now count towards it.` };
    }
    const p = decodeShareCode(text, 'C').payload;
    const goal = get().communityGoals.find((g) => g.id === p.goalId);
    if (!goal) throw new Error('Join this goal first: ask for its invite code.');
    if (p.participant === (goal.me || myName())) throw new Error('That is your own contribution code. Send it to your teammates.');
    const contribution: CommunityContribution = {
      id: `import-${goal.id}-${slug(p.participant)}`, participant: p.participant, kWh: round(p.kWh, 3), date: p.at, source: 'import',
    };
    const previous = (goal.contributions ?? []).find((c) => c.id === contribution.id);
    if (previous && previous.date > p.at) throw new Error(`You already have a newer update from ${p.participant}.`);
    await get().updateCommunityGoal(goal.id, {
      contributions: [...(goal.contributions ?? []).filter((c) => c.id !== contribution.id), contribution],
      participants: [...new Set([...goal.participants, p.participant])],
    });
    return { kind: 'contribution', title: goal.title, message: `${p.participant} has saved ${round(p.kWh, 1)} kWh for “${goal.title}”.` };
  },
  removeFriend: async (id) => {
    const friends = get().friends.filter((f) => f.id !== id);
    set({ friends });
    await AsyncStorage.setItem(GLOBAL_KEYS.FRIENDS, JSON.stringify(friends));
  },

  // ─── Assistant & smart home ─────────────────────────────────────

  appendChatMessages: async (messages) => {
    const updated = [...get().chatMessages, ...messages].slice(-MAX_CHAT_MESSAGES);
    set({ chatMessages: updated });
    await writeJson(STORAGE_KEYS.CHAT, updated);
  },
  updateChatMessage: async (id, updates) => {
    const updated = get().chatMessages.map((m) => (m.id === id ? { ...m, ...updates } : m));
    set({ chatMessages: updated });
    await writeJson(STORAGE_KEYS.CHAT, updated);
  },
  clearChat: async () => {
    set({ chatMessages: [] });
    await writeJson(STORAGE_KEYS.CHAT, []);
  },
  updateSmartHome: async (updates) => {
    const updated = { ...get().smartHome, ...updates };
    set({ smartHome: updated });
    await writeJson(STORAGE_KEYS.SMART_HOME, updated);
  },

  completeOnboarding: async () => {
    set({ hasSeenOnboarding: true });
    await writeHomeData(STORAGE_KEYS.ONBOARDING, 'true');
  },
  resetOnboarding: async () => {
    await AsyncStorage.removeItem(GLOBAL_KEYS.ONBOARDING);
    set({ hasSeenOnboarding: false });
  },
  });
});
