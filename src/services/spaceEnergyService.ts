import { Appliance, Floor, Room, SpaceScope } from '../types';
import {
  calculateApplianceConsumption,
  calculateCO2Emissions,
  calculateCost,
} from '../utils/energy';
import { appliancesInScope } from '../utils/spaces';

export type ApplianceSpaceScope = SpaceScope | { kind: 'unassigned' };

export interface SpaceEnergyContext {
  appliances: Appliance[];
  rooms: Room[];
  floors: Floor[];
  electricityRate: number;
  co2Factor: number;
}

export interface ApplianceEnergyResult {
  appliance: Appliance;
  dailyKwh: number;
  periodKwh: number;
  dailyCost: number;
  periodCost: number;
  periodCo2: number;
  share: number;
}

export interface SpaceEnergyResult {
  scope: ApplianceSpaceScope;
  days: number;
  dailyKwh: number;
  periodKwh: number;
  dailyCost: number;
  periodCost: number;
  periodCo2: number;
  appliances: ApplianceEnergyResult[];
}

const assertFiniteNonNegative = (value: number, name: string): void => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite, non-negative number.`);
  }
};

const appliancesForScope = (
  scope: ApplianceSpaceScope,
  context: SpaceEnergyContext,
): Appliance[] => {
  if (scope.kind === 'unassigned') {
    const roomIds = new Set(context.rooms.map((room) => room.id));
    return context.appliances.filter((appliance) => !appliance.roomId || !roomIds.has(appliance.roomId));
  }
  return appliancesInScope(scope, context.appliances, context.rooms);
};

/**
 * Calculates the usual-hours energy profile for one home, floor, room, or unassigned bucket.
 * Room membership comes from Appliance.roomId; Room.appliances is intentionally not consulted.
 */
export const calculateSpaceEnergy = (
  scope: ApplianceSpaceScope,
  context: SpaceEnergyContext,
  days = 30,
): SpaceEnergyResult => {
  assertFiniteNonNegative(days, 'days');
  assertFiniteNonNegative(context.electricityRate, 'electricityRate');
  assertFiniteNonNegative(context.co2Factor, 'co2Factor');

  const scopedAppliances = appliancesForScope(scope, context);
  const rowsWithoutShare = scopedAppliances.map((appliance) => {
    const dailyKwh = calculateApplianceConsumption(appliance);
    const periodKwh = dailyKwh * days;
    return {
      appliance,
      dailyKwh,
      periodKwh,
      dailyCost: calculateCost(dailyKwh, context.electricityRate),
      periodCost: calculateCost(periodKwh, context.electricityRate),
      periodCo2: calculateCO2Emissions(periodKwh, context.co2Factor),
    };
  });
  const dailyKwh = rowsWithoutShare.reduce((sum, row) => sum + row.dailyKwh, 0);

  const appliances = rowsWithoutShare.map((row) => ({
    ...row,
    share: dailyKwh > 0 ? row.dailyKwh / dailyKwh : 0,
  }));

  return {
    scope,
    days,
    dailyKwh,
    periodKwh: dailyKwh * days,
    dailyCost: calculateCost(dailyKwh, context.electricityRate),
    periodCost: calculateCost(dailyKwh * days, context.electricityRate),
    periodCo2: calculateCO2Emissions(dailyKwh * days, context.co2Factor),
    appliances,
  };
};
