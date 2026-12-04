import { Appliance, ApplianceCategory, AppSettings, Floor, Room, UsageRecord } from '../../types';
import { subDays } from 'date-fns';
import { buildDayRecord, dayKey } from '../../utils/analytics';
import { deriveRoomCopies } from '../../utils/spaces';

const DEMO_FLOORS: Omit<Floor, 'createdAt'>[] = [
  { id: 'floor-demo-ground', name: 'Ground floor', order: 0 },
  { id: 'floor-demo-first', name: 'First floor', order: 1 },
];

const DEMO_ROOMS: Room[] = [
  { id: 'room-demo-living', name: 'Living Room', appliances: [], position: { x: 0, y: 0 }, floorId: 'floor-demo-ground', icon: 'sofa', order: 0 },
  { id: 'room-demo-kitchen', name: 'Kitchen', appliances: [], position: { x: 0, y: 1 }, floorId: 'floor-demo-ground', icon: 'fridge', order: 1 },
  { id: 'room-demo-utility', name: 'Utility', appliances: [], position: { x: 1, y: 1 }, floorId: 'floor-demo-ground', icon: 'washing-machine', order: 2 },
  { id: 'room-demo-bedroom', name: 'Bedroom', appliances: [], position: { x: 1, y: 0 }, floorId: 'floor-demo-first', icon: 'bed', order: 3 },
  { id: 'room-demo-office', name: 'Office', appliances: [], position: { x: 0, y: 2 }, floorId: 'floor-demo-first', icon: 'desk', order: 4 },
];

const DEMO_APPLIANCES: Omit<Appliance, 'createdAt'>[] = [
  { id: 'appliance-demo-1', name: 'Smart TV', category: ApplianceCategory.ENTERTAINMENT, powerRating: 150, hoursPerDay: 4, quantity: 1, isActive: true, roomId: 'room-demo-living' },
  { id: 'appliance-demo-2', name: 'Refrigerator', category: ApplianceCategory.KITCHEN, powerRating: 120, hoursPerDay: 24, quantity: 1, isActive: true, roomId: 'room-demo-kitchen' },
  { id: 'appliance-demo-3', name: 'Air Conditioner', category: ApplianceCategory.COOLING, powerRating: 1200, hoursPerDay: 6, quantity: 1, isActive: true, roomId: 'room-demo-bedroom' },
  { id: 'appliance-demo-4', name: 'Washing Machine', category: ApplianceCategory.LAUNDRY, powerRating: 500, hoursPerDay: 1, quantity: 1, isActive: false, roomId: 'room-demo-utility' },
  { id: 'appliance-demo-5', name: 'LED Ceiling Lights', category: ApplianceCategory.LIGHTING, powerRating: 9, hoursPerDay: 5, quantity: 8, isActive: true, roomId: 'room-demo-living' },
  { id: 'appliance-demo-6', name: 'Work Laptop', category: ApplianceCategory.OFFICE, powerRating: 65, hoursPerDay: 7, quantity: 1, isActive: true, roomId: 'room-demo-office' },
  { id: 'appliance-demo-7', name: 'Water Heater', category: ApplianceCategory.HEATING, powerRating: 2000, hoursPerDay: 1, quantity: 1, isActive: true, roomId: 'room-demo-utility' },
  { id: 'appliance-demo-8', name: 'Microwave', category: ApplianceCategory.KITCHEN, powerRating: 1100, hoursPerDay: 0.3, quantity: 1, isActive: true, roomId: 'room-demo-kitchen' },
];

/** How much each day type tends to differ from the usual hours (weekends: more TV and AC). */
const dayFactor = (category: ApplianceCategory, weekday: number) => {
  const weekend = weekday === 0 || weekday === 6;
  if (!weekend) return category === ApplianceCategory.OFFICE ? 1 : 0.95;
  if (category === ApplianceCategory.OFFICE) return 0.2;
  if (category === ApplianceCategory.ENTERTAINMENT || category === ApplianceCategory.COOLING) return 1.25;
  return 1.05;
};

/**
 * Fixed pseudo-random value in [0, 1) for a (day, appliance) pair, so the sample home looks the
 * same every time it is loaded (and in tests) while still varying from day to day.
 */
const variation = (day: number, applianceIndex: number) => {
  let h = Math.imul(day + 1, 0x9e3779b1) ^ Math.imul(applianceIndex + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/**
 * Sample home for exploring the app: two floors, five rooms, eight appliances and three weeks of
 * day logs with natural day-to-day variation (each appliance's hours move independently,
 * weekends differ). Deterministic for a given day. Everything is labelled as demo data in the UI
 * and can be edited or removed like real data.
 */
export const generateDemoData = (
  settings: Pick<AppSettings, 'electricityRate' | 'co2Factor'> = { electricityRate: 0.12, co2Factor: 0.92 },
): { appliances: Appliance[]; usageRecords: UsageRecord[]; rooms: Room[]; floors: Floor[] } => {
  const createdAt = subDays(new Date(), 22).toISOString();
  const appliances: Appliance[] = DEMO_APPLIANCES.map((a) => ({ ...a, createdAt }));

  const usageRecords: UsageRecord[] = [];
  for (let i = 21; i >= 1; i--) {
    const date = subDays(new Date(), i);
    const weekday = date.getDay();
    // The household gets a little better over the three weeks
    const learning = 1 - (21 - i) * 0.008;
    const hours: Record<string, number> = {};
    appliances.forEach((appliance, index) => {
      if (appliance.hoursPerDay >= 24) { hours[appliance.id] = 24; return; }
      const usual = appliance.isActive ? appliance.hoursPerDay : (weekday === 6 ? 1.5 : 0);
      const noise = 1 + (variation(i, index) * 0.5 - 0.25); // ±25 %
      hours[appliance.id] = Math.round(Math.min(usual * dayFactor(appliance.category, weekday) * noise * learning, 24) * 4) / 4;
    });
    usageRecords.push(buildDayRecord({
      id: `record-demo-${i}`,
      date: dayKey(date),
      appliances,
      hours,
      settings,
      source: 'logged',
    }));
  }

  const rooms = deriveRoomCopies(appliances, DEMO_ROOMS.map((room) => ({ ...room, createdAt })));
  const floors: Floor[] = DEMO_FLOORS.map((floor) => ({ ...floor, createdAt }));

  return { appliances, usageRecords, rooms, floors };
};
