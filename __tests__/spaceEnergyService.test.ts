import { Appliance, ApplianceCategory, Floor, Room } from '../src/types';
import { calculateSpaceEnergy, SpaceEnergyContext } from '../src/services/spaceEnergyService';

const floors: Floor[] = [
  { id: 'ground', name: 'Ground', order: 0, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'first', name: 'First', order: 1, createdAt: '2026-01-01T00:00:00.000Z' },
];

const rooms: Room[] = [
  { id: 'kitchen', name: 'Kitchen', appliances: [], position: { x: 0, y: 0 }, floorId: 'ground' },
  { id: 'hall', name: 'Hall', appliances: ['hall-light'], position: { x: 1, y: 0 }, floorId: 'first' },
];

const appliance = (id: string, watts: number, hours: number, roomId?: string, isActive = true): Appliance => ({
  id,
  name: id,
  powerRating: watts,
  hoursPerDay: hours,
  quantity: 1,
  category: ApplianceCategory.OTHER,
  createdAt: '2026-01-01T00:00:00.000Z',
  isActive,
  ...(roomId ? { roomId } : {}),
});

const context: SpaceEnergyContext = {
  appliances: [
    appliance('fridge', 100, 24, 'kitchen'),
    appliance('hall-light', 20, 5, 'hall'),
    appliance('loose', 500, 2),
    appliance('paused', 1000, 10, 'hall', false),
  ],
  rooms,
  floors,
  electricityRate: 0.2,
  co2Factor: 0.5,
};

describe('calculateSpaceEnergy', () => {
  it('calculates home totals and each appliance share for the requested period', () => {
    const result = calculateSpaceEnergy({ kind: 'home' }, context, 30);

    expect(result.periodKwh).toBeCloseTo((2.4 + 0.1 + 1.0) * 30);
    expect(result.periodCost).toBeCloseTo(result.periodKwh * 0.2);
    expect(result.periodCo2).toBeCloseTo(result.periodKwh * 0.5);
    expect(result.appliances.find((row) => row.appliance.id === 'paused')?.periodKwh).toBe(0);
    expect(result.appliances.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1);
  });

  it('resolves a hall as a room and a level as its floor', () => {
    const hall = calculateSpaceEnergy({ kind: 'room', roomId: 'hall' }, context, 1);
    const first = calculateSpaceEnergy({ kind: 'floor', floorId: 'first' }, context, 1);

    expect(hall.appliances.map((row) => row.appliance.id)).toEqual(['hall-light', 'paused']);
    expect(hall.dailyKwh).toBeCloseTo(0.1);
    expect(first.dailyKwh).toBeCloseTo(hall.dailyKwh);
  });

  it('supports unassigned appliances and ignores stale room appliance copies', () => {
    const result = calculateSpaceEnergy({ kind: 'unassigned' }, context, 1);

    expect(result.appliances.map((row) => row.appliance.id)).toEqual(['loose']);
    expect(result.dailyKwh).toBe(1);
  });

  it('returns an empty result for a missing room or floor without leaking home usage', () => {
    expect(calculateSpaceEnergy({ kind: 'room', roomId: 'missing' }, context).periodKwh).toBe(0);
    expect(calculateSpaceEnergy({ kind: 'floor', floorId: 'missing' }, context).periodKwh).toBe(0);
  });

  it('rejects invalid periods and rates', () => {
    expect(() => calculateSpaceEnergy({ kind: 'home' }, context, -1)).toThrow(RangeError);
    expect(() => calculateSpaceEnergy({ kind: 'home' }, { ...context, electricityRate: Number.NaN })).toThrow(RangeError);
  });
});
