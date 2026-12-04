import React, { Fragment, useMemo } from 'react';
import { ScrollView, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { Chip } from './ui';
import { useEnergy } from '../context/EnergyContext';
import { ThemeColors, useThemedStyles } from '../context/ThemeContext';
import { Spacing } from '../theme';
import { SpaceScope } from '../types';
import { HOME_SCOPE, normalizeScope, sameScope, sortFloors, sortRooms } from '../utils/spaces';

interface ScopePickerProps {
  /** Selected scope when controlled (missing = whole home). */
  value?: SpaceScope;
  onChange?: (scope: SpaceScope) => void;
  /**
   * Read and write the shared store.insightScope (the scope Dashboard, Trends, Reports, Progress,
   * Tips and Impact all follow). On by default when no onChange is given; with both, the store is
   * updated and onChange is told as well.
   */
  bound?: boolean;
  includeRooms?: boolean;
  includeFloors?: boolean;
  /** On the hero gradient */
  onDark?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Padding of the scrolling row (defaults to the page gutter). */
  contentStyle?: StyleProp<ViewStyle>;
}

/**
 * One row of chips: Whole home, each floor, then the rooms (grouped by floor, lowest first).
 * Renders nothing for a home without rooms or floors, so screens look as they always did.
 */
const ScopePicker = ({
  value, onChange, bound, includeRooms = true, includeFloors = true, onDark = false, style, contentStyle,
}: ScopePickerProps) => {
  const s = useThemedStyles(createStyles);
  const { rooms, floors, insightScope, setInsightScope } = useEnergy('rooms', 'floors', 'insightScope', 'setInsightScope');
  const storeBound = bound === true || !onChange;

  const sortedFloors = useMemo(() => (includeFloors ? sortFloors(floors) : []), [floors, includeFloors]);
  const sortedRooms = useMemo(() => (includeRooms ? sortRooms(rooms, floors) : []), [rooms, floors, includeRooms]);
  // Room names are only unique per floor: add the floor when two rooms share a name
  const duplicateNames = useMemo(() => {
    const seen = new Map<string, number>();
    sortedRooms.forEach((room) => seen.set(room.name.toLowerCase(), (seen.get(room.name.toLowerCase()) ?? 0) + 1));
    return new Set([...seen].filter(([, count]) => count > 1).map(([name]) => name));
  }, [sortedRooms]);

  if (rooms.length === 0 && floors.length === 0) return null;
  // Nothing to choose between
  if (sortedFloors.length === 0 && sortedRooms.length === 0) return null;

  const selected = normalizeScope(storeBound ? insightScope : (value ?? HOME_SCOPE), rooms, floors);
  const pick = (scope: SpaceScope) => {
    if (storeBound) setInsightScope(scope);
    onChange?.(scope);
  };
  const floorName = (floorId?: string) => floors.find((floor) => floor.id === floorId)?.name;

  return (
    <View style={style} accessibilityRole="radiogroup" accessibilityLabel="Show numbers for">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[s.row, contentStyle]}>
        <Chip
          label="Whole home"
          icon="home-outline"
          selected={selected.kind === 'home'}
          onPress={() => pick(HOME_SCOPE)}
          onDark={onDark}
        />
        {sortedFloors.map((floor) => (
          <Chip
            key={`floor-${floor.id}`}
            label={floor.name}
            icon="layers-outline"
            selected={sameScope(selected, { kind: 'floor', floorId: floor.id })}
            onPress={() => pick({ kind: 'floor', floorId: floor.id })}
            onDark={onDark}
          />
        ))}
        {sortedRooms.map((room, index) => {
          const previous = sortedRooms[index - 1];
          // A thin rule before the first room and between floors keeps the groups apart
          const startsGroup = index === 0 || (previous.floorId ?? '') !== (room.floorId ?? '');
          const floor = floorName(room.floorId);
          const label = floor && duplicateNames.has(room.name.toLowerCase()) ? `${room.name} · ${floor}` : room.name;
          return (
            <Fragment key={`room-${room.id}`}>
              {startsGroup ? <View style={[s.separator, onDark && s.separatorOnDark]} /> : null}
              <Chip
                label={label}
                icon={room.icon || 'door'}
                selected={sameScope(selected, { kind: 'room', roomId: room.id })}
                onPress={() => pick({ kind: 'room', roomId: room.id })}
                onDark={onDark}
              />
            </Fragment>
          );
        })}
      </ScrollView>
    </View>
  );
};

const createStyles = (c: ThemeColors) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.page },
  separator: { width: StyleSheet.hairlineWidth * 2, height: 22, backgroundColor: c.divider, marginHorizontal: 2 },
  separatorOnDark: { backgroundColor: c.glassBorder },
});

export default ScopePicker;
