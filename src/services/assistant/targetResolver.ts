/**
 * Works out what a chat message or voice command is about: one appliance (optionally inside a
 * named room), a whole room, a floor, the whole home, several possible matches, or nothing.
 *
 * Rooms and floors are found first (whole words, case-insensitive, longest name wins; "the",
 * plurals and apostrophes are tolerated, so "the kids room" finds "Kid's room"), then the
 * appliance is looked for inside that space. "Everything", "all" or "devices" mean the whole
 * space, and plural device words ("lights", "fans", "ACs") filter the space to those devices.
 * Pure: reads nothing from the store.
 */
import { Appliance, ApplianceCategory, Floor, Room } from '../../types';
import { applianceLabel, roomOf } from '../../utils/spaces';

export interface ResolverSpaces {
  appliances: Appliance[];
  rooms?: Room[];
  floors?: Floor[];
}

export interface ResolveOptions {
  /**
   * The text is only the target phrase of a command ("the bedroom fan", not a whole question).
   * Single words of an appliance name then count ("turn off the conditioner"), singular device
   * words pick a device ("the light"), and words that match nothing stop a room-wide answer, so
   * "the bedroom heater" never means "everything in the bedroom" when there is no heater.
   */
  phrase?: boolean;
}

export type ApplianceTarget = { kind: 'appliance'; appliance: Appliance; room?: Room };
export type RoomCandidate = { kind: 'room'; room: Room; floor?: Floor };
export type TargetCandidate = ApplianceTarget | RoomCandidate;

export type ResolvedTarget =
  | ApplianceTarget
  /** `appliances` are the room's devices, already filtered by `category` when one was named. */
  | { kind: 'room'; room: Room; appliances: Appliance[]; category?: string }
  | { kind: 'floor'; floor: Floor; rooms: Room[]; appliances: Appliance[]; category?: string }
  | { kind: 'home'; appliances: Appliance[]; category?: string }
  | { kind: 'ambiguous'; candidates: TargetCandidate[] }
  | { kind: 'none' };

/** Lowercase words only: apostrophes dropped ("kid's" → "kids"), punctuation and "·" become spaces. */
export const normalizeText = (value: string): string =>
  (value ?? '')
    .toLowerCase()
    .replace(/[’‘`´']/g, '')
    .replace(/[\s.,!?;:"“”()[\]{}<>/\\|·•–—_+*&^%$#@~=-]+/g, ' ')
    .trim();

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Span { start: number; end: number }

/** First whole-word occurrence of `phrase` in `text` (both normalized); a plural/possessive s is allowed. */
const findPhrase = (text: string, phrase: string): Span | null => {
  if (!phrase) return null;
  const match = new RegExp(`(^| )(${escapeRegExp(phrase)}(?:e?s)?)(?= |$)`).exec(text);
  if (!match) return null;
  const start = match.index + match[1].length;
  return { start, end: start + match[2].length };
};

const blank = (text: string, span: Span) =>
  `${text.slice(0, span.start)}${' '.repeat(span.end - span.start)}${text.slice(span.end)}`;

const words = (text: string) => text.split(' ').filter(Boolean);

/** Device groups a plural word can pick out inside a space. `label` is how replies name them. */
interface DeviceGroup {
  label: string;
  singular: string[];
  plural: string[];
  test: (appliance: Appliance) => boolean;
}

const DEVICE_GROUPS: DeviceGroup[] = [
  {
    label: 'lights',
    singular: ['light', 'lamp', 'bulb'],
    plural: ['lights', 'lamps', 'bulbs', 'lighting'],
    test: (a) => a.category === ApplianceCategory.LIGHTING || /light|lamp|bulb/i.test(a.name),
  },
  { label: 'fans', singular: ['fan'], plural: ['fans'], test: (a) => /\bfans?\b/i.test(a.name) },
  {
    label: 'ACs',
    singular: ['ac', 'aircon', 'air conditioner'],
    plural: ['acs', 'aircons', 'air conditioners'],
    test: (a) => /\b(ac|a\/c|aircon)\b|air ?condition/i.test(a.name),
  },
  {
    label: 'heaters',
    singular: ['heater'],
    plural: ['heaters', 'heating'],
    test: (a) => a.category === ApplianceCategory.HEATING || /heater/i.test(a.name),
  },
  { label: 'TVs', singular: ['tv', 'television'], plural: ['tvs', 'televisions'], test: (a) => /\btv\b|television/i.test(a.name) },
];

/** Words that mean "the whole space". */
const WIDE_WORDS = ['everything', 'all', 'every', 'devices', 'appliances', 'things', 'stuff'];

/** Filler words that may surround a target phrase without changing what it means. */
const FILLER = new Set([
  'the', 'a', 'an', 'my', 'our', 'in', 'on', 'at', 'of', 'from', 'inside', 'and', 'please', 'now',
  'right', 'it', 'them', 'there', 'that', 'this', 'those', 'these', 'room', 'floor', 'also', 'too',
  'device', 'appliance', 'everything', 'all', 'every', 'devices', 'appliances', 'things', 'stuff',
]);

/** Exact word match for a word list item that may itself be several words ("air conditioner"). */
const hasWord = (text: string, word: string): Span | null => {
  const match = new RegExp(`(^| )(${escapeRegExp(word)})(?= |$)`).exec(text);
  if (!match) return null;
  const start = match.index + match[1].length;
  return { start, end: start + match[2].length };
};

const findGroup = (text: string, which: 'singular' | 'plural'): { group: DeviceGroup; span: Span } | null => {
  for (const group of DEVICE_GROUPS) {
    for (const word of group[which]) {
      const span = hasWord(text, word);
      if (span) return { group, span };
    }
  }
  return null;
};

interface SpaceHit<T> { item: T; span: Span; length: number }

/** Every room/floor whose full name appears in the text, minus hits inside a longer hit. */
const spaceHits = <T extends { name: string }>(text: string, items: T[]): SpaceHit<T>[] =>
  items
    .map((item) => {
      const name = normalizeText(item.name);
      const span = findPhrase(text, name);
      return span ? { item, span, length: name.length } : null;
    })
    .filter((hit): hit is SpaceHit<T> => hit !== null);

const contains = (outer: Span, inner: Span) => outer.start <= inner.start && inner.end <= outer.end;

const dropContained = <A, B>(hits: SpaceHit<A>[], others: SpaceHit<B>[]): SpaceHit<A>[] =>
  hits.filter((hit) =>
    !hits.some((other) => other !== hit && other.length > hit.length && contains(other.span, hit.span)) &&
    !others.some((other) => other.length > hit.length && contains(other.span, hit.span)));

/** Longest hits first, then earliest. */
const byStrength = <T>(a: SpaceHit<T>, b: SpaceHit<T>) => (b.length - a.length) || (a.span.start - b.span.start);

interface ApplianceScore { appliance: Appliance; score: number; span?: Span }

/**
 * How well each appliance's name matches the text:
 *  3: the full name ("living room tv")
 *  2: the name without its room's name ("Bedroom AC" → "ac")
 *  1: (phrase mode) one significant word of the name ("conditioner")
 */
const scoreAppliances = (text: string, appliances: Appliance[], rooms: Room[], phrase: boolean): ApplianceScore[] =>
  appliances.map((appliance) => {
    const name = normalizeText(appliance.name);
    const full = findPhrase(text, name);
    if (full) return { appliance, score: 3 + name.length / 1000, span: full };
    const room = roomOf(appliance, rooms);
    if (room) {
      const roomName = normalizeText(room.name);
      const bare = name.replace(new RegExp(`(^| )${escapeRegExp(roomName)}( |$)`), ' ').trim();
      const span = bare && bare !== name ? findPhrase(text, bare) : null;
      if (span) return { appliance, score: 2 + bare.length / 1000, span };
    }
    if (phrase) {
      const nameWords = new Set(words(name).filter((word) => word.length >= 2 && !FILLER.has(word)));
      const hit = words(text).find((word) => nameWords.has(word) || nameWords.has(word.replace(/e?s$/, '')));
      if (hit) return { appliance, score: 1 };
    }
    return { appliance, score: 0 };
  });

const best = (scores: ApplianceScore[]): ApplianceScore[] => {
  const top = Math.max(0, ...scores.map((s) => s.score));
  return top > 0 ? scores.filter((s) => s.score === top) : [];
};

const applianceResult = (matches: Appliance[], rooms: Room[]): ResolvedTarget => {
  if (matches.length === 0) return { kind: 'none' };
  const targets: ApplianceTarget[] = matches.map((appliance) => {
    const room = roomOf(appliance, rooms);
    return room ? { kind: 'appliance', appliance, room } : { kind: 'appliance', appliance };
  });
  return targets.length === 1 ? targets[0] : { kind: 'ambiguous', candidates: targets };
};

/** Words of `text` that nothing explains (used in phrase mode only). */
const leftoverWords = (text: string) => words(text).filter((word) => !FILLER.has(word));

/**
 * Resolves what `text` refers to. See the file comment for the rules; `options.phrase` is for
 * the target phrase of a command (the words after "turn off").
 */
export const resolveTarget = (text: string, spaces: ResolverSpaces, options: ResolveOptions = {}): ResolvedTarget => {
  const phrase = Boolean(options.phrase);
  const appliances = spaces.appliances ?? [];
  const rooms = spaces.rooms ?? [];
  const floors = spaces.floors ?? [];
  let rest = normalizeText(text);
  if (!rest) return { kind: 'none' };

  // 1. Room or floor named in the text (longest name wins; a named floor settles same-name rooms)
  const rawRooms = spaceHits(rest, rooms);
  const rawFloors = spaceHits(rest, floors);
  const roomHits = dropContained(rawRooms, rawFloors).sort(byStrength);
  const floorHits = dropContained(rawFloors, rawRooms).sort(byStrength);

  let room: Room | undefined;
  let floor: Floor | undefined;
  if (roomHits.length > 0) {
    const name = normalizeText(roomHits[0].item.name);
    let same = roomHits.filter((hit) => normalizeText(hit.item.name) === name);
    if (same.length > 1 && floorHits.length > 0) {
      const onFloor = same.filter((hit) => floorHits.some((f) => f.item.id === hit.item.floorId));
      if (onFloor.length > 0) same = onFloor;
    }
    if (same.length > 1) {
      return {
        kind: 'ambiguous',
        candidates: same.map((hit) => {
          const roomFloor = floors.find((f) => f.id === hit.item.floorId);
          return roomFloor ? { kind: 'room', room: hit.item, floor: roomFloor } : { kind: 'room', room: hit.item };
        }),
      };
    }
    room = same[0].item;
    rest = blank(rest, same[0].span);
    const floorHit = floorHits.find((f) => f.item.id === room!.floorId);
    if (floorHit) rest = blank(rest, floorHit.span);
  } else if (floorHits.length > 0) {
    floor = floorHits[0].item;
    rest = blank(rest, floorHits[0].span);
  }
  rest = rest.replace(/ +/g, ' ').trim();

  const floorRooms = floor ? rooms.filter((r) => r.floorId === floor!.id) : [];
  const inSpace = room
    ? appliances.filter((a) => a.roomId === room!.id)
    : floor
      ? appliances.filter((a) => Boolean(a.roomId && floorRooms.some((r) => r.id === a.roomId)))
      : appliances;

  // 2. Device words: "everything", plural groups, then appliance names inside the space
  const wide = WIDE_WORDS.some((word) => hasWord(rest, word));
  const plural = findGroup(rest, 'plural');
  const scores = scoreAppliances(rest, inSpace, rooms, phrase);
  const named = best(scores).filter((s) => s.score >= 2);

  // A device named in full beats a group word ("fairy lights" is one device, not all lights),
  // but a plural that names several devices ("the ACs") is the group
  if (named.length > 0 && !wide && !(plural && named.length > 1)) return applianceResult(named.map((s) => s.appliance), rooms);

  if (wide || plural) {
    const category = plural?.group.label;
    const members = plural ? inSpace.filter(plural.group.test) : inSpace;
    if (phrase) {
      let leftover = plural ? blank(rest, plural.span) : rest;
      for (const s of named) if (s.span) leftover = blank(leftover, s.span);
      if (leftoverWords(leftover.trim()).length > 0) return { kind: 'none' };
    }
    if (room) return { kind: 'room', room, appliances: members, ...(category ? { category } : {}) };
    if (floor) return { kind: 'floor', floor, rooms: floorRooms, appliances: members, ...(category ? { category } : {}) };
    return { kind: 'home', appliances: members, ...(category ? { category } : {}) };
  }

  if (phrase) {
    const loose = best(scores);
    if (loose.length > 0) return applianceResult(loose.map((s) => s.appliance), rooms);
    const singular = findGroup(rest, 'singular');
    if (singular) {
      const members = inSpace.filter(singular.group.test);
      if (members.length > 0) return applianceResult(members, rooms);
    }
  }

  if (room || floor) {
    if (phrase && leftoverWords(rest).length > 0) {
      // "the bedroom heater" with no heater in the bedroom: offer devices elsewhere, never the whole room
      const elsewhere = best(scoreAppliances(rest, appliances.filter((a) => !inSpace.includes(a)), rooms, true));
      if (elsewhere.length > 0) {
        const result = applianceResult(elsewhere.map((s) => s.appliance), rooms);
        return result.kind === 'appliance' ? { kind: 'ambiguous', candidates: [result] } : result;
      }
      return { kind: 'none' };
    }
    if (room) return { kind: 'room', room, appliances: inSpace };
    return { kind: 'floor', floor: floor!, rooms: floorRooms, appliances: inSpace };
  }

  return { kind: 'none' };
};

/** Display name of a candidate: "Bedroom · AC" for appliances, "Bedroom (First floor)" for rooms. */
export const candidateLabel = (candidate: TargetCandidate): string => {
  if (candidate.kind === 'room') return candidate.floor ? `${candidate.room.name} (${candidate.floor.name})` : candidate.room.name;
  return applianceLabel(candidate.appliance, candidate.room ? [candidate.room] : []);
};
