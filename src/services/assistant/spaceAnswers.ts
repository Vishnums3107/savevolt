/**
 * Room and floor answers for the Energy Assistant (and the room lines of the Gemini context).
 *
 * Every number comes from the user's own day records through utils/spaces (or, when a period has
 * no days recorded, from the usual-hours profile, which is said out loud), and every number says
 * where it came from: Logged, Plug-measured or Estimate. The meter gap is shown as "Not explained
 * by your devices" and hidden when it is only rounding. Pure: reads nothing from the store.
 */
import { Appliance, AppSettings, Floor, Room, UsageRecord } from '../../types';
import { addDayKey, applianceDailyKwh, dayKey, normalizeRecords, recordsInRange } from '../../utils/analytics';
import {
  applianceDayKwh,
  floorOfRoom,
  liveRoomWatts,
  LIVE_READING_MAX_AGE_MS,
  MAX_SPACE_NAME,
  roomProfile,
  spaceBreakdown,
  SpaceBreakdown,
  SpaceTotals,
} from '../../utils/spaces';
import { basisOf, BASIS_LABELS } from '../../components/BasisPill';

/** Below this the meter gap is rounding of stored totals, not usage. */
const UNEXPLAINED_MIN_KWH = 0.005;

export interface SpaceAnswerContext {
  appliances: Appliance[];
  rooms: Room[];
  floors: Floor[];
  usageRecords: UsageRecord[];
  settings: Pick<AppSettings, 'electricityRate' | 'co2Factor'>;
  currency: string;
  /** yyyy-MM-dd of "today" (defaults to the device date). */
  today?: string;
}

export interface SpacePeriod {
  from: string;
  to: string;
  /** "today", "the last 7 days"... */
  label: string;
  days: number;
}

/** One line, no control characters, at most 40 characters: safe to put in a prompt or a reply. */
export const sanitizeSpaceName = (name: string): string => {
  const cleaned = Array.from(String(name ?? ''))
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f && code !== 0x2028 && code !== 0x2029;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > MAX_SPACE_NAME ? `${cleaned.slice(0, MAX_SPACE_NAME - 1)}…` : cleaned;
};

/** The period a question asks about; the last 30 days when it names none. */
export const periodFromText = (lower: string, today: string): SpacePeriod => {
  if (/\btoday\b/.test(lower)) return { from: today, to: today, label: 'today', days: 1 };
  if (/\byesterday\b/.test(lower)) {
    const day = addDayKey(today, -1);
    return { from: day, to: day, label: 'yesterday', days: 1 };
  }
  if (/\b(week|7 days|seven days)\b/.test(lower)) return { from: addDayKey(today, -6), to: today, label: 'the last 7 days', days: 7 };
  return { from: addDayKey(today, -29), to: today, label: 'the last 30 days', days: 30 };
};

export const kwhText = (kWh: number): string => `${Math.abs(kWh) < 10 ? kWh.toFixed(2) : kWh.toFixed(1)} kWh`;

const money = (currency: string, value: number) => `${currency}${value.toFixed(2)}`;
const pct = (share: number) => `${Math.round(share * 100)}%`;

type BasisParts = Pick<SpaceTotals, 'loggedKwh' | 'plugKwh' | 'estimateKwh' | 'measuredDays' | 'estimateDays' | 'days'>;

/** "Logged", "Estimate", or "Partly estimated (1.20 kWh logged, 0.40 kWh estimated)". */
export const basisText = (totals: BasisParts): string => {
  const basis = basisOf(totals);
  if (basis === 'none') return 'No data';
  const label = basis === 'plug' ? 'Plug-measured' : BASIS_LABELS[basis];
  const parts = [
    totals.loggedKwh > 1e-6 ? `${kwhText(totals.loggedKwh)} logged` : '',
    totals.plugKwh > 1e-6 ? `${kwhText(totals.plugKwh)} plug-measured` : '',
    totals.estimateKwh > 1e-6 ? `${kwhText(totals.estimateKwh)} estimated` : '',
  ].filter(Boolean);
  return parts.length > 1 ? `${label} (${parts.join(', ')})` : label;
};

const todayOf = (ctx: SpaceAnswerContext) => ctx.today ?? dayKey(new Date());

export const breakdownFor = (ctx: SpaceAnswerContext, period: SpacePeriod): SpaceBreakdown =>
  spaceBreakdown(ctx.usageRecords, {
    from: period.from, to: period.to,
    appliances: ctx.appliances, rooms: ctx.rooms, floors: ctx.floors, settings: ctx.settings,
  });

const INFERRED_NOTE = "\n\n_Older days are placed in rooms using today's room layout._";

const unexplainedLine = (bd: SpaceBreakdown, currency: string): string =>
  Math.abs(bd.unexplained.kWh) >= UNEXPLAINED_MIN_KWH
    ? `\n• Not explained by your devices (meter): ${kwhText(bd.unexplained.kWh)} (${money(currency, bd.unexplained.cost)})`
    : '';

const floorSuffix = (room: Room, floors: Floor[]) => {
  const floor = floorOfRoom(room, floors);
  return floor ? ` (${sanitizeSpaceName(floor.name)})` : '';
};

/** Usage of devices picked by id over a period, from the day records (used for "the kitchen lights"). */
const applianceTotals = (ctx: SpaceAnswerContext, period: SpacePeriod, ids: Set<string>) => {
  const totals = { kWh: 0, cost: 0, loggedKwh: 0, plugKwh: 0, estimateKwh: 0, measuredDays: 0, estimateDays: 0, days: 0 };
  for (const record of recordsInRange(normalizeRecords(ctx.usageRecords), period.from, period.to)) {
    const rows = applianceDayKwh(record, ctx.appliances).filter((row) => ids.has(row.applianceId));
    if (rows.length === 0) continue;
    const rate = record.totalConsumption > 0 && record.totalCost > 0 ? record.totalCost / record.totalConsumption : ctx.settings.electricityRate;
    for (const row of rows) {
      totals.kWh += row.kWh;
      totals.cost += row.kWh * rate;
      if (row.basis === 'plug') totals.plugKwh += row.kWh;
      else if (row.basis === 'logged') totals.loggedKwh += row.kWh;
      else totals.estimateKwh += row.kWh;
    }
    totals.days += 1;
    if (rows.every((row) => row.basis !== 'estimate')) totals.measuredDays += 1; else totals.estimateDays += 1;
  }
  return totals;
};

export type SpaceSubject =
  | { kind: 'room'; room: Room; appliances: Appliance[]; category?: string }
  | { kind: 'floor'; floor: Floor; rooms: Room[]; appliances: Appliance[]; category?: string };

const subjectName = (subject: SpaceSubject) =>
  sanitizeSpaceName(subject.kind === 'room' ? subject.room.name : subject.floor.name);

/** "How much does the kitchen use [today / this week / this month]". */
export const describeSpaceUsage = (subject: SpaceSubject, ctx: SpaceAnswerContext, period: SpacePeriod): string => {
  const name = subjectName(subject);
  const { currency } = ctx;

  if (subject.category) {
    const what = `${name} ${subject.category}`;
    if (subject.appliances.length === 0) return `There are no ${subject.category} in **${name}** yet.`;
    const totals = applianceTotals(ctx, period, new Set(subject.appliances.map((a) => a.id)));
    if (totals.days === 0) {
      const daily = subject.appliances.reduce((sum, a) => sum + (a.isActive ? applianceDailyKwh(a) : 0), 0);
      return `No days are recorded for ${period.label} yet. From their usual hours, the **${what}** would use about **${kwhText(daily * period.days)}** (${money(currency, daily * period.days * ctx.settings.electricityRate)}) over ${period.label}.\n• Basis: Estimate (usual hours)`;
    }
    return `💡 The **${what}** used **${kwhText(totals.kWh)}** over ${period.label} (${money(currency, totals.cost)}).\n• Basis: ${basisText(totals)}\n• Days with data: ${totals.days}`;
  }

  const bd = breakdownFor(ctx, period);
  if (bd.home.days === 0) {
    const profile = roomProfile(ctx.appliances, ctx.rooms, ctx.floors, ctx.settings);
    const row = subject.kind === 'room'
      ? profile.rooms.find((r) => r.id === subject.room.id)
      : profile.floors.find((f) => f.id === subject.floor.id);
    const daily = row?.dailyKwh ?? 0;
    return `No days are recorded for ${period.label} yet. From usual hours, **${name}** would use about **${kwhText(daily * period.days)}** (${money(currency, daily * period.days * ctx.settings.electricityRate)}) over ${period.label}${row && row.share > 0 ? ` — ${pct(row.share)} of your home's profile` : ''}.\n• Basis: Estimate (usual hours)\n\nLog a day in the Track tab to see real numbers for this room.`;
  }

  const row = subject.kind === 'room'
    ? bd.rooms.find((r) => r.id === subject.room.id)
    : bd.floors.find((f) => f.id === subject.floor.id);
  if (!row) return `I couldn't find **${name}** any more. It may have been removed.`;

  const lines = [
    `🏠 **${name}** used **${kwhText(row.kWh)}** over ${period.label} (${money(currency, row.cost)}).`,
    `• Basis: ${basisText(row)}`,
    `• Share of your home: ${pct(row.share)} of ${kwhText(bd.home.kWh)}`,
    `• Days with data: ${row.days}${row.measuredDays > 0 ? ` (${row.measuredDays} fully logged or measured)` : ''}`,
  ];
  if (subject.kind === 'floor' && 'rooms' in row) {
    const roomLines = row.rooms
      .filter((r) => r.days > 0 || r.kWh > 0)
      .map((r) => `   – ${sanitizeSpaceName(r.name)}: ${kwhText(r.kWh)} · ${basisText(r)}`);
    if (roomLines.length > 0) lines.push('', '**Rooms on this floor:**', ...roomLines);
  }
  return `${lines.join('\n')}${row.inferred ? INFERRED_NOTE : ''}`;
};

/** "Which room uses the most" (or least; floors when asked about floors). */
export const describeRanking = (
  ctx: SpaceAnswerContext, period: SpacePeriod, of: 'room' | 'floor', order: 'most' | 'least',
): string => {
  const { currency } = ctx;
  const bd = breakdownFor(ctx, period);
  const flip = <T extends { kWh: number }>(rows: T[]) =>
    [...rows].sort((a, b) => (order === 'most' ? b.kWh - a.kWh : a.kWh - b.kWh));

  if (bd.home.days === 0) {
    const profile = roomProfile(ctx.appliances, ctx.rooms, ctx.floors, ctx.settings);
    const rows = flip((of === 'floor' ? profile.floors : profile.rooms).map((r) => ({ ...r, kWh: r.monthlyKwh })));
    if (rows.length === 0) return of === 'floor' ? "You haven't added any floors yet." : "You haven't added any rooms yet.";
    const list = rows.slice(0, 6).map((r, i) => `${i + 1}. **${sanitizeSpaceName(r.name)}**: ${kwhText(r.monthlyKwh)}/mo (${money(currency, r.monthlyCost)}) — ${pct(r.share)}`);
    return `📊 **${of === 'floor' ? 'Floors' : 'Rooms'} by usual use** (no days recorded for ${period.label}, so this is an estimate from usual hours):\n\n${list.join('\n')}\n\nBasis: Estimate`;
  }

  const rows = flip(of === 'floor' ? bd.floors : bd.rooms);
  if (rows.length === 0) return of === 'floor' ? "You haven't added any floors yet." : "You haven't added any rooms yet.";
  const list = rows.slice(0, 6).map((r, i) => {
    const room = of === 'room' ? ctx.rooms.find((x) => x.id === r.id) : undefined;
    return `${i + 1}. **${sanitizeSpaceName(r.name)}**${room ? floorSuffix(room, ctx.floors) : ''}: ${kwhText(r.kWh)} (${money(currency, r.cost)}) — ${pct(r.share)} · ${basisText(r)}`;
  });
  const extras = [
    bd.unassigned && bd.unassigned.kWh > 0 ? `\n• Devices without a room: ${kwhText(bd.unassigned.kWh)} · ${basisText(bd.unassigned)}` : '',
    bd.removed && bd.removed.kWh > 0 ? `\n• Removed room: ${kwhText(bd.removed.kWh)}` : '',
    unexplainedLine(bd, currency),
  ].join('');
  const top = rows[0];
  const headline = order === 'most'
    ? `**${sanitizeSpaceName(top.name)}** uses the most: ${kwhText(top.kWh)} over ${period.label}.`
    : `**${sanitizeSpaceName(top.name)}** uses the least: ${kwhText(top.kWh)} over ${period.label}.`;
  const inferred = rows.some((r) => r.inferred);
  return `📊 ${headline}\n\n${list.join('\n')}${extras}${inferred ? INFERRED_NOTE : ''}`;
};

/** Whole home split by floor and room ("usage by room", "floor breakdown"). */
export const describeRollup = (ctx: SpaceAnswerContext, period: SpacePeriod): string => {
  const { currency } = ctx;
  const bd = breakdownFor(ctx, period);
  if (bd.home.days === 0) return describeRanking(ctx, period, ctx.floors.length > 0 ? 'floor' : 'room', 'most');

  const roomLine = (r: SpaceBreakdown['rooms'][number], indent: string) =>
    `${indent}${sanitizeSpaceName(r.name)}: ${kwhText(r.kWh)} — ${pct(r.share)} · ${basisText(r)}`;
  const lines: string[] = [];
  if (bd.floors.length > 0) {
    for (const floor of bd.floors) {
      lines.push(`**${sanitizeSpaceName(floor.name)}**: ${kwhText(floor.kWh)} — ${pct(floor.share)} · ${basisText(floor)}`);
      floor.rooms.forEach((r) => lines.push(roomLine(r, '   – ')));
    }
  } else {
    bd.rooms.forEach((r) => lines.push(roomLine(r, '• ')));
  }
  if (bd.unassigned && (bd.unassigned.kWh > 0 || bd.unassigned.days > 0)) {
    lines.push(`• Devices without a room: ${kwhText(bd.unassigned.kWh)} — ${pct(bd.unassigned.share)} · ${basisText(bd.unassigned)}`);
  }
  if (bd.removed) lines.push(`• Removed room: ${kwhText(bd.removed.kWh)}`);
  const inferred = bd.home.inferred;
  return `🏠 **Whole home**: ${kwhText(bd.home.kWh)} over ${period.label} (${money(currency, bd.home.cost)}) · ${basisText(bd.home)}\n\n${lines.join('\n')}${unexplainedLine(bd, currency)}${inferred ? INFERRED_NOTE : ''}`;
};

/** "What is on in the bedroom": live draw from fresh plug readings, rated watts for the rest. */
export const describeLive = (subject: SpaceSubject, now: number = Date.now()): string => {
  const name = subjectName(subject);
  const roomIds = subject.kind === 'room' ? [subject.room.id] : subject.rooms.map((r) => r.id);
  const members = subject.appliances;
  if (members.length === 0) return `**${name}** has no devices yet. Add one from the Rooms screen or say “move the fan to ${name}”.`;

  const live = roomIds
    .map((id) => liveRoomWatts(members, id, now))
    .reduce((sum, w) => ({
      watts: sum.watts + w.watts, measured: sum.measured + w.measured,
      measuredWatts: sum.measuredWatts + w.measuredWatts, estimateWatts: sum.estimateWatts + w.estimateWatts,
    }), { watts: 0, measured: 0, measuredWatts: 0, estimateWatts: 0 });

  const fresh = (a: Appliance) => {
    const at = a.measuredAt ? Date.parse(a.measuredAt) : NaN;
    return typeof a.measuredWatts === 'number' && Number.isFinite(a.measuredWatts) && Number.isFinite(at) && now - at <= LIVE_READING_MAX_AGE_MS;
  };
  const running = members.filter((a) => fresh(a) || a.isActive);
  const off = members.length - running.length;
  if (running.length === 0) return `Everything in **${name}** is switched off (${members.length} device${members.length === 1 ? '' : 's'}).`;

  const list = running.map((a) => (fresh(a)
    ? `• ${sanitizeSpaceName(a.name)}: ${Math.round(a.measuredWatts!).toLocaleString()} W (plug-measured)`
    : `• ${sanitizeSpaceName(a.name)}: ${Math.round(a.powerRating * (a.quantity || 1)).toLocaleString()} W rated (estimate)`));
  const split = live.measured > 0 && live.estimateWatts > 0
    ? ` — ${Math.round(live.measuredWatts).toLocaleString()} W plug-measured, ${Math.round(live.estimateWatts).toLocaleString()} W estimated`
    : live.measured > 0 ? ' (plug-measured)' : ' (estimate from rated watts)';
  return `🔌 **On in ${name}:** ${running.length} of ${members.length} device${members.length === 1 ? '' : 's'}, about **${Math.round(live.watts).toLocaleString()} W**${split}.\n\n${list.join('\n')}${off > 0 ? `\n\n${off} switched off.` : ''}`;
};

/**
 * Room lines for the Gemini prompt: floors, rooms (30-day kWh + basis), devices without a room
 * and the meter gap. Empty when the home has no rooms.
 */
export const spaceContextLines = (ctx: SpaceAnswerContext): string[] => {
  if (ctx.rooms.length === 0) return [];
  const today = todayOf(ctx);
  const period = periodFromText('', today);
  const bd = breakdownFor(ctx, period);
  const lines: string[] = [];
  if (bd.home.days === 0) {
    const profile = roomProfile(ctx.appliances, ctx.rooms, ctx.floors, ctx.settings);
    lines.push('- Rooms (no days recorded in the last 30 days; usual-hours estimate per month):');
    for (const r of profile.rooms) {
      const room = ctx.rooms.find((x) => x.id === r.id)!;
      lines.push(`  • ${sanitizeSpaceName(r.name)}${floorSuffix(room, ctx.floors)}: ${kwhText(r.monthlyKwh)}/mo, ${r.applianceCount} devices [Estimate]`);
    }
    return lines;
  }
  lines.push(`- Rooms, last 30 days (whole home ${kwhText(bd.home.kWh)}, basis ${basisText(bd.home)}):`);
  if (bd.floors.length > 0) {
    for (const floor of bd.floors) {
      lines.push(`  • Floor ${sanitizeSpaceName(floor.name)}: ${kwhText(floor.kWh)} [${basisText(floor)}]`);
      for (const r of floor.rooms) lines.push(`    – ${sanitizeSpaceName(r.name)}: ${kwhText(r.kWh)} (${pct(r.share)}) [${basisText(r)}]`);
    }
  } else {
    for (const r of bd.rooms) lines.push(`  • ${sanitizeSpaceName(r.name)}: ${kwhText(r.kWh)} (${pct(r.share)}) [${basisText(r)}]`);
  }
  if (bd.unassigned && bd.unassigned.kWh > 0) lines.push(`  • Devices without a room: ${kwhText(bd.unassigned.kWh)} [${basisText(bd.unassigned)}]`);
  if (Math.abs(bd.unexplained.kWh) >= UNEXPLAINED_MIN_KWH) lines.push(`  • Not explained by devices (meter): ${kwhText(bd.unexplained.kWh)}`);
  return lines;
};
