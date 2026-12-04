import React from 'react';
import { StyleProp, View, ViewStyle } from 'react-native';
import { Pill } from './ui';
import { useEnergy } from '../context/EnergyContext';
import { Floor, Room, SpaceScope } from '../types';
import { normalizeScope, scopeLabel } from '../utils/spaces';

/** Same icons as the ScopePicker chips. */
export const scopeIcon = (scope: SpaceScope | undefined, rooms: Room[], floors: Floor[]): string => {
  const valid = normalizeScope(scope, rooms, floors);
  if (valid.kind === 'room') return rooms.find((room) => room.id === valid.roomId)?.icon || 'door';
  if (valid.kind === 'floor') return 'layers-outline';
  return 'home-outline';
};

interface GoalScopePillProps {
  /** What the goal or challenge covers (missing = whole home). */
  scope?: SpaceScope;
  style?: StyleProp<ViewStyle>;
}

/**
 * "Bedroom" / "Ground floor" / "Whole home" label on a goal or challenge card. Renders nothing for a
 * home without rooms or floors, so those cards look as they always did. The card's own
 * accessibility label should name the scope; this pill is visual only.
 */
const GoalScopePill = ({ scope, style }: GoalScopePillProps) => {
  const { rooms, floors } = useEnergy('rooms', 'floors');
  if (rooms.length === 0 && floors.length === 0) return null;
  const valid = normalizeScope(scope, rooms, floors);
  return (
    <View style={style} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Pill
        label={scopeLabel(valid, rooms, floors)}
        icon={scopeIcon(valid, rooms, floors)}
        tone={valid.kind === 'home' ? 'neutral' : 'info'}
      />
    </View>
  );
};

export default GoalScopePill;
