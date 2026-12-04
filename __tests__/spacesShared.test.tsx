/**
 * Shared Spaces components (RoomPicker, ScopePicker, BasisPill): each renders in light and dark
 * mode, with and without rooms, without console errors (duplicate keys, act warnings), and the
 * pickers write what they should.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, create, ReactTestInstance, ReactTestRenderer, ReactTestRendererJSON } from 'react-test-renderer';
import { ThemeProvider } from '../src/context/ThemeContext';
import { EnergyStore, useEnergyStore } from '../src/store/energyStore';
import RoomPicker from '../src/components/RoomPicker';
import ScopePicker from '../src/components/ScopePicker';
import BasisPill, { basisOf, BASIS_LABELS } from '../src/components/BasisPill';
import { Floor, Room, SpaceScope } from '../src/types';
import { SpaceTotals } from '../src/utils/spaces';

type Theme = 'light' | 'dark';

const baseline: EnergyStore = useEnergyStore.getState();

const FLOORS: Floor[] = [
  { id: 'floor-up', name: 'First floor', order: 1, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'floor-ground', name: 'Ground floor', order: 0, createdAt: '2026-01-01T00:00:00.000Z' },
];
const ROOMS: Room[] = [
  { id: 'room-bed', name: 'Bedroom', appliances: [], position: { x: 0, y: 0 }, floorId: 'floor-up', order: 0 },
  { id: 'room-kitchen', name: 'Kitchen', appliances: [], position: { x: 1, y: 0 }, floorId: 'floor-ground', icon: 'fridge', order: 1 },
  { id: 'room-hall', name: 'Hall', appliances: [], position: { x: 0, y: 1 }, order: 2 },
  // Same name as the first-floor bedroom, allowed on another floor
  { id: 'room-bed-ground', name: 'Bedroom', appliances: [], position: { x: 1, y: 1 }, floorId: 'floor-ground', order: 3 },
];

let consoleErrors: string[] = [];

const applyStore = (theme: Theme, withRooms: boolean) => {
  useEnergyStore.setState(baseline, true);
  useEnergyStore.setState({
    hasSeenOnboarding: true,
    settings: { ...baseline.settings, darkMode: theme === 'dark' },
    ...(withRooms ? { rooms: ROOMS, floors: FLOORS } : {}),
  });
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const mount = async (element: React.ReactElement): Promise<ReactTestRenderer> => {
  let tree: ReactTestRenderer | undefined;
  await act(async () => {
    tree = create(<ThemeProvider>{element}</ThemeProvider>);
  });
  await act(async () => { await flush(); });
  return tree!;
};

/** Text of every visible Text node, in order (icon glyph names are mocked as hidden Text). */
const texts = (tree: ReactTestRenderer): string[] =>
  tree.root.findAll((node) => (node.type as unknown) === 'Text' && node.props.accessible !== false).map((node) => {
    const children = node.props.children;
    return Array.isArray(children) ? children.join('') : String(children ?? '');
  });

/** The pressable (onPress) element with this accessibility label. */
const pressable = (tree: ReactTestRenderer, label: string): ReactTestInstance => {
  const found = tree.root.findAll((node) => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function');
  if (found.length === 0) throw new Error(`No pressable labelled "${label}"`);
  return found[0];
};

const press = async (tree: ReactTestRenderer, label: string) => {
  await act(async () => {
    pressable(tree, label).props.onPress();
    await flush();
  });
};

const isSelected = (tree: ReactTestRenderer, label: string) => Boolean(pressable(tree, label).props.accessibilityState?.selected);

const collectColors = (node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null, out = new Set<string>()): Set<string> => {
  if (!node || typeof node === 'string') return out;
  if (Array.isArray(node)) { node.forEach((child) => collectColors(child, out)); return out; }
  const style = StyleSheet.flatten(node.props.style) as Record<string, unknown> | undefined;
  Object.entries(style ?? {}).forEach(([key, value]) => { if (/color/i.test(key) && typeof value === 'string') out.add(value.toUpperCase()); });
  Object.entries(node.props).forEach(([key, value]) => { if (/color/i.test(key) && typeof value === 'string') out.add(value.toUpperCase()); });
  node.children?.forEach((child) => collectColors(child, out));
  return out;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  consoleErrors = [];
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(() => {
  useEnergyStore.setState(baseline, true);
});

const CASES = (['light', 'dark'] as const).flatMap((theme) => [true, false].map((withRooms) => [theme, withRooms] as const));

describe.each(CASES)('in %s mode (rooms: %s)', (theme, withRooms) => {
  beforeEach(() => applyStore(theme, withRooms));

  it('renders RoomPicker grouped and compact', async () => {
    for (const compact of [false, true]) {
      const tree = await mount(<RoomPicker value={null} onChange={jest.fn()} compact={compact} />);
      const shown = texts(tree);
      expect(shown).toContain('No room');
      expect(shown).toContain('New room…');
      if (withRooms) {
        expect(shown).toEqual(expect.arrayContaining(['Kitchen', 'Hall']));
        if (!compact) expect(shown).toEqual(expect.arrayContaining(['Ground floor', 'First floor', 'No floor']));
        // The flat row tells the two bedrooms apart by floor
        if (compact) expect(shown).toEqual(expect.arrayContaining(['Bedroom · Ground floor', 'Bedroom · First floor']));
      } else {
        expect(shown.some((text) => text.startsWith('Rooms are optional'))).toBe(true);
      }
      await act(async () => tree.unmount());
    }
    expect(consoleErrors).toEqual([]);
  });

  it('renders ScopePicker only when the home has rooms or floors', async () => {
    const tree = await mount(<ScopePicker />);
    if (withRooms) {
      const shown = texts(tree);
      expect(shown.slice(0, 3)).toEqual(['Whole home', 'Ground floor', 'First floor']);
      expect(shown).toEqual(expect.arrayContaining(['Kitchen', 'Hall', 'Bedroom · First floor', 'Bedroom · Ground floor']));
      expect(isSelected(tree, 'Whole home')).toBe(true);
    } else {
      expect(tree.toJSON()).toBeNull();
    }
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('renders every BasisPill', async () => {
    const tree = await mount(
      <>
        {(['logged', 'plug', 'estimate', 'meter', 'mixed', 'none'] as const).map((basis) => (
          <BasisPill key={basis} basis={basis} style={{ marginTop: 4 }} />
        ))}
      </>,
    );
    expect(texts(tree)).toEqual(['Logged', 'Measured', 'Estimate', 'Meter', 'Partly estimated']);
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });
});

describe('theming', () => {
  it('paints the pickers differently in light and dark mode', async () => {
    const colorsFor = async (theme: Theme) => {
      applyStore(theme, true);
      const tree = await mount(
        <>
          <ScopePicker />
          <RoomPicker value="room-kitchen" onChange={jest.fn()} />
          <BasisPill basis="estimate" />
        </>,
      );
      const colors = collectColors(tree.toJSON());
      await act(async () => tree.unmount());
      return [...colors].sort();
    };
    expect(await colorsFor('dark')).not.toEqual(await colorsFor('light'));
    expect(consoleErrors).toEqual([]);
  });
});

describe('ScopePicker', () => {
  beforeEach(() => applyStore('light', true));

  it('writes the shared insightScope when bound', async () => {
    const tree = await mount(<ScopePicker />);
    await press(tree, 'Kitchen');
    expect(useEnergyStore.getState().insightScope).toEqual({ kind: 'room', roomId: 'room-kitchen' });
    expect(isSelected(tree, 'Kitchen')).toBe(true);
    await press(tree, 'First floor');
    expect(useEnergyStore.getState().insightScope).toEqual({ kind: 'floor', floorId: 'floor-up' });
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('leaves the store alone when controlled', async () => {
    const onChange = jest.fn();
    const scope: SpaceScope = { kind: 'room', roomId: 'room-hall' };
    const tree = await mount(<ScopePicker value={scope} onChange={onChange} includeFloors={false} />);
    expect(texts(tree)).not.toContain('Ground floor');
    expect(isSelected(tree, 'Hall')).toBe(true);
    await press(tree, 'Whole home');
    expect(onChange).toHaveBeenCalledWith({ kind: 'home' });
    expect(useEnergyStore.getState().insightScope).toEqual({ kind: 'home' });
    await act(async () => tree.unmount());
  });

  it('falls back to the whole home for a scope that no longer exists', async () => {
    const tree = await mount(<ScopePicker value={{ kind: 'room', roomId: 'gone' }} onChange={jest.fn()} />);
    expect(isSelected(tree, 'Whole home')).toBe(true);
    await act(async () => tree.unmount());
  });
});

describe('RoomPicker', () => {
  it('selects a room and "No room"', async () => {
    applyStore('light', true);
    const onChange = jest.fn();
    const tree = await mount(<RoomPicker value="room-hall" onChange={onChange} />);
    expect(isSelected(tree, 'Hall')).toBe(true);
    expect(isSelected(tree, 'No room')).toBe(false);
    await press(tree, 'Kitchen');
    expect(onChange).toHaveBeenLastCalledWith('room-kitchen');
    await press(tree, 'No room');
    expect(onChange).toHaveBeenLastCalledWith(null);
    await act(async () => tree.unmount());
  });

  it('creates the first room inline and selects it', async () => {
    applyStore('dark', false);
    const onChange = jest.fn();
    const tree = await mount(<RoomPicker value={null} onChange={onChange} />);
    await press(tree, 'New room…');
    const input = tree.root.findAll((node) => node.props.accessibilityLabel === 'New room name' && node.props.onChangeText)[0];

    // Empty name: the validation message shows inline and nothing is created
    await press(tree, 'Add room');
    expect(texts(tree)).toContain('Give the room a name.');
    expect(useEnergyStore.getState().rooms).toHaveLength(0);

    await act(async () => input.props.onChangeText('  Living   room '));
    await press(tree, 'Add room');
    const rooms = useEnergyStore.getState().rooms;
    expect(rooms).toHaveLength(1);
    expect(rooms[0].name).toBe('Living room');
    expect(onChange).toHaveBeenLastCalledWith(rooms[0].id);
    expect(texts(tree)).not.toContain('New room name');
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('shows a duplicate name error and puts the new room on the chosen floor', async () => {
    applyStore('light', true);
    const onChange = jest.fn();
    // Kitchen is picked, so the new room defaults to the ground floor
    const tree = await mount(<RoomPicker value="room-kitchen" onChange={onChange} />);
    await press(tree, 'New room…');
    const input = () => tree.root.findAll((node) => node.props.accessibilityLabel === 'New room name' && node.props.onChangeText)[0];
    expect(isSelected(tree, 'Ground floor')).toBe(true);

    await act(async () => input().props.onChangeText('kitchen'));
    await press(tree, 'Add room');
    expect(texts(tree)).toContain('There is already a room called “kitchen” here.');
    expect(onChange).not.toHaveBeenCalled();

    // The same name is fine on another floor
    await press(tree, 'First floor');
    await act(async () => input().props.onChangeText('Kitchen'));
    await press(tree, 'Add room');
    const created = useEnergyStore.getState().rooms.find((room) => room.floorId === 'floor-up' && room.name === 'Kitchen');
    expect(created).toBeDefined();
    expect(onChange).toHaveBeenLastCalledWith(created!.id);
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('hides "New room…" when creating is not allowed', async () => {
    applyStore('light', false);
    const tree = await mount(<RoomPicker onChange={jest.fn()} allowCreate={false} label="Where is it?" />);
    const shown = texts(tree);
    expect(shown).toEqual(['Where is it?', 'No room']);
    await act(async () => tree.unmount());
  });
});

describe('basisOf', () => {
  const totals = (parts: Partial<SpaceTotals>): SpaceTotals => ({
    kWh: 0, cost: 0, co2: 0, baselineKwh: 0, loggedKwh: 0, plugKwh: 0, estimateKwh: 0, meterKwh: 0,
    measuredDays: 0, estimateDays: 0, days: 0, savedKwh: 0, inferred: false, ...parts,
  });

  it('names a single source', () => {
    expect(basisOf(totals({ loggedKwh: 2, days: 1, measuredDays: 1 }))).toBe('logged');
    expect(basisOf(totals({ plugKwh: 1.2 }))).toBe('plug');
    expect(basisOf(totals({ estimateKwh: 3 }))).toBe('estimate');
  });

  it('calls any estimate next to real data mixed', () => {
    expect(basisOf(totals({ loggedKwh: 2, estimateKwh: 0.1 }))).toBe('mixed');
    expect(basisOf(totals({ plugKwh: 2, estimateKwh: 1 }))).toBe('mixed');
    // Logged and plug only: all confirmed, labelled Logged rather than claiming all measured
    expect(basisOf(totals({ plugKwh: 2, loggedKwh: 1 }))).toBe('logged');
  });

  it('uses the day counts when nothing was used', () => {
    expect(basisOf(totals({ days: 2, measuredDays: 2 }))).toBe('logged');
    expect(basisOf(totals({ days: 2, measuredDays: 1, estimateDays: 1 }))).toBe('mixed');
    expect(basisOf(totals({ days: 1, estimateDays: 1 }))).toBe('estimate');
    expect(basisOf(totals({}))).toBe('none');
    expect(basisOf({ loggedKwh: 0, plugKwh: 0, estimateKwh: 0 })).toBe('none');
  });

  it('has a label for every basis', () => {
    expect(BASIS_LABELS).toEqual({
      logged: 'Logged', plug: 'Measured', estimate: 'Estimate', meter: 'Meter', mixed: 'Partly estimated',
    });
  });
});
