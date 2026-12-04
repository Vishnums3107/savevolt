import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Chip, TextField } from './ui';
import { useEnergy } from '../context/EnergyContext';
import { ThemeColors, useThemedStyles } from '../context/ThemeContext';
import { Spacing, Typography } from '../theme';
import { Room } from '../types';
import { MAX_SPACE_NAME, NO_FLOOR, sortFloors, sortRooms, validateSpaceName } from '../utils/spaces';

interface RoomPickerProps {
  /** Selected room id; null/undefined (or a room that no longer exists) = no room. */
  value?: string | null;
  onChange: (roomId: string | null) => void;
  label?: string;
  /** Offer "New room…", which creates a room inline and selects it (default true). */
  allowCreate?: boolean;
  /** One scrolling row instead of chips grouped under floor headings. */
  compact?: boolean;
}

/**
 * Chooses the room an appliance is in: "No room", the home's rooms (grouped by floor, lowest
 * first) and "New room…". Rooms are optional, so with none yet it shows "No room" plus a gentle
 * way to make the first one.
 */
const RoomPicker = ({ value, onChange, label = 'Room', allowCreate = true, compact = false }: RoomPickerProps) => {
  const s = useThemedStyles(createStyles);
  const { rooms, floors, addRoom } = useEnergy('rooms', 'floors', 'addRoom');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [floorId, setFloorId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const sortedFloors = useMemo(() => sortFloors(floors), [floors]);
  const sortedRooms = useMemo(() => sortRooms(rooms, floors), [rooms, floors]);
  const selectedRoom = value ? rooms.find((room) => room.id === value) : undefined;
  const floorIds = useMemo(() => new Set(floors.map((floor) => floor.id)), [floors]);
  const floorOf = (room: Room) => (room.floorId && floorIds.has(room.floorId) ? room.floorId : undefined);

  // Room names are only unique per floor: in one flat row add the floor when two rooms share a name
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    rooms.forEach((room) => counts.set(room.name.toLowerCase(), (counts.get(room.name.toLowerCase()) ?? 0) + 1));
    return new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key));
  }, [rooms]);
  const flatLabel = (room: Room) => {
    const floor = floors.find((f) => f.id === room.floorId);
    return floor && duplicateNames.has(room.name.toLowerCase()) ? `${room.name} · ${floor.name}` : room.name;
  };

  const openCreate = () => {
    setName('');
    setError(null);
    // New rooms default to the floor of the room picked now
    setFloorId(selectedRoom ? floorOf(selectedRoom) : undefined);
    setCreating(true);
  };

  const submit = async () => {
    if (saving) return;
    const sameFloor = rooms.filter((room) => (floorOf(room) ?? '') === (floorId ?? '')).map((room) => room.name);
    let cleaned: string;
    try {
      cleaned = validateSpaceName(name, sameFloor, 'room');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the room name.');
      return;
    }
    setSaving(true);
    try {
      const id = await addRoom({ name: cleaned, ...(floorId ? { floorId } : {}) });
      if (!mounted.current) return;
      setCreating(false);
      setName('');
      setError(null);
      onChange(id);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'Could not add the room. Please try again.');
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const noRoomChip = (
    <Chip key="no-room" label="No room" icon="home-outline" selected={!selectedRoom} onPress={() => onChange(null)} />
  );
  const roomChip = (room: Room, text: string) => (
    <Chip
      key={`room-${room.id}`}
      label={text}
      icon={room.icon || 'door'}
      selected={selectedRoom?.id === room.id}
      onPress={() => onChange(room.id)}
    />
  );
  const createChip = allowCreate && !creating ? (
    <Chip key="new-room" label="New room…" icon="plus" tone="neutral" onPress={openCreate} />
  ) : null;

  // Grouped layout: floor headings only when the home has floors
  const groups: { key: string; title?: string; rooms: Room[] }[] = [];
  if (!compact && sortedFloors.length > 0) {
    sortedFloors.forEach((floor) => {
      const members = sortedRooms.filter((room) => floorOf(room) === floor.id);
      if (members.length > 0) groups.push({ key: `floor-${floor.id}`, title: floor.name, rooms: members });
    });
    const loose = sortedRooms.filter((room) => !floorOf(room));
    if (loose.length > 0) groups.push({ key: NO_FLOOR, title: 'No floor', rooms: loose });
  }

  return (
    <View style={s.container}>
      <Text style={s.label}>{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label}>
        {compact ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.scrollRow}>
            {noRoomChip}
            {sortedRooms.map((room) => roomChip(room, flatLabel(room)))}
            {createChip}
          </ScrollView>
        ) : sortedFloors.length === 0 ? (
          <View style={s.wrapRow}>
            {noRoomChip}
            {sortedRooms.map((room) => roomChip(room, room.name))}
            {createChip}
          </View>
        ) : (
          <>
            <View style={s.wrapRow}>{noRoomChip}</View>
            {groups.map((group) => (
              <View key={group.key} style={s.group}>
                <Text style={s.groupTitle} accessibilityRole="header">{group.title}</Text>
                <View style={s.wrapRow}>{group.rooms.map((room) => roomChip(room, room.name))}</View>
              </View>
            ))}
            {createChip ? <View style={[s.wrapRow, s.group]}>{createChip}</View> : null}
          </>
        )}
      </View>

      {rooms.length === 0 && allowCreate && !creating ? (
        <Text style={s.hint}>Rooms are optional. Add one to see what each part of your home uses.</Text>
      ) : null}

      {creating ? (
        <View style={s.form}>
          <TextField
            label="New room name"
            value={name}
            onChangeText={(text) => { setName(text); if (error) setError(null); }}
            placeholder="e.g. Living room, Hall, Kid's room"
            maxLength={MAX_SPACE_NAME + 10}
            autoFocus
            autoCapitalize="words"
            returnKeyType="done"
            onSubmitEditing={submit}
            error={error}
          />
          {sortedFloors.length > 0 ? (
            <View style={s.formFloors}>
              <Text style={s.groupTitle}>Floor</Text>
              <View style={s.wrapRow} accessibilityRole="radiogroup" accessibilityLabel="Floor for the new room">
                <Chip label="No floor" selected={!floorId} onPress={() => setFloorId(undefined)} />
                {sortedFloors.map((floor) => (
                  <Chip
                    key={`new-floor-${floor.id}`}
                    label={floor.name}
                    icon="layers-outline"
                    selected={floorId === floor.id}
                    onPress={() => setFloorId(floor.id)}
                  />
                ))}
              </View>
            </View>
          ) : null}
          <View style={s.formActions}>
            <Button label="Cancel" variant="ghost" size="sm" onPress={() => { setCreating(false); setError(null); }} />
            <Button
              label="Add room"
              icon="plus"
              size="sm"
              loading={saving}
              hint="Creates the room and puts this appliance in it"
              onPress={submit}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
};

const createStyles = (c: ThemeColors) => StyleSheet.create({
  container: { gap: Spacing.sm },
  label: { ...Typography.label, color: c.text },
  scrollRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  group: { marginTop: Spacing.md },
  groupTitle: { ...Typography.labelSmall, color: c.textSecondary, textTransform: 'uppercase', marginBottom: Spacing.xs + 2 },
  hint: { ...Typography.bodySmall, color: c.textSecondary },
  form: { gap: Spacing.md, marginTop: Spacing.xs },
  formFloors: { gap: 2 },
  formActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.sm },
});

export default RoomPicker;
