import {
  buildDayRecord,
  defaultHours,
  summarizeRange,
} from '../src/utils/analytics';
import {
  applianceDayKwh,
  applianceLabel,
  appliancesInScope,
  deriveRoomCopies,
  isScopeValid,
  liveRoomWatts,
  migrateSpaces,
  normalizeScope,
  NO_FLOOR,
  REMOVED_ROOM,
  roomName,
  roomProfile,
  scopeLabel,
  scopeRecords,
  sortRooms,
  spaceBreakdown,
  UNASSIGNED,
  validateSpaceName,
} from '../src/utils/spaces';
import { Appliance, ApplianceCategory, Floor, Room, UsageRecord } from '../src/types';

const settings = { electricityRate: 0.2, co2Factor: 0.5 };

const appliance = (id: string, watts: number, hours: number, roomId?: string, overrides: Partial<Appliance> = {}): Appliance => ({
  id, name: id, powerRating: watts, hoursPerDay: hours, quantity: 1, category: ApplianceCategory.OTHER,
  createdAt: '2026-01-01T00:00:00.000Z', isActive: true, ...(roomId ? { roomId } : {}), ...overrides,
});

const floors: Floor[] = [
  { id: 'upstairs', name: 'Upstairs', order: 1, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'ground', name: 'Ground', order: 0, createdAt: '2026-01-01T00:00:00.000Z' },
];
const room = (id: string, name: string, floorId?: string, order?: number): Room => ({
  id, name, appliances: [], position: { x: 0, y: 0 }, ...(floorId ? { floorId } : {}), ...(order !== undefined ? { order } : {}),
});
const roomsBase: Room[] = [room('kitchen', 'Kitchen', 'ground', 0), room('bedroom', 'Bedroom', 'upstairs', 1), room('hall', 'Hall', undefined, 2)];

const fridge = appliance('fridge', 100, 24, 'kitchen');
const ac = appliance('ac', 1000, 6, 'bedroom');
const tv = appliance('tv', 100, 4, 'hall');
const lamp = appliance('lamp', 10, 5);
const appliances = [fridge, ac, tv, lamp];
const rooms = deriveRoomCopies(appliances, roomsBase);

const strip = (list: Appliance[]) => list.map(({ roomId: _roomId, ...rest }) => rest as Appliance);

describe('names and lookups', () => {
  it('trims names, enforces 1-40 characters and case-insensitive uniqueness', () => {
    expect(validateSpaceName('  Kid’s   room ', [], 'room')).toBe('Kid’s room');
    expect(() => validateSpaceName('   ', [], 'room')).toThrow('Give the room a name.');
    expect(() => validateSpaceName('x'.repeat(41), [], 'floor')).toThrow('40 characters');
    expect(() => validateSpaceName('kitchen', ['Kitchen'], 'room')).toThrow('already a room');
    expect(() => validateSpaceName('GROUND', ['ground'], 'floor')).toThrow('already a floor');
  });

  it('names buckets and sorts rooms by floor order, then order, then name', () => {
    expect(roomName(undefined, rooms)).toBe('Unassigned');
    expect(roomName(UNASSIGNED, rooms)).toBe('Unassigned');
    expect(roomName('gone', rooms)).toBe('Removed room');
    expect(roomName(REMOVED_ROOM, rooms)).toBe('Removed room');
    expect(roomName('hall', rooms)).toBe('Hall');
    expect(sortRooms([...rooms].reverse(), floors).map((r) => r.id)).toEqual(['kitchen', 'bedroom', 'hall']);
  });

  it('labels appliances with their room unless the name already says it', () => {
    expect(applianceLabel(ac, rooms)).toBe('Bedroom · ac');
    expect(applianceLabel({ name: 'Bedroom AC', roomId: 'bedroom' }, rooms)).toBe('Bedroom AC');
    expect(applianceLabel(lamp, rooms)).toBe('lamp');
  });
});

describe('scopes', () => {
  it('selects appliances for home, floor and room', () => {
    expect(appliancesInScope({ kind: 'home' }, appliances, rooms)).toBe(appliances);
    expect(appliancesInScope({ kind: 'floor', floorId: 'ground' }, appliances, rooms).map((a) => a.id)).toEqual(['fridge']);
    expect(appliancesInScope({ kind: 'room', roomId: 'hall' }, appliances, rooms).map((a) => a.id)).toEqual(['tv']);
  });

  it('falls back to the whole home for missing rooms or floors', () => {
    expect(isScopeValid({ kind: 'room', roomId: 'gone' }, rooms, floors)).toBe(false);
    expect(normalizeScope({ kind: 'floor', floorId: 'gone' }, rooms, floors)).toEqual({ kind: 'home' });
    expect(normalizeScope(undefined, rooms, floors)).toEqual({ kind: 'home' });
    const scope = { kind: 'room' as const, roomId: 'kitchen' };
    expect(normalizeScope(scope, rooms, floors)).toBe(scope);
    expect(scopeLabel(scope, rooms, floors)).toBe('Kitchen');
    expect(scopeLabel({ kind: 'floor', floorId: 'upstairs' }, rooms, floors)).toBe('Upstairs');
    expect(scopeLabel({ kind: 'room', roomId: 'gone' }, rooms, floors)).toBe('Whole home');
  });
});

describe('migrateSpaces', () => {
  it('adopts the first legacy room listing an appliance, clears dangling links and rebuilds copies', () => {
    const legacy: Room[] = [
      { id: 'r1', name: 'One', appliances: ['a', 'b'], position: { x: 0, y: 0 }, floorId: 'missing-floor' },
      { id: 'r2', name: 'Two', appliances: ['b', 'c'], position: { x: 1, y: 0 } },
    ];
    const list = [appliance('a', 10, 1), appliance('b', 10, 1), appliance('c', 10, 1, 'deleted-room'), appliance('d', 10, 1, 'r2')];
    const result = migrateSpaces(list, legacy, []);
    expect(result.changed).toBe(true);
    expect(result.appliances.map((a) => a.roomId)).toEqual(['r1', 'r1', 'r2', 'r2']);
    expect(result.rooms.map((r) => r.appliances)).toEqual([['a', 'b'], ['c', 'd']]);
    expect(result.rooms[0]).not.toHaveProperty('floorId');

    const again = migrateSpaces(result.appliances, result.rooms, []);
    expect(again.changed).toBe(false);
    expect(again.appliances).toBe(result.appliances);
    expect(again.rooms).toBe(result.rooms);
  });

  it('leaves appliances untouched when there are no rooms', () => {
    const list = [appliance('a', 10, 1)];
    const result = migrateSpaces(list, [], []);
    expect(result.changed).toBe(false);
    expect(result.appliances).toBe(list);
  });

  it('clears a roomId pointing at a room that no longer exists even without rooms', () => {
    const result = migrateSpaces([appliance('a', 10, 1, 'gone')], [], []);
    expect(result.changed).toBe(true);
    expect(result.appliances[0]).not.toHaveProperty('roomId');
  });
});

describe('applianceDayKwh', () => {
  it('uses the profile for estimate days', () => {
    const record = buildDayRecord({ date: '2026-03-01', appliances, hours: defaultHours(appliances), settings, source: 'estimate', id: 'e' });
    const rows = applianceDayKwh(record, appliances);
    expect(rows.every((row) => row.basis === 'estimate')).toBe(true);
    expect(rows.find((row) => row.applianceId === 'ac')).toMatchObject({ kWh: 6, roomId: 'bedroom', baselineKwh: 6 });
  });

  it('marks logged hours as logged unless they were not confirmed', () => {
    const record = {
      ...buildDayRecord({ date: '2026-03-02', appliances, hours: { fridge: 24, ac: 2, tv: 1, lamp: 0 }, settings, id: 'l' }),
      confirmedAppliances: ['ac'],
    };
    const rows = applianceDayKwh(record, appliances);
    expect(rows.find((row) => row.applianceId === 'ac')).toMatchObject({ kWh: 2, basis: 'logged' });
    expect(rows.find((row) => row.applianceId === 'tv')).toMatchObject({ kWh: 0.1, basis: 'estimate' });
  });

  it('uses plug kWh first on smart-plug days', () => {
    const record: UsageRecord = {
      id: 'p', date: '2026-03-03', appliances, totalConsumption: 3, totalCost: 0.6, totalCO2: 1.5,
      source: 'smart-plug', plugKwh: { fridge: 2 }, applianceHours: { ac: 1 },
    };
    const rows = applianceDayKwh(record, appliances);
    expect(rows.find((row) => row.applianceId === 'fridge')).toMatchObject({ kWh: 2, basis: 'plug' });
    expect(rows.find((row) => row.applianceId === 'ac')).toMatchObject({ kWh: 1, basis: 'logged' });
    expect(rows.find((row) => row.applianceId === 'tv')).toMatchObject({ kWh: 0.4, basis: 'estimate' });
  });

  it('infers rooms from today only for snapshots that predate rooms', () => {
    const legacy: UsageRecord = { ...buildDayRecord({ date: '2026-03-04', appliances: strip(appliances), hours: {}, settings, id: 'x' }) };
    const rows = applianceDayKwh(legacy, appliances);
    expect(rows.find((row) => row.applianceId === 'ac')).toMatchObject({ roomId: 'bedroom', inferredRoom: true });
    expect(rows.find((row) => row.applianceId === 'lamp')).not.toHaveProperty('roomId');

    // A snapshot that already has rooms is history: an unassigned copy stays unassigned
    const modern = buildDayRecord({ date: '2026-03-04', appliances: [fridge, { ...ac, roomId: undefined }], hours: {}, settings, id: 'y' });
    expect(applianceDayKwh(modern, appliances).find((row) => row.applianceId === 'ac')).not.toHaveProperty('roomId');
  });
});

describe('spaceBreakdown', () => {
  const day = (date: string, hours: Record<string, number>, overrides: Partial<UsageRecord> = {}, list = appliances): UsageRecord => ({
    ...buildDayRecord({ date, appliances: list, hours, settings, id: `r-${date}` }),
    ...overrides,
  });
  const records: UsageRecord[] = [
    day('2026-03-01', defaultHours(appliances), { source: 'estimate' }),
    day('2026-03-02', { fridge: 24, ac: 3, tv: 2, lamp: 5 }),
    day('2026-03-03', { fridge: 24, ac: 3, tv: 2, lamp: 5 }, { source: 'meter', totalConsumption: 50, totalCost: 10, totalCO2: 25 }),
    day('2026-03-04', { fridge: 24, ac: 3, tv: 2, lamp: 5 }, { source: 'meter', totalConsumption: 1, totalCost: 0.2, totalCO2: 0.5 }),
    { id: 'plug', date: '2026-03-05', appliances, totalConsumption: 9, totalCost: 2.7, totalCO2: 4.5, source: 'smart-plug', plugKwh: { fridge: 2.2, ac: 5 } },
    day('2026-03-06', {}, { source: 'estimate' }, strip(appliances)),
    day('2026-03-07', { fridge: 24, ac: 6, tv: 4, lamp: 5 }, {}, [fridge, ac, { ...tv, roomId: 'room-gone' }, lamp]),
    day('2026-03-08', { fridge: 24, ac: 2, tv: 4, lamp: 5 }, { confirmedAppliances: ['ac'] }),
    // A meter day with no hours: rows are the profile, the rest is unexplained
    { id: 'm', date: '2026-03-09', appliances, totalConsumption: 20, totalCost: 4, totalCO2: 10, source: 'meter' },
  ];
  const options = { from: '2026-03-01', to: '2026-03-31', appliances, rooms, floors, settings };
  const result = spaceBreakdown(records, options);

  it('always adds rooms, buckets and unexplained back up to the home total', () => {
    const recordTotal = records.reduce((sum, r) => sum + r.totalConsumption, 0);
    const parts = result.rooms.reduce((sum, r) => sum + r.kWh, 0) + (result.unassigned?.kWh ?? 0) +
      (result.removed?.kWh ?? 0) + result.unexplained.kWh;
    expect(Math.abs(result.home.kWh - recordTotal)).toBeLessThan(1e-6);
    expect(Math.abs(parts - result.home.kWh)).toBeLessThan(1e-6);
    const costParts = result.rooms.reduce((sum, r) => sum + r.cost, 0) + (result.unassigned?.cost ?? 0) +
      (result.removed?.cost ?? 0) + result.unexplained.cost;
    expect(Math.abs(costParts - result.home.cost)).toBeLessThan(1e-6);
    const floorTotal = result.floors.reduce((sum, f) => sum + f.kWh, 0);
    expect(Math.abs(floorTotal - result.rooms.reduce((sum, r) => sum + r.kWh, 0))).toBeLessThan(1e-6);
  });

  it('keeps the meter difference unexplained, negative when devices over-explain', () => {
    const one = spaceBreakdown(records, { ...options, from: '2026-03-03', to: '2026-03-03' });
    expect(one.unexplained.kWh).toBeCloseTo(50 - (2.4 + 3 + 0.2 + 0.05), 6);
    const over = spaceBreakdown(records, { ...options, from: '2026-03-04', to: '2026-03-04' });
    expect(over.unexplained.kWh).toBeCloseTo(1 - 5.65, 6);
    expect(over.home.meterKwh).toBeCloseTo(1 - 5.65, 6);
    expect(over.rooms.find((r) => r.id === 'bedroom')?.kWh).toBe(3);
  });

  it('buckets unassigned devices, removed rooms and floorless rooms', () => {
    expect(result.unassigned?.kWh).toBeGreaterThan(0);
    expect(result.removed).toMatchObject({ id: REMOVED_ROOM, kWh: 0.4, days: 1 });
    expect(result.floors.map((f) => f.id)).toEqual(['ground', 'upstairs', NO_FLOOR]);
    expect(result.floors[2].rooms.map((r) => r.id)).toEqual(['hall']);
    expect(result.rooms.map((r) => r.id)).toEqual(['kitchen', 'bedroom', 'hall']);
    expect(result.rooms.find((r) => r.id === 'hall')?.inferred).toBe(true);
  });

  it('labels each room by basis and only counts savings from fully measured days', () => {
    const bedroom = result.rooms.find((r) => r.id === 'bedroom')!;
    // Logged on 02, 03, 04, 07, 08 (confirmed); plug on 05; estimate on 01, 06 and the hour-less meter day
    expect(bedroom.measuredDays).toBe(6);
    expect(bedroom.estimateDays).toBe(3);
    expect(bedroom.plugKwh).toBe(5);
    expect(bedroom.savedKwh).toBeCloseTo((6 - 3) * 3 + (6 - 5) + 0 + (6 - 2), 6);
    const hall = result.rooms.find((r) => r.id === 'hall')!;
    // 08 was a room log for the bedroom only, so the hall's hours that day are estimates
    expect(hall.estimateKwh).toBeGreaterThan(0);
    expect(hall.measuredDays).toBe(3);
  });

  it('treats away days as usage but never as savings', () => {
    const away = [day('2026-04-01', { fridge: 24, ac: 0, tv: 0, lamp: 0 }, { away: true })];
    const r = spaceBreakdown(away, { ...options, from: '2026-04-01', to: '2026-04-01' });
    expect(r.home.kWh).toBeCloseTo(2.4, 6);
    expect(r.home.savedKwh).toBe(0);
    expect(r.rooms.every((row) => row.savedKwh === 0)).toBe(true);
  });
});

describe('scopeRecords', () => {
  const records = [
    buildDayRecord({ date: '2026-03-02', appliances, hours: { fridge: 24, ac: 3, tv: 2, lamp: 5 }, settings, id: 'a' }),
    { ...buildDayRecord({ date: '2026-03-03', appliances, hours: { fridge: 24, ac: 3, tv: 2, lamp: 5 }, settings, id: 'b' }),
      source: 'meter' as const, totalConsumption: 50, totalCost: 10, totalCO2: 25 },
    { ...buildDayRecord({ date: '2026-03-04', appliances, hours: { fridge: 24, ac: 1, tv: 2, lamp: 5 }, settings, id: 'c' }),
      confirmedAppliances: ['fridge'] },
  ];
  const ctx = { appliances, rooms, floors, settings };

  it('returns the same records for the whole home', () => {
    expect(scopeRecords(records, { kind: 'home' }, ctx)).toBe(records);
    expect(scopeRecords(records, undefined, ctx)).toBe(records);
  });

  it('projects each day onto a room with its own totals and basis', () => {
    const bedroom = scopeRecords(records, { kind: 'room', roomId: 'bedroom' }, ctx);
    expect(bedroom.map((r) => r.totalConsumption)).toEqual([3, 3, 1]);
    expect(bedroom.map((r) => r.source)).toEqual(['logged', 'logged', 'estimate']);
    expect(bedroom[0].baselineKwh).toBe(6);
    expect(bedroom[1].totalCost).toBeCloseTo(3 * (10 / 50), 6);
    const summary = summarizeRange(bedroom, '2026-03-01', '2026-03-31', settings);
    expect(summary.kWh).toBe(7);
    expect(summary.measuredDays).toBe(2);
    expect(summary.netSavedKwh).toBe(6);
  });

  it('covers every room on a floor', () => {
    const ground = scopeRecords(records, { kind: 'floor', floorId: 'ground' }, ctx);
    expect(ground.map((r) => r.totalConsumption)).toEqual([2.4, 2.4, 2.4]);
    expect(ground[2].source).toBe('logged');
    expect(ground[2].appliances.map((a) => a.id)).toEqual(['fridge']);
  });
});

describe('live and profile views', () => {
  it('uses fresh plug readings as measured and rated watts as an estimate', () => {
    const now = Date.parse('2026-03-01T12:00:00.000Z');
    const list = [
      appliance('heater', 2000, 1, 'bedroom', { measuredWatts: 1500, measuredAt: '2026-03-01T11:58:00.000Z' }),
      appliance('fan', 60, 1, 'bedroom', { measuredWatts: 50, measuredAt: '2026-03-01T09:00:00.000Z' }),
      appliance('radio', 20, 1, 'bedroom', { isActive: false }),
    ];
    expect(liveRoomWatts(list, 'bedroom', now)).toEqual({ watts: 1560, measured: 1, total: 3, measuredWatts: 1500, estimateWatts: 60 });
    expect(liveRoomWatts([lamp], UNASSIGNED, now)).toMatchObject({ watts: 10, measured: 0, total: 1 });
  });

  it('estimates a monthly profile per room and floor', () => {
    const profile = roomProfile(appliances, rooms, floors, settings);
    expect(profile.home.dailyKwh).toBeCloseTo(2.4 + 6 + 0.4 + 0.05, 6);
    expect(profile.rooms.find((r) => r.id === 'bedroom')).toMatchObject({ dailyKwh: 6, monthlyKwh: 180, basis: 'estimate' });
    expect(profile.floors.map((f) => f.id)).toEqual(['ground', 'upstairs', NO_FLOOR]);
    expect(profile.unassigned?.applianceCount).toBe(1);
  });
});
