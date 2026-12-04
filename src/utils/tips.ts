import { Appliance, EnergyTip, ApplianceCategory, EnergyConsumption, Room } from '../types';
import { applianceDailyKwh } from './analytics';
import { applianceLabel, roomOf } from './spaces';

/**
 * Personal tips built from the user's own appliances. Every tip has a stable id
 * (`rule:applianceId`), so marking it done or dismissing it survives refreshes, and its saving
 * is a share of the kWh that appliance actually uses, not a fixed number.
 * With rooms, appliance tips name the room ("Bedroom · AC") and carry applianceId/roomId. Ids
 * never include the room, so done/dismissed state survives moving a device to another room.
 */

const monthlyKwh = (appliance: Appliance) => (appliance.isActive ? applianceDailyKwh(appliance) * 30 : 0);

const nameHas = (appliance: Appliance, pattern: RegExp) => pattern.test(appliance.name.toLowerCase());

const STANDBY_CATEGORIES = [ApplianceCategory.ENTERTAINMENT, ApplianceCategory.OFFICE];

// Typical standby draw is ~2 W per device for the hours it is "off"
const standbyMonthlyKwh = (devices: Appliance[]) =>
  devices.reduce((sum, a) => sum + (2 * a.quantity * Math.max(24 - a.hoursPerDay, 0) * 30) / 1000, 0);

const listNames = (names: string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ' and more' : ''}`;

/** applianceId, plus roomId when the appliance sits in a room that still exists. */
const targetOf = (appliance: Appliance, rooms: Room[]): Pick<EnergyTip, 'applianceId' | 'roomId'> => {
  const room = roomOf(appliance, rooms);
  return room ? { applianceId: appliance.id, roomId: room.id } : { applianceId: appliance.id };
};

// A room has to carry more than this share of the profile to get a "start here" tip
const TOP_ROOM_SHARE = 0.35;

const categoryMonthly = (appliances: Appliance[], category: ApplianceCategory) =>
  appliances.filter((a) => a.category === category).reduce((sum, a) => sum + monthlyKwh(a), 0);

export const generateEnergyTips = (
  appliances: Appliance[],
  consumptions: EnergyConsumption[],
  rooms: Room[] = [],
): EnergyTip[] => {
  const tips: EnergyTip[] = [];
  const active = appliances.filter((a) => a.isActive);
  const sorted = [...consumptions].filter((c) => c.dailyConsumption > 0)
    .sort((a, b) => b.dailyConsumption - a.dailyConsumption);
  const totalMonthly = active.reduce((sum, a) => sum + monthlyKwh(a), 0);

  // Top three consumers get a tip tailored to what they are
  sorted.slice(0, 3).forEach((consumption) => {
    const appliance = appliances.find((a) => a.id === consumption.applianceId);
    if (!appliance) return;
    const monthly = consumption.monthlyConsumption;
    const id = (rule: string) => `tip:${rule}:${appliance.id}`;
    // The bare name when the appliance has no room, so homes without rooms read as before
    const name = applianceLabel(appliance, rooms);
    const target = targetOf(appliance, rooms);

    switch (appliance.category) {
      case ApplianceCategory.COOLING:
        if (appliance.powerRating >= 800) {
          tips.push({
            id: id('ac-setpoint'),
            title: `Set ${name} to 25°C`,
            description: `${name} uses about ${monthly.toFixed(0)} kWh a month. Each degree warmer cuts cooling energy by roughly 6%; going from 22°C to 25°C and using the sleep timer saves about 18%.`,
            category: ApplianceCategory.COOLING,
            potentialSavings: monthly * 0.18,
            priority: 'high',
            isPersonalized: true,
            ...target,
          });
        } else {
          tips.push({
            id: id('fan-off'),
            title: `Switch ${name} off in empty rooms`,
            description: `Fans cool people, not rooms. Turning ${name} off when nobody is there trims about 20% of its ${monthly.toFixed(1)} kWh a month.`,
            category: ApplianceCategory.COOLING,
            potentialSavings: monthly * 0.2,
            priority: 'medium',
            isPersonalized: true,
            ...target,
          });
        }
        break;

      case ApplianceCategory.LIGHTING:
        if (appliance.powerRating > 15) {
          const ledWatts = Math.max(Math.round(appliance.powerRating * 0.15), 5);
          tips.push({
            id: id('led-swap'),
            title: `Swap ${name} for LEDs`,
            description: `A ${ledWatts} W LED gives the same light as your ${appliance.powerRating} W bulb${appliance.quantity > 1 ? 's' : ''}, cutting ${name}'s energy by about ${Math.round((1 - ledWatts / appliance.powerRating) * 100)}%.`,
            category: ApplianceCategory.LIGHTING,
            potentialSavings: monthly * (1 - ledWatts / appliance.powerRating),
            priority: 'high',
            isPersonalized: true,
            ...target,
          });
        } else {
          tips.push({
            id: id('lights-daylight'),
            title: `Use daylight instead of ${name}`,
            description: `You already use efficient bulbs. Opening blinds and switching ${name} off for one daylight hour saves ${((appliance.powerRating * appliance.quantity * 30) / 1000).toFixed(1)} kWh a month.`,
            category: ApplianceCategory.LIGHTING,
            potentialSavings: (appliance.powerRating * appliance.quantity * 30) / 1000,
            priority: 'low',
            isPersonalized: true,
            ...target,
          });
        }
        break;

      case ApplianceCategory.HEATING:
        tips.push({
          id: id(nameHas(appliance, /water|geyser|boiler/) ? 'heater-temp' : 'heating-schedule'),
          title: nameHas(appliance, /water|geyser|boiler/)
            ? `Lower ${name} to 50°C`
            : `Put ${name} on a schedule`,
          description: nameHas(appliance, /water|geyser|boiler/)
            ? `Water heated to 60°C+ loses heat all day. Setting ${name} to 50°C and switching it on 30 minutes before use saves about 20% of ${monthly.toFixed(0)} kWh.`
            : `Heat only the hours you are home: a timer on ${name} typically saves 20% of ${monthly.toFixed(0)} kWh a month.`,
          category: ApplianceCategory.HEATING,
          potentialSavings: monthly * 0.2,
          priority: 'high',
          isPersonalized: true,
          ...target,
        });
        break;

      case ApplianceCategory.KITCHEN:
        if (nameHas(appliance, /fridge|refrigerator|freezer/)) {
          tips.push({
            id: id('fridge-care'),
            title: `Tune up ${name}`,
            description: 'Clean the rear coils, check the door seal with a sheet of paper, and keep it at 4°C (freezer −18°C). Together that recovers around 10% of its energy.',
            category: ApplianceCategory.KITCHEN,
            potentialSavings: monthly * 0.1,
            priority: 'medium',
            isPersonalized: true,
            ...target,
          });
        } else {
          tips.push({
            id: id('kitchen-lids'),
            title: `Cook smarter with ${name}`,
            description: `Lids on pans, batch cooking and the microwave for reheating use far less energy than an oven. Aim for 15% less ${name} time.`,
            category: ApplianceCategory.KITCHEN,
            potentialSavings: monthly * 0.15,
            priority: 'medium',
            isPersonalized: true,
            ...target,
          });
        }
        break;

      case ApplianceCategory.LAUNDRY:
        tips.push({
          id: id('cold-wash'),
          title: `Wash cold with ${name}`,
          description: 'About 90% of a washer\'s energy heats water. Washing at 30°C and running full loads cuts its energy by around 40%.',
          category: ApplianceCategory.LAUNDRY,
          potentialSavings: monthly * 0.4,
          priority: 'medium',
          isPersonalized: true,
          ...target,
        });
        break;

      case ApplianceCategory.ENTERTAINMENT:
        tips.push({
          id: id('screen-eco'),
          title: `Turn on eco mode for ${name}`,
          description: 'Eco picture mode and lower brightness use 20–30% less power, and a sleep timer stops it running to an empty room.',
          category: ApplianceCategory.ENTERTAINMENT,
          potentialSavings: monthly * 0.25,
          priority: 'medium',
          isPersonalized: true,
          ...target,
        });
        break;

      case ApplianceCategory.OFFICE:
        tips.push({
          id: id('sleep-settings'),
          title: `Let ${name} sleep`,
          description: 'Set sleep after 10 idle minutes and switch the power strip off at night. Idle computers and monitors waste about 15% of their use.',
          category: ApplianceCategory.OFFICE,
          potentialSavings: monthly * 0.15,
          priority: 'low',
          isPersonalized: true,
          ...target,
        });
        break;

      default:
        break;
    }
  });

  // Long-running devices that are not meant to run all day
  active.forEach((appliance) => {
    if (appliance.hoursPerDay > 12 && appliance.hoursPerDay < 24 && appliance.category !== ApplianceCategory.KITCHEN) {
      const cut = Math.min(3, appliance.hoursPerDay - 10);
      const name = applianceLabel(appliance, rooms);
      tips.push({
        id: `tip:long-hours:${appliance.id}`,
        title: `Run ${name} ${cut} h less`,
        description: `${name} runs ${appliance.hoursPerDay} hours a day. Cutting ${cut} hours saves ${((appliance.powerRating * appliance.quantity * cut * 30) / 1000).toFixed(1)} kWh a month.`,
        category: appliance.category,
        potentialSavings: (appliance.powerRating * appliance.quantity * cut * 30) / 1000,
        priority: 'high',
        isPersonalized: true,
        ...targetOf(appliance, rooms),
      });
    }
  });

  // Standby: plugged-in electronics left on for many hours. One strip only switches what is
  // plugged into it, so a room with two or more such devices gets its own strip tip; the rest
  // (and every device in a home without rooms) share the home-wide tip.
  let standby = active.filter((a) => STANDBY_CATEGORIES.includes(a.category));
  rooms.forEach((room) => {
    const inRoom = standby.filter((a) => a.roomId === room.id);
    if (inRoom.length < 2) return;
    const kWh = standbyMonthlyKwh(inRoom);
    if (kWh < 0.5) return;
    standby = standby.filter((a) => a.roomId !== room.id);
    tips.push({
      id: `room-standby-${room.id}`,
      title: `One switched strip for ${room.name}`,
      description: `${listNames(inRoom.map((a) => a.name))} in ${room.name} draw a little power even when "off". Plugging them into one switched strip and turning it off at night saves about ${kWh.toFixed(1)} kWh a month (estimate from your usual hours).`,
      category: 'General',
      potentialSavings: kWh,
      priority: 'low',
      isPersonalized: true,
      roomId: room.id,
    });
  });
  if (standby.length > 0) {
    const kWh = standbyMonthlyKwh(standby);
    if (kWh >= 0.5) {
      tips.push({
        id: 'tip:standby-strip',
        title: 'Cut standby power with a switched strip',
        description: `${listNames(standby.map((a) => applianceLabel(a, rooms)))} draw a little power even when "off". A switched power strip saves about ${kWh.toFixed(1)} kWh a month.`,
        category: 'General',
        potentialSavings: kWh,
        priority: 'low',
        isPersonalized: true,
      });
    }
  }

  // The room that dominates the profile is where effort pays most. Needs at least two places
  // with use (rooms or unassigned devices), otherwise "100% of your home" says nothing.
  if (rooms.length > 0 && totalMonthly > 0) {
    const roomUse = rooms.map((room) => {
      const members = active.filter((a) => a.roomId === room.id);
      return { room, members, monthly: members.reduce((sum, a) => sum + monthlyKwh(a), 0) };
    });
    const roomIds = new Set(rooms.map((room) => room.id));
    const looseMonthly = active.filter((a) => !a.roomId || !roomIds.has(a.roomId)).reduce((sum, a) => sum + monthlyKwh(a), 0);
    const places = roomUse.filter((entry) => entry.monthly > 0).length + (looseMonthly > 0 ? 1 : 0);
    const top = [...roomUse].sort((a, b) => b.monthly - a.monthly)[0];
    const share = top ? top.monthly / totalMonthly : 0;
    if (top && places >= 2 && share > TOP_ROOM_SHARE) {
      const biggest = [...top.members].sort((a, b) => monthlyKwh(b) - monthlyKwh(a)).slice(0, 2).map((a) => a.name);
      tips.push({
        id: `room-top-${top.room.id}`,
        title: `Start with ${top.room.name}: ${Math.round(share * 100)}% of your use`,
        description: `By your usual hours, ${top.room.name} uses about ${top.monthly.toFixed(0)} kWh a month (estimate), mostly ${biggest.join(' and ')}. Trimming that room's use by 10% saves about ${(top.monthly * 0.1).toFixed(1)} kWh a month.`,
        category: 'General',
        potentialSavings: top.monthly * 0.1,
        priority: share >= 0.5 ? 'high' : 'medium',
        isPersonalized: true,
        roomId: top.room.id,
      });
    }
  }

  // A general habit tip sized to the home
  if (totalMonthly > 0) {
    tips.push({
      id: 'tip:switch-off-habit',
      title: 'Make “last one out, lights off” a habit',
      description: `Switching off what nobody is using typically trims 5% of a home's electricity. For you that is about ${(totalMonthly * 0.05).toFixed(1)} kWh a month.`,
      category: 'General',
      potentialSavings: totalMonthly * 0.05,
      priority: 'medium',
      isPersonalized: false,
    });
  }

  return tips;
};

/**
 * Weather tips, only for appliance types the home actually has, sized to that category's use.
 */
export const getWeatherBasedTips = (
  temperature: number,
  season: string,
  humidity: number,
  appliances: Appliance[] = [],
): EnergyTip[] => {
  const tips: EnergyTip[] = [];
  const cooling = categoryMonthly(appliances, ApplianceCategory.COOLING);
  const heating = categoryMonthly(appliances, ApplianceCategory.HEATING);
  const laundry = categoryMonthly(appliances, ApplianceCategory.LAUNDRY);
  const hasCooling = appliances.some((a) => a.category === ApplianceCategory.COOLING);
  const hasHeating = appliances.some((a) => a.category === ApplianceCategory.HEATING);

  if (temperature >= 30 && hasCooling) {
    tips.push({
      id: 'weather:heat-wave',
      title: `It's ${Math.round(temperature)}°C: pre-cool, then coast`,
      description: 'Cool the house in the morning, close blinds on sunny windows by noon, and let the AC hold 25–26°C. Blocking sun alone cuts cooling load by up to 20%.',
      category: ApplianceCategory.COOLING,
      potentialSavings: cooling * 0.2,
      priority: 'high',
      isPersonalized: true,
    });
  } else if (temperature >= 18 && temperature <= 25 && humidity < 70 && hasCooling) {
    tips.push({
      id: 'weather:mild-ventilate',
      title: `Mild ${Math.round(temperature)}°C outside: open the windows`,
      description: 'Today you can skip the AC entirely. Cross-ventilate in the morning and evening and keep fans for still afternoons.',
      category: ApplianceCategory.COOLING,
      potentialSavings: cooling / 30,
      priority: 'medium',
      isPersonalized: true,
    });
  }

  if (humidity > 75 && temperature >= 24 && hasCooling) {
    tips.push({
      id: 'weather:humid-dry-mode',
      title: `${Math.round(humidity)}% humidity: use Dry mode`,
      description: 'Humid air feels hotter than it is. Dry/dehumidify mode keeps you comfortable at a higher set point and uses about 30% less power than Cool.',
      category: ApplianceCategory.COOLING,
      potentialSavings: (cooling * 0.3) / 4,
      priority: 'medium',
      isPersonalized: true,
    });
  }

  if (temperature <= 12 && hasHeating) {
    tips.push({
      id: 'weather:cold-snap',
      title: `${Math.round(temperature)}°C outside: keep the heat in`,
      description: 'Close curtains at dusk, block draughts under doors, and set heating to 19–20°C. Each degree lower saves around 7% of heating energy.',
      category: ApplianceCategory.HEATING,
      potentialSavings: heating * 0.14,
      priority: 'high',
      isPersonalized: true,
    });
  }

  if (laundry > 0 && humidity < 60 && temperature >= 15 && season !== 'winter') {
    tips.push({
      id: 'weather:line-dry',
      title: 'Good drying weather today',
      description: `It's ${Math.round(temperature)}°C with ${Math.round(humidity)}% humidity. Hang laundry outside instead of using a dryer.`,
      category: ApplianceCategory.LAUNDRY,
      potentialSavings: laundry * 0.1,
      priority: 'low',
      isPersonalized: true,
    });
  }

  return tips;
};
