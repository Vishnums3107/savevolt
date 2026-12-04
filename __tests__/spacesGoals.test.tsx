/**
 * Goals and challenges with rooms and floors: the "Applies to" picker in the create/edit forms,
 * the scope label on each card, the shared filter on Progress, "measured N of M days", and the
 * Progress/Challenges route params (scope, create). Homes without rooms must look as before.
 */
import React from 'react';
import { Alert, Modal } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Navigation from '@react-navigation/native';
import { act, create, ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { addDays, subDays } from 'date-fns';
import { ThemeProvider } from '../src/context/ThemeContext';
import { EnergyStore, useEnergyStore } from '../src/store/energyStore';
import ProgressScreen from '../src/screens/ProgressScreen';
import ChallengesScreen from '../src/screens/ChallengesScreen';
import { Appliance, ApplianceCategory, Challenge, Floor, Room, SpaceScope, UserGoal } from '../src/types';

type Theme = 'light' | 'dark';

const baseline: EnergyStore = useEnergyStore.getState();

const FLOORS: Floor[] = [
  { id: 'floor-ground', name: 'Ground floor', order: 0, createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'floor-up', name: 'First floor', order: 1, createdAt: '2026-01-01T00:00:00.000Z' },
];
const ROOMS: Room[] = [
  { id: 'room-kitchen', name: 'Kitchen', appliances: ['app-fridge'], position: { x: 0, y: 0 }, floorId: 'floor-ground', order: 0 },
  { id: 'room-bed', name: 'Bedroom', appliances: ['app-ac'], position: { x: 1, y: 0 }, floorId: 'floor-up', order: 1 },
];
const APPLIANCES: Appliance[] = [
  {
    id: 'app-fridge', name: 'Fridge', category: ApplianceCategory.KITCHEN, powerRating: 150, hoursPerDay: 24, quantity: 1,
    isActive: true, roomId: 'room-kitchen', createdAt: '2026-01-01T00:00:00.000Z',
  } as Appliance,
  {
    id: 'app-ac', name: 'AC', category: ApplianceCategory.COOLING, powerRating: 1000, hoursPerDay: 5, quantity: 1,
    isActive: true, roomId: 'room-bed', createdAt: '2026-01-01T00:00:00.000Z',
  } as Appliance,
];

const now = new Date();
const goal = (id: string, scope?: SpaceScope, extra: Partial<UserGoal> = {}): UserGoal => ({
  id,
  type: 'consumption',
  target: 100,
  currentValue: 10,
  deadline: addDays(now, 26).toISOString(),
  isAchieved: false,
  createdAt: subDays(now, 4).toISOString(),
  ...(scope ? { scope } : {}),
  ...extra,
});

const challenge = (id: string, type: Challenge['type'], scope?: SpaceScope): Challenge => ({
  id,
  title: `Challenge ${id}`,
  description: '',
  type,
  target: 5,
  currentProgress: 1,
  duration: 7,
  startDate: subDays(now, 1).toISOString(),
  endDate: addDays(now, 6).toISOString(),
  isCompleted: false,
  createdBy: 'self',
  ...(scope ? { scope } : {}),
});

let consoleErrors: string[] = [];

const applyStore = (theme: Theme, withRooms: boolean, extra: Partial<EnergyStore> = {}) => {
  useEnergyStore.setState(baseline, true);
  useEnergyStore.setState({
    hasSeenOnboarding: true,
    settings: { ...baseline.settings, darkMode: theme === 'dark' },
    appliances: withRooms ? APPLIANCES : APPLIANCES.map(({ roomId: _roomId, ...rest }) => rest as Appliance),
    ...(withRooms ? { rooms: ROOMS, floors: FLOORS } : {}),
    ...extra,
  });
  useEnergyStore.getState().refreshDashboard();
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

const textOf = (node: ReactTestInstance): string => {
  const children = node.props.children;
  return Array.isArray(children) ? children.filter((c) => typeof c === 'string' || typeof c === 'number').join('') : String(children ?? '');
};

/** Visible Text nodes under `root` (icon glyphs are mocked as hidden Text). */
const texts = (root: ReactTestInstance): string[] =>
  root.findAll((node) => (node.type as unknown) === 'Text' && node.props.accessible !== false).map(textOf);

/** Text outside the modal form */
const screenTexts = (tree: ReactTestRenderer): string[] => {
  const inModal = new Set(modal(tree)?.findAll(() => true) ?? []);
  return tree.root.findAll((node) => (node.type as unknown) === 'Text' && node.props.accessible !== false && !inModal.has(node)).map(textOf);
};

const modal = (tree: ReactTestRenderer): ReactTestInstance | null => {
  const found = tree.root.findAllByType(Modal);
  return found.length > 0 && found[0].props.visible ? found[0] : null;
};

const pressables = (root: ReactTestInstance, label: string): ReactTestInstance[] =>
  root.findAll((node) => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function');

const press = async (root: ReactTestInstance, label: string) => {
  const found = pressables(root, label);
  if (found.length === 0) throw new Error(`No pressable labelled "${label}"`);
  await act(async () => {
    await found[0].props.onPress();
    await flush();
  });
};

const isSelected = (root: ReactTestInstance, label: string) =>
  Boolean(pressables(root, label)[0]?.props.accessibilityState?.selected);

const setInput = async (root: ReactTestInstance, label: string, value: string) => {
  const input = root.find((node) => node.props.accessibilityLabel === label && typeof node.props.onChangeText === 'function');
  await act(async () => { input.props.onChangeText(value); });
};

beforeEach(async () => {
  await AsyncStorage.clear();
  consoleErrors = [];
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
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

describe.each(['light', 'dark'] as const)('Progress in %s mode', (theme) => {
  it('looks as before in a home without rooms', async () => {
    applyStore(theme, false, { goals: [goal('goal-home')] });
    const tree = await mount(<ProgressScreen />);
    const shown = screenTexts(tree);
    expect(shown).not.toContain('Whole home');
    expect(shown).toContain('Measured 0 of 5 days, the rest estimated');

    await press(tree.root, 'New goal');
    const form = modal(tree)!;
    expect(texts(form)).not.toContain('Applies to');
    expect(texts(form)).toContain('Create Goal');
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('labels each goal with its room or floor and filters by the shared scope', async () => {
    applyStore(theme, true, {
      goals: [
        goal('goal-home', undefined, { loggedDays: 5 }),
        goal('goal-bed', { kind: 'room', roomId: 'room-bed' }, { loggedDays: 2 }),
        goal('goal-up', { kind: 'floor', floorId: 'floor-up' }),
        goal('goal-kitchen', { kind: 'room', roomId: 'room-kitchen' }),
      ],
    });
    const tree = await mount(<ProgressScreen />);
    const cardLabels = () => tree.root.findAll((node) => typeof node.props.accessibilityLabel === 'string'
      && node.props.accessibilityLabel.startsWith('Energy goal')).map((node) => node.props.accessibilityLabel as string);

    expect(cardLabels().map((label) => label.split('.')[0])).toEqual([
      'Energy goal for Whole home',
      'Energy goal for Bedroom',
      'Energy goal for First floor',
      'Energy goal for Kitchen',
    ]);
    const shown = screenTexts(tree);
    expect(shown).toEqual(expect.arrayContaining(['Measured all 5 days', 'Measured 2 of 5 days, the rest estimated']));

    // The floor filter keeps the floor's own goal and its rooms' goals
    await press(tree.root, 'First floor');
    expect(useEnergyStore.getState().insightScope).toEqual({ kind: 'floor', floorId: 'floor-up' });
    expect(cardLabels().map((label) => label.split('.')[0])).toEqual(['Energy goal for Bedroom', 'Energy goal for First floor']);
    expect(screenTexts(tree)).toContain('Showing goals for First floor and its rooms. Pick Whole home to see every goal.');

    await press(tree.root, 'Kitchen');
    expect(cardLabels().map((label) => label.split('.')[0])).toEqual(['Energy goal for Kitchen']);

    await press(tree.root, 'Whole home');
    expect(cardLabels()).toHaveLength(4);
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });
});

describe('Progress goal form', () => {
  it('opens from route params with the room preselected and saves a room goal', async () => {
    applyStore('dark', true);
    const setParams = jest.fn();
    const tree = await mount(
      <ProgressScreen navigation={{ setParams }} route={{ params: { scope: { kind: 'room', roomId: 'room-bed' }, create: true } }} />,
    );
    const form = modal(tree)!;
    expect(form).not.toBeNull();
    expect(texts(form)).toContain('Applies to');
    expect(isSelected(form, 'Bedroom')).toBe(true);
    expect(setParams).toHaveBeenCalledWith({ create: undefined });
    // Bedroom AC: 1 kW × 5 h × 30 days = 150 kWh a month (profile estimate); tier 1 is -10%
    expect(texts(form).join(' ')).toContain('Its usual month is about 150.00 kWh (estimate)');
    const target = form.find((node) => node.props.accessibilityLabel === 'Target (kWh)' && typeof node.props.onChangeText === 'function');
    expect(target.props.value).toBe('135.0');

    await press(form, 'Create goal');
    const saved = useEnergyStore.getState().goals;
    expect(saved).toHaveLength(1);
    expect(saved[0].scope).toEqual({ kind: 'room', roomId: 'room-bed' });
    expect(saved[0].target).toBe(135);
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('defaults new goals to the shared scope and edits a goal back to the whole home', async () => {
    applyStore('light', true, { goals: [goal('goal-kitchen', { kind: 'room', roomId: 'room-kitchen' })] });
    useEnergyStore.getState().setInsightScope({ kind: 'floor', floorId: 'floor-ground' });
    const tree = await mount(<ProgressScreen />);

    await press(tree.root, 'New goal');
    expect(isSelected(modal(tree)!, 'Ground floor')).toBe(true);
    await press(modal(tree)!, 'Cancel');
    expect(modal(tree)).toBeNull();

    await press(tree.root, 'Edit Energy goal');
    const form = modal(tree)!;
    expect(texts(form)).toContain('Edit Goal');
    expect(texts(form)).not.toContain('Difficulty & XP Tier');
    expect(isSelected(form, 'Kitchen')).toBe(true);
    await press(form, 'Whole home');
    await setInput(form, 'Target (kWh)', '80');
    await press(form, 'Save goal');

    const [saved] = useEnergyStore.getState().goals;
    expect(saved.target).toBe(80);
    expect(saved.scope).toBeUndefined();
    expect(modal(tree)).toBeNull();
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('applies a route scope without create as the shared filter', async () => {
    applyStore('light', true);
    const tree = await mount(<ProgressScreen route={{ params: { scope: { kind: 'room', roomId: 'room-kitchen' } } }} />);
    expect(useEnergyStore.getState().insightScope).toEqual({ kind: 'room', roomId: 'room-kitchen' });
    expect(modal(tree)).toBeNull();
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });
});

describe.each(['light', 'dark'] as const)('Challenges in %s mode', (theme) => {
  it('shows no scope labels or picker in a home without rooms', async () => {
    applyStore(theme, false, { challenges: [challenge('c1', 'energy')] });
    const tree = await mount(<ChallengesScreen />);
    expect(screenTexts(tree)).not.toContain('Whole home');
    await press(tree.root, 'New challenge');
    expect(texts(modal(tree)!)).not.toContain('Applies to');
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('labels energy and cost challenges with their scope, not streaks', async () => {
    applyStore(theme, true, {
      challenges: [
        challenge('c-bed', 'energy', { kind: 'room', roomId: 'room-bed' }),
        challenge('c-home', 'cost'),
        challenge('c-streak', 'streak'),
      ],
    });
    const tree = await mount(<ChallengesScreen />);
    const headers = tree.root.findAll((node) => typeof node.props.accessibilityLabel === 'string'
      && node.props.accessibilityLabel.startsWith('Challenge c-') && node.props.accessible === true)
      .map((node) => node.props.accessibilityLabel);
    expect(headers).toEqual([
      'Challenge c-bed, energy challenge for Bedroom',
      'Challenge c-home, cost challenge for Whole home',
      'Challenge c-streak, streak challenge',
    ]);
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });
});

describe('Challenges form and actions', () => {
  it('opens from route params, hides the picker for streaks and saves the room scope', async () => {
    applyStore('dark', true);
    const tree = await mount(<ChallengesScreen route={{ params: { scope: { kind: 'room', roomId: 'room-bed' }, create: true } }} />);
    let form = modal(tree)!;
    expect(texts(form)).toContain('Applies to');
    expect(isSelected(form, 'Bedroom')).toBe(true);

    await press(form, 'Streak challenge');
    form = modal(tree)!;
    expect(texts(form)).not.toContain('Applies to');
    await press(form, 'Energy challenge');
    form = modal(tree)!;
    expect(isSelected(form, 'Bedroom')).toBe(true);

    await setInput(form, 'Challenge title, required', 'Cooler nights');
    await setInput(form, 'Target in kWh, required', '3');
    await press(form, 'Create challenge');
    const [saved] = useEnergyStore.getState().challenges;
    expect(saved.title).toBe('Cooler nights');
    expect(saved.scope).toEqual({ kind: 'room', roomId: 'room-bed' });
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('drops the scope for streak challenges', async () => {
    applyStore('light', true);
    const tree = await mount(<ChallengesScreen route={{ params: { scope: { kind: 'floor', floorId: 'floor-up' }, create: true } }} />);
    const form = modal(tree)!;
    await press(form, 'Streak challenge');
    await setInput(form, 'Challenge title, required', 'Log daily');
    await setInput(form, 'Target in days, required', '5');
    await press(form, 'Create challenge');
    const [saved] = useEnergyStore.getState().challenges;
    expect(saved.type).toBe('streak');
    expect(saved.scope).toBeUndefined();
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });

  it('opens the daily log for the room of a room challenge', async () => {
    const navigate = jest.fn();
    jest.spyOn(Navigation, 'useNavigation').mockReturnValue({ navigate, goBack: jest.fn(), setOptions: jest.fn() } as never);
    applyStore('light', true, {
      challenges: [challenge('c-bed', 'energy', { kind: 'room', roomId: 'room-bed' }), challenge('c-home', 'energy')],
    });
    const tree = await mount(<ChallengesScreen />);
    await press(tree.root, 'Log today: Challenge c-bed');
    expect(navigate).toHaveBeenLastCalledWith('Track', { screen: 'DailyLog', initial: false, params: { roomId: 'room-bed' } });
    await press(tree.root, 'Log today: Challenge c-home');
    expect(navigate).toHaveBeenLastCalledWith('Track', { screen: 'DailyLog', initial: false });
    await act(async () => tree.unmount());
    expect(consoleErrors).toEqual([]);
  });
});
