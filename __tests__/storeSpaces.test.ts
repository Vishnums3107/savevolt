import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEnergyStore } from '../src/store/energyStore';
import { fetchWeatherData } from '../src/services/api/weatherApi';
import { generateDemoData } from '../src/services/demo/demoDataGenerator';
import { validateHouseholdData } from '../src/services/sync/householdData';
import { householdStorageKey } from '../src/store/householdStorage';
import { addDayKey, dayKey, recordSavings } from '../src/utils/analytics';
import { spaceBreakdown } from '../src/utils/spaces';
import { Appliance, ApplianceCategory, Floor, Room, WeatherData } from '../src/types';

jest.mock('../src/services/api/weatherApi', () => ({
  ...jest.requireActual('../src/services/api/weatherApi'),
  fetchWeatherData: jest.fn(),
}));

const mockFetchWeather = fetchWeatherData as jest.MockedFunction<typeof fetchWeatherData>;
const KEYS = { appliances: '@energy_app_appliances', rooms: '@energy_app_rooms', floors: '@energy_app_floors' };

const weather = (location: string): WeatherData => ({
  temperature: 21, condition: 'Clear', humidity: 50, season: 'spring', location, source: 'live',
});
const device = (name: string, powerRating: number, hoursPerDay: number, roomId?: string): Omit<Appliance, 'id' | 'createdAt'> => ({
  name, powerRating, hoursPerDay, quantity: 1, category: ApplianceCategory.OTHER, isActive: true, ...(roomId ? { roomId } : {}),
});
const readStored = async <T,>(key: string): Promise<T | null> => {
  const raw = await AsyncStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : null;
};
const flushPromises = () => new Promise<void>((resolve) => setImmediate(resolve));
const store = () => useEnergyStore.getState();
const todayKey = () => dayKey(new Date());

const baseline = useEnergyStore.getState();

beforeEach(async () => {
  useEnergyStore.setState(baseline, true);
  await AsyncStorage.clear();
  jest.clearAllMocks();
  mockFetchWeather.mockImplementation(async (location: string) => weather(location));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** Ground floor (Kitchen) + Upstairs (Bedroom), Hall without a floor; one device per room plus a loose lamp. */
const setupHome = async () => {
  const ground = await store().addFloor('Ground');
  const upstairs = await store().addFloor('Upstairs');
  const kitchen = await store().addRoom({ name: 'Kitchen', floorId: ground, icon: 'fridge' });
  const bedroom = await store().addRoom({ name: 'Bedroom', floorId: upstairs });
  const hall = await store().addRoom({ name: 'Hall' });
  const [kettle, heater, tv, lamp] = await store().addAppliances([
    device('Kettle', 1000, 1, kitchen), device('Heater', 500, 2, bedroom), device('TV', 100, 4, hall), device('Lamp', 10, 5),
  ]);
  return { ground, upstairs, kitchen, bedroom, hall, kettle, heater, tv, lamp };
};

describe('floors and rooms', () => {
  it('creates, validates and persists floors and rooms', async () => {
    const ids = await setupHome();
    expect(store().floors.map((f) => [f.name, f.order])).toEqual([['Ground', 0], ['Upstairs', 1]]);
    expect(store().rooms.find((r) => r.id === ids.kitchen)).toMatchObject({ name: 'Kitchen', floorId: ids.ground, icon: 'fridge', appliances: [ids.kettle] });
    expect((await readStored<Floor[]>(KEYS.floors))?.map((f) => f.id)).toEqual([ids.ground, ids.upstairs]);
    expect((await readStored<Room[]>(KEYS.rooms))?.find((r) => r.id === ids.bedroom)?.appliances).toEqual([ids.heater]);

    await expect(store().addFloor(' ground ')).rejects.toThrow('already a floor');
    await expect(store().addRoom({ name: 'kitchen', floorId: ids.ground })).rejects.toThrow('already a room');
    await expect(store().addRoom({ name: '  ' })).rejects.toThrow('Give the room a name.');
    await expect(store().addRoom({ name: 'Den', floorId: 'missing' })).rejects.toThrow('floor no longer exists');
    // Same name on another floor is fine
    await expect(store().addRoom({ name: 'Kitchen', floorId: ids.upstairs })).resolves.toEqual(expect.stringMatching(/^room-/));
  });

  it('renames rooms and floors, moves rooms between floors and reorders floors', async () => {
    const ids = await setupHome();
    await store().updateRoom(ids.kitchen, { name: 'Dining' });
    await expect(store().updateRoom(ids.hall, { name: 'dining', floorId: ids.ground })).rejects.toThrow('already a room');
    await store().moveRoomToFloor(ids.hall, ids.upstairs);
    expect(store().rooms.find((r) => r.id === ids.hall)?.floorId).toBe(ids.upstairs);
    await store().moveRoomToFloor(ids.hall, null);
    expect(store().rooms.find((r) => r.id === ids.hall)).not.toHaveProperty('floorId');
    await store().updateFloor(ids.ground, { name: 'Downstairs' });
    await expect(store().updateFloor(ids.ground, { name: 'upstairs' })).rejects.toThrow('already a floor');
    await store().reorderFloors([ids.upstairs, ids.ground]);
    expect(store().floors.map((f) => [f.name, f.order])).toEqual([['Downstairs', 1], ['Upstairs', 0]]);
    expect(store().rooms.find((r) => r.id === ids.kitchen)?.name).toBe('Dining');
  });

  it('keeps an appliance in only one room and rebuilds the room lists', async () => {
    const ids = await setupHome();
    await store().assignApplianceToRoom(ids.lamp, ids.kitchen);
    await store().setApplianceRoom(ids.lamp, ids.bedroom);
    const room = (id: string) => store().rooms.find((r) => r.id === id)!;
    expect(room(ids.kitchen).appliances).toEqual([ids.kettle]);
    expect(room(ids.bedroom).appliances).toEqual([ids.heater, ids.lamp]);
    expect(store().appliances.find((a) => a.id === ids.lamp)?.roomId).toBe(ids.bedroom);
    await store().setApplianceRoom(ids.lamp, null);
    expect(store().appliances.find((a) => a.id === ids.lamp)).not.toHaveProperty('roomId');
    await expect(store().assignApplianceToRoom(ids.lamp, 'missing')).rejects.toThrow('room no longer exists');
  });

  it('drops unknown rooms when adding or editing appliances', async () => {
    const ids = await setupHome();
    const id = await store().addAppliance(device('Fan', 50, 3, 'missing-room'));
    expect(store().appliances.find((a) => a.id === id)).not.toHaveProperty('roomId');
    await store().updateAppliance(id, { roomId: ids.hall });
    expect(store().rooms.find((r) => r.id === ids.hall)?.appliances).toEqual([ids.tv, id]);
  });

  it('still accepts a full legacy Room object', async () => {
    const id = await store().addAppliance(device('Lamp', 10, 4));
    const roomId = await store().addRoom({ id: 'room-1', name: 'Kitchen', appliances: [id], position: { x: 3, y: 4 } });
    expect(roomId).toBe('room-1');
    expect(store().rooms[0]).toMatchObject({ id: 'room-1', position: { x: 3, y: 4 }, appliances: [id] });
    expect(store().appliances[0].roomId).toBe('room-1');
  });

  it('awards Room Planner from appliance rooms', async () => {
    await setupHome();
    expect(store().badges.find((b) => b.id === 'badge-6')?.isEarned).toBe(true);
  });
});

describe('deleting rooms and floors', () => {
  it('unassigns devices, clears room reminders and moves room goals to the floor', async () => {
    const ids = await setupHome();
    await store().addReminder({ title: 'Kitchen', message: 'Kettle off', time: '20:00', days: [1], isActive: true, roomId: ids.kitchen });
    await store().addGoal({ type: 'consumption', target: 10, deadline: addDayKey(todayKey(), 7), scope: { kind: 'room', roomId: ids.kitchen } });
    await store().addGoal({ type: 'consumption', target: 10, deadline: addDayKey(todayKey(), 7), scope: { kind: 'room', roomId: ids.hall } });
    await store().addChallenge({
      title: 'Kitchen saver', description: '', type: 'energy', target: 1, duration: 7, startDate: new Date().toISOString(),
      endDate: new Date(Date.now() + 7 * 86400000).toISOString(), createdBy: 'self', scope: { kind: 'room', roomId: ids.kitchen },
    });
    store().setInsightScope({ kind: 'room', roomId: ids.kitchen });

    await store().deleteRoom(ids.kitchen);
    expect(store().rooms.map((r) => r.id)).not.toContain(ids.kitchen);
    expect(store().appliances.find((a) => a.id === ids.kettle)).not.toHaveProperty('roomId');
    expect(store().reminders[0]).not.toHaveProperty('roomId');
    // A reminder saved for a room that is already gone does not keep pointing at it
    await store().addReminder({ title: 'Late', message: 'x', time: '21:00', days: [1], isActive: true, roomId: ids.kitchen });
    expect(store().reminders[1]).not.toHaveProperty('roomId');
    expect(store().goals[0].scope).toEqual({ kind: 'floor', floorId: ids.ground });
    expect(store().challenges[0].scope).toEqual({ kind: 'floor', floorId: ids.ground });
    expect(store().insightScope).toEqual({ kind: 'home' });

    // A room without a floor falls back to the whole home; its devices can move instead
    await store().deleteRoom(ids.hall, ids.bedroom);
    expect(store().goals[1]).not.toHaveProperty('scope');
    expect(store().rooms.find((r) => r.id === ids.bedroom)?.appliances).toEqual([ids.heater, ids.tv]);
    await expect(store().deleteRoom(ids.bedroom, ids.bedroom)).rejects.toThrow('another room');
  });

  it('keeps floorless room names unique when a floor is deleted', async () => {
    const ids = await setupHome();
    const groundHall = await store().addRoom({ name: 'hall', floorId: ids.ground });
    await store().addRoom({ name: 'Hall (Ground)' });
    await store().deleteFloor(ids.ground);
    const name = (id: string) => store().rooms.find((r) => r.id === id)?.name;
    expect(name(ids.kitchen)).toBe('Kitchen');
    expect(name(ids.hall)).toBe('Hall');
    expect(name(groundHall)).toBe('hall (Ground 2)');
    const floorless = store().rooms.filter((r) => !r.floorId).map((r) => r.name.toLowerCase());
    expect(new Set(floorless).size).toBe(floorless.length);
  });

  it('saves a room under its own name next to an older duplicate', async () => {
    const ids = await setupHome();
    // Older app versions allowed duplicate names
    useEnergyStore.setState({ rooms: [...store().rooms, { id: 'legacy-hall', name: 'Hall', appliances: [], position: { x: 0, y: 3 } }] });
    await store().updateRoom(ids.hall, { name: 'Hall', icon: 'sofa' });
    await store().updateRoom('legacy-hall', { name: ' hall ' });
    expect(store().rooms.find((r) => r.id === ids.hall)).toMatchObject({ name: 'Hall', icon: 'sofa' });
    expect(store().rooms.find((r) => r.id === 'legacy-hall')?.name).toBe('hall');
    await expect(store().updateRoom(ids.kitchen, { name: 'Bedroom', floorId: ids.upstairs })).rejects.toThrow('already a room');
    await expect(store().updateRoom(ids.kitchen, { name: '  ' })).rejects.toThrow('Give the room a name.');
  });

  it('keeps rooms when their floor is deleted and moves floor goals to the home', async () => {
    const ids = await setupHome();
    await store().addGoal({ type: 'cost', target: 5, deadline: addDayKey(todayKey(), 7), scope: { kind: 'floor', floorId: ids.upstairs } });
    await store().deleteFloor(ids.upstairs);
    expect(store().floors.map((f) => f.id)).toEqual([ids.ground]);
    expect(store().rooms.find((r) => r.id === ids.bedroom)).not.toHaveProperty('floorId');
    expect(store().goals[0]).not.toHaveProperty('scope');
    expect((await readStored<Room[]>(KEYS.rooms))?.find((r) => r.id === ids.bedroom)).not.toHaveProperty('floorId');
  });
});

describe('loading', () => {
  it('migrates legacy room lists into appliance rooms (first room wins) and saves them', async () => {
    const appliance = (id: string): Appliance => ({ ...device(id, 100, 1), id, createdAt: '2026-01-01T00:00:00.000Z' });
    await AsyncStorage.setItem(KEYS.appliances, JSON.stringify([appliance('a1'), appliance('a2')]));
    await AsyncStorage.setItem(KEYS.rooms, JSON.stringify([
      { id: 'kitchen', name: 'Kitchen', appliances: ['a1', 'a2'], position: { x: 0, y: 0 }, floorId: 'gone' },
      { id: 'living', name: 'Living', appliances: ['a2', 'missing'], position: { x: 1, y: 0 } },
    ]));
    await store().loadAllData();
    await flushPromises();
    expect(store().appliances.map((a) => a.roomId)).toEqual(['kitchen', 'kitchen']);
    expect(store().rooms.map((r) => r.appliances)).toEqual([['a1', 'a2'], []]);
    expect(store().rooms[0]).not.toHaveProperty('floorId');
    expect((await readStored<Appliance[]>(KEYS.appliances))?.map((a) => a.roomId)).toEqual(['kitchen', 'kitchen']);
    expect(store().insightScope).toEqual({ kind: 'home' });
  });
});

describe('room-by-room logging', () => {
  it('merges a room log into an earlier full log', async () => {
    const ids = await setupHome();
    const date = addDayKey(todayKey(), -1);
    await store().logDay(date, { [ids.kettle]: 2, [ids.heater]: 1, [ids.tv]: 3, [ids.lamp]: 5 }, 'busy day');
    const record = await store().logDay(date, { [ids.heater]: 4, [ids.kettle]: 9 }, undefined, { roomId: ids.bedroom });
    expect(record.applianceHours).toMatchObject({ [ids.kettle]: 2, [ids.heater]: 4, [ids.tv]: 3, [ids.lamp]: 5 });
    expect(record).not.toHaveProperty('confirmedAppliances');
    expect(record.note).toBe('busy day');
    expect(store().usageRecords.filter((r) => r.date === date)).toHaveLength(1);
  });

  it('confirms only the logged rooms and fills the rest from the profile', async () => {
    const ids = await setupHome();
    const date = addDayKey(todayKey(), -2);
    let record = await store().logDay(date, { [ids.kettle]: 0.5 }, undefined, { roomId: ids.kitchen });
    expect(record.confirmedAppliances).toEqual([ids.kettle]);
    expect(record.applianceHours).toMatchObject({ [ids.kettle]: 0.5, [ids.heater]: 2, [ids.tv]: 4 });
    record = await store().logDay(date, { [ids.heater]: 1 }, undefined, { roomId: ids.bedroom });
    expect(record.confirmedAppliances).toEqual([ids.kettle, ids.heater]);
    expect(record.applianceHours?.[ids.kettle]).toBe(0.5);
    await store().assignApplianceToRoom(ids.lamp, ids.hall);
    record = await store().logDay(date, { [ids.tv]: 1, [ids.lamp]: 0 }, undefined, { roomId: ids.hall });
    expect(record).not.toHaveProperty('confirmedAppliances');
    await expect(store().logDay(date, {}, undefined, { roomId: 'missing' })).rejects.toThrow('room no longer exists');
  });

  it('keeps the other rooms\' snapshot copies, including deleted and moved devices', async () => {
    const ids = await setupHome();
    const date = addDayKey(todayKey(), -1);
    await store().logDay(date, { [ids.kettle]: 2, [ids.heater]: 1, [ids.tv]: 3, [ids.lamp]: 5 });
    await store().deleteAppliance(ids.lamp);
    await store().assignApplianceToRoom(ids.kettle, ids.hall);
    const record = await store().logDay(date, { [ids.heater]: 4 }, undefined, { roomId: ids.bedroom });
    // Kettle 2 + Heater 2 + TV 0.3 + the deleted Lamp's confirmed 0.05
    expect(record.totalConsumption).toBeCloseTo(4.35, 6);
    expect(record.applianceHours).toMatchObject({ [ids.kettle]: 2, [ids.heater]: 4, [ids.tv]: 3, [ids.lamp]: 5 });
    expect(record.appliances.find((a) => a.id === ids.kettle)?.roomId).toBe(ids.kitchen);
    expect(record.appliances.find((a) => a.id === ids.lamp)).toBeDefined();
    expect(record).not.toHaveProperty('confirmedAppliances');
    const { appliances, rooms, floors, settings, usageRecords } = store();
    const breakdown = spaceBreakdown(usageRecords, { from: date, to: date, appliances, rooms, floors, settings });
    expect(breakdown.rooms.find((r) => r.id === ids.kitchen)?.kWh).toBeCloseTo(2, 6);
    expect(breakdown.rooms.find((r) => r.id === ids.hall)?.kWh).toBeCloseTo(0.3, 6);
    expect(breakdown.unassigned?.kWh).toBeCloseTo(0.05, 6);
  });

  it('books savings on a partial day only from confirmed hours', async () => {
    const ids = await setupHome();
    const date = addDayKey(todayKey(), -1);
    await store().logDay(date, { [ids.heater]: 2 }, undefined, { roomId: ids.bedroom });
    // Profile edits between room logs must not turn unconfirmed estimate rows into savings or overuse
    await store().updateAppliance(ids.kettle, { hoursPerDay: 3 });
    await store().setAppliancesActive([ids.lamp], false);
    let record = await store().logDay(date, { [ids.tv]: 4 }, undefined, { roomId: ids.hall });
    expect(record.confirmedAppliances).toEqual([ids.heater, ids.tv]);
    expect(record.applianceHours).toMatchObject({ [ids.kettle]: 1, [ids.lamp]: 5 });
    expect(recordSavings(record)).toBeCloseTo(0, 6);
    const breakdownOf = () => {
      const { appliances, rooms, floors, settings, usageRecords } = store();
      return spaceBreakdown(usageRecords, { from: date, to: date, appliances, rooms, floors, settings });
    };
    expect(breakdownOf().home.savedKwh).toBeCloseTo(0, 6);

    // Confirming the kitchen at 0 h against its new usual 3 h is a real 3 kWh saving
    record = await store().logDay(date, { [ids.kettle]: 0 }, undefined, { roomId: ids.kitchen });
    expect(recordSavings(record)).toBeCloseTo(3, 6);
    expect(breakdownOf().rooms.find((r) => r.id === ids.kitchen)?.savedKwh).toBeCloseTo(3, 6);
  });

  it('keeps confirmed appliances when a meter reading is removed', async () => {
    const ids = await setupHome();
    const date = addDayKey(todayKey(), -1);
    await store().addMeterReading({ value: 100, takenAt: new Date(Date.now() - 3 * 86400000).toISOString() });
    await store().addMeterReading({ value: 130, takenAt: new Date(Date.now() - 60000).toISOString() });
    const record = await store().logDay(date, { [ids.kettle]: 1 }, undefined, { roomId: ids.kitchen });
    expect(record.source).toBe('meter');
    expect(record.confirmedAppliances).toEqual([ids.kettle]);
    await store().deleteMeterReading(store().meterReadings[1].id);
    const after = store().usageRecords.find((r) => r.date === date)!;
    expect(after.source).toBe('logged');
    expect(after.confirmedAppliances).toEqual([ids.kettle]);
  });
});

describe('scoped goals and bulk toggles', () => {
  it('evaluates room and floor goals from that space only', async () => {
    const ids = await setupHome();
    await store().logDay(todayKey(), { [ids.kettle]: 2, [ids.heater]: 4, [ids.tv]: 0, [ids.lamp]: 0 });
    const deadline = addDayKey(todayKey(), 1);
    await store().addGoal({ type: 'consumption', target: 100, deadline });
    await store().addGoal({ type: 'consumption', target: 100, deadline, scope: { kind: 'room', roomId: ids.kitchen } });
    await store().addGoal({ type: 'consumption', target: 100, deadline, scope: { kind: 'floor', floorId: ids.upstairs } });
    await store().addGoal({ type: 'consumption', target: 100, deadline, scope: { kind: 'home' } });
    expect(store().goals.map((g) => g.currentValue)).toEqual([4, 2, 2, 4]);
    expect(store().goals[3]).not.toHaveProperty('scope');
    await expect(store().addGoal({ type: 'cost', target: 1, deadline, scope: { kind: 'room', roomId: 'missing' } }))
      .rejects.toThrow('no longer exists');
  });

  it('re-evaluates floor goals when a room changes floor', async () => {
    const ids = await setupHome();
    await store().logDay(todayKey(), { [ids.kettle]: 2, [ids.heater]: 4, [ids.tv]: 0, [ids.lamp]: 0 });
    await store().addGoal({ type: 'consumption', target: 100, deadline: addDayKey(todayKey(), 1), scope: { kind: 'floor', floorId: ids.upstairs } });
    expect(store().goals[0].currentValue).toBe(2);
    await store().updateRoom(ids.kitchen, { name: 'Kitchen', floorId: ids.upstairs });
    expect(store().goals[0].currentValue).toBe(4);
    await store().updateRoom(ids.kitchen, { floorId: null });
    expect(store().goals[0].currentValue).toBe(2);
  });

  it('measures scoped challenge baselines from the room', async () => {
    const ids = await setupHome();
    await store().addChallenge({
      title: 'Bedroom', description: '', type: 'energy', target: 1, duration: 7, startDate: new Date().toISOString(),
      endDate: new Date(Date.now() + 7 * 86400000).toISOString(), createdBy: 'self', scope: { kind: 'room', roomId: ids.bedroom },
    });
    await store().addChallenge({
      title: 'Streak', description: '', type: 'streak', target: 3, duration: 7, startDate: new Date().toISOString(),
      endDate: new Date(Date.now() + 7 * 86400000).toISOString(), createdBy: 'self', scope: { kind: 'room', roomId: ids.bedroom },
    });
    expect(store().challenges[0]).toMatchObject({ baselineDaily: 1, scope: { kind: 'room', roomId: ids.bedroom } });
    expect(store().challenges[1]).not.toHaveProperty('scope');
  });

  it('switches several appliances with one write', async () => {
    const ids = await setupHome();
    const spy = jest.spyOn(AsyncStorage, 'setItem');
    spy.mockClear(); // the AsyncStorage mock is already a jest.fn with earlier calls
    const changed = await store().setAppliancesActive([ids.kettle, ids.heater, 'missing'], false);
    expect(changed).toBe(2);
    expect(spy.mock.calls.filter(([key]) => key === KEYS.appliances)).toHaveLength(1);
    expect(store().appliances.filter((a) => !a.isActive).map((a) => a.id)).toEqual([ids.kettle, ids.heater]);
    expect(await store().setAppliancesActive([ids.kettle], false)).toBe(0);
  });
});

describe('backups and homes', () => {
  it('round-trips floors and rooms through export and restore', async () => {
    const ids = await setupHome();
    const backup = store().exportHouseholdData();
    expect(backup.floors).toHaveLength(2);
    expect(backup.rooms.find((r) => r.id === ids.kitchen)).toMatchObject({ appliances: [ids.kettle], position: expect.any(Object) });
    const homeId = await store().restoreHousehold('Copy', backup);
    await store().switchHousehold(homeId);
    expect(store().floors).toEqual(backup.floors);
    expect(store().rooms).toEqual(backup.rooms);
    expect(store().appliances.map((a) => a.roomId)).toEqual(backup.appliances.map((a) => a.roomId));
    expect(await AsyncStorage.getItem(householdStorageKey(KEYS.floors, homeId))).toContain('Upstairs');
  });

  it('restores an old backup without floors or appliance rooms', async () => {
    const id = await store().addAppliance(device('Lamp', 10, 4));
    const backup = store().exportHouseholdData();
    const old = { ...backup, rooms: [{ id: 'room-1', name: 'Room', appliances: [id], position: { x: 0, y: 0 } }] } as Record<string, unknown>;
    delete old.floors;
    const validated = validateHouseholdData(old);
    expect(validated.floors).toBeUndefined();
    expect(validated.appliances[0].roomId).toBe('room-1');
    const homeId = await store().restoreHousehold('Old', validated);
    await store().switchHousehold(homeId);
    expect(store().floors).toEqual([]);
    expect(store().rooms[0].appliances).toEqual([id]);
  });

  it('validates floors, dangling links and scopes in backups', () => {
    const backup = useEnergyStore.getState().exportHouseholdData();
    const result = validateHouseholdData({
      ...backup,
      appliances: [{ ...device('Lamp', 10, 1, 'gone'), id: 'a1', createdAt: '2026-01-01T00:00:00.000Z' }],
      floors: [
        { id: 'f1', name: 'Ground', order: 0, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'f1', name: 'Duplicate', order: 1, createdAt: '2026-01-01T00:00:00.000Z' },
      ],
      rooms: [{ id: 'r1', name: 'Room', appliances: [], position: { x: 0, y: 0 }, floorId: 'missing' }],
      reminders: [{ id: 'rem', title: 'x', message: 'x', time: '12:00', days: [1], isActive: true, roomId: 'gone' }],
      goals: [{ id: 'g1', type: 'cost', target: 1, currentValue: 0, deadline: '2026-12-01', createdAt: '2026-01-01', isAchieved: false,
        scope: { kind: 'room', roomId: 'gone' } }],
    });
    expect(result.floors).toEqual([{ id: 'f1', name: 'Ground', order: 0, createdAt: '2026-01-01T00:00:00.000Z' }]);
    expect(result.appliances[0]).not.toHaveProperty('roomId');
    expect(result.rooms[0]).not.toHaveProperty('floorId');
    expect(result.reminders[0]).not.toHaveProperty('roomId');
    expect(result.goals[0]).not.toHaveProperty('scope');
    expect(() => validateHouseholdData({ ...backup, floors: [{ id: 'f', name: 'x', order: Number.NaN }] })).toThrow('floors');
  });

  it('keeps floors per home', async () => {
    await store().addFloor('Ground');
    const id = await store().createHousehold('Flat');
    await store().switchHousehold(id);
    expect(store().floors).toEqual([]);
    await store().addFloor('Only floor');
    await store().switchHousehold('default');
    expect(store().floors.map((f) => f.name)).toEqual(['Ground']);
    await store().resetHouseholdData();
    expect(store().floors).toEqual([]);
    expect(await AsyncStorage.getItem(KEYS.floors)).toBeNull();
  });
});

describe('demo data', () => {
  it('is deterministic and places every appliance in a demo room on a floor', async () => {
    const first = generateDemoData();
    const second = generateDemoData();
    expect(second.usageRecords.map((r) => r.totalConsumption)).toEqual(first.usageRecords.map((r) => r.totalConsumption));
    expect(first.floors.map((f) => f.name)).toEqual(['Ground floor', 'First floor']);
    const roomIds = new Set(first.rooms.map((r) => r.id));
    expect(first.appliances.every((a) => a.roomId && roomIds.has(a.roomId))).toBe(true);
    expect(first.rooms.every((r) => r.floorId)).toBe(true);

    await store().loadDemoData();
    expect(store().floors).toHaveLength(2);
    expect(store().rooms.reduce((n, r) => n + r.appliances.length, 0)).toBe(store().appliances.length);
    expect(store().badges.find((b) => b.id === 'badge-6')?.isEarned).toBe(false);
    await store().clearDemoData();
    expect(store().floors).toEqual([]);
    expect(store().rooms).toEqual([]);
  });
});

describe('room reminders', () => {
  it('targets one room or one appliance and drops unknown rooms', async () => {
    const ids = await setupHome();
    await store().addReminder({ title: 'Gone', message: 'x', time: '20:00', days: [1], isActive: true, roomId: 'room-gone' });
    expect(store().reminders[0]).not.toHaveProperty('roomId');
    await store().addReminder({ title: 'Both', message: 'x', time: '20:00', days: [1], isActive: true, roomId: ids.kitchen, applianceId: ids.kettle });
    const both = store().reminders[1];
    expect(both.roomId).toBe(ids.kitchen);
    expect(both).not.toHaveProperty('applianceId');
    await store().updateReminder(both.id, { applianceId: ids.kettle });
    expect(store().reminders[1]).toMatchObject({ applianceId: ids.kettle });
    expect(store().reminders[1]).not.toHaveProperty('roomId');
    await store().updateReminder(both.id, { roomId: 'room-gone' });
    expect(store().reminders[1]).toMatchObject({ applianceId: ids.kettle });
    expect(store().reminders[1]).not.toHaveProperty('roomId');
    await store().updateReminder(both.id, { roomId: ids.hall });
    expect(store().reminders[1].roomId).toBe(ids.hall);
    expect(store().reminders[1]).not.toHaveProperty('applianceId');

    const backup = store().exportHouseholdData();
    const restored = validateHouseholdData({
      ...backup, reminders: [{ ...backup.reminders[1], applianceId: ids.kettle }],
    });
    expect(restored.reminders[0].roomId).toBe(ids.hall);
    expect(restored.reminders[0].applianceId).toBeUndefined();
  });
});

describe('demo data next to the user\'s own rooms', () => {
  it('keeps the demo history out of the removed-room bucket', async () => {
    await store().addRoom({ name: 'Hall' });
    await store().loadDemoData();
    const { appliances, rooms, floors, settings, usageRecords } = store();
    expect(rooms.map((r) => r.name)).toEqual(['Hall']);
    expect(appliances.every((a) => !a.roomId)).toBe(true);
    expect(usageRecords.every((r) => r.appliances.every((copy) => !copy.roomId))).toBe(true);
    const days = usageRecords.map((r) => r.date).sort();
    const breakdown = spaceBreakdown(usageRecords, { from: days[0], to: days[days.length - 1], appliances, rooms, floors, settings });
    expect(breakdown.removed).toBeNull();
    expect(breakdown.home.kWh).toBeGreaterThan(0);
    expect(breakdown.unassigned?.kWh ?? 0).toBeCloseTo(breakdown.home.kWh - breakdown.unexplained.kWh, 6);
  });
});
