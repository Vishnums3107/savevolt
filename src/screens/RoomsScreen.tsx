import React, { useMemo, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import { useEnergy } from '../context/EnergyContext';
import { ThemeColors, useTheme, useThemedStyles } from '../context/ThemeContext';
import { Radius, Spacing, Typography } from '../theme';
import {
  Button, Card, Chip, GlassPanel, HeroHeader, IconBubble, ListRow, ProgressBar, Screen, SectionHeader, Segmented,
  Sheet, TextField, toast,
} from '../components/ui';
import AccessibleTouchable from '../components/AccessibleTouchable';
import BasisPill, { BASIS_LABELS, basisOf } from '../components/BasisPill';
import RoomPicker from '../components/RoomPicker';
import { dayKey } from '../utils/analytics';
import { formatCost, formatEnergy } from '../utils/energy';
import { categoryMeta } from '../utils/categoryMeta';
import {
  FloorRow, liveRoomWatts, MAX_SPACE_NAME, NO_FLOOR, RoomRow, sortFloors, sortRooms, spaceBreakdown,
} from '../utils/spaces';
import {
  coverageText, DEFAULT_ROOM_ICON, formatShare, liveWattsShort, periodPhrase, periodRange, ROOM_ICONS, SPACE_PERIODS,
  SpacePeriod,
} from '../utils/spacesView';

interface RoomsScreenProps {
  navigation: { navigate: (screen: string, params?: object) => void };
}

/** Below this the meter gap is rounding of stored totals, not usage. */
const UNEXPLAINED_EPSILON = 0.005;

/** Energy with a sign, for the meter gap (which can be negative). */
const signedEnergy = (kWh: number) => `${kWh < 0 ? '−' : ''}${formatEnergy(Math.abs(kWh))}`;

interface RoomForm {
  mode: 'add' | 'edit';
  roomId?: string;
  name: string;
  floorId?: string;
  icon?: string;
  error: string | null;
}

interface FloorForm {
  mode: 'add' | 'edit';
  floorId?: string;
  name: string;
  error: string | null;
}

/**
 * Rooms & floors: what each part of the home used over a period, split from the same day records
 * as the whole-home total (rooms + unassigned devices + removed rooms + the meter gap add back up
 * to it), plus everything needed to set the rooms up: add, rename, re-icon, move between floors,
 * delete (optionally moving the devices), and add / rename / reorder / delete floors.
 */
const RoomsScreen = ({ navigation }: RoomsScreenProps) => {
  const {
    appliances, usageRecords, rooms, floors, settings, addRoom, updateRoom, deleteRoom, addFloor, updateFloor,
    deleteFloor, reorderFloors, setApplianceRoom,
  } = useEnergy(
    'appliances', 'usageRecords', 'rooms', 'floors', 'settings', 'addRoom', 'updateRoom', 'deleteRoom', 'addFloor',
    'updateFloor', 'deleteFloor', 'reorderFloors', 'setApplianceRoom',
  );
  const s = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const [period, setPeriod] = useState<SpacePeriod>('week');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [roomForm, setRoomForm] = useState<RoomForm | null>(null);
  const [floorForm, setFloorForm] = useState<FloorForm | null>(null);
  const [deleting, setDeleting] = useState<{ roomId: string; moveTo: string | null } | null>(null);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const todayKey = dayKey(new Date());
  const range = periodRange(period, todayKey);
  const breakdown = useMemo(
    () => spaceBreakdown(usageRecords, { from: range.from, to: range.to, appliances, rooms, floors, settings }),
    [usageRecords, range.from, range.to, appliances, rooms, floors, settings],
  );
  const sortedFloors = useMemo(() => sortFloors(floors), [floors]);
  const roomById = useMemo(() => new Map(rooms.map((room) => [room.id, room])), [rooms]);
  const unassignedNow = useMemo(
    () => appliances.filter((appliance) => !appliance.roomId || !roomById.has(appliance.roomId)),
    [appliances, roomById],
  );

  const { home, unexplained } = breakdown;
  const homeBasis = basisOf(home);
  const showUnexplained = Math.abs(unexplained.kWh) >= UNEXPLAINED_EPSILON;
  const hasSpaces = rooms.length > 0 || floors.length > 0;
  const phrase = periodPhrase(period);

  // ─── Actions ────────────────────────────────────────────────────

  const openAddRoom = (floorId?: string) =>
    setRoomForm({ mode: 'add', name: '', floorId, icon: undefined, error: null });
  const openEditRoom = (roomId: string) => {
    const room = roomById.get(roomId);
    if (!room) return;
    setRoomForm({ mode: 'edit', roomId, name: room.name, floorId: room.floorId, icon: room.icon, error: null });
  };

  const saveRoom = async () => {
    if (!roomForm || saving) return;
    setSaving(true);
    try {
      if (roomForm.mode === 'add') {
        await addRoom({ name: roomForm.name, ...(roomForm.floorId ? { floorId: roomForm.floorId } : {}), ...(roomForm.icon ? { icon: roomForm.icon } : {}) });
        toast.success(`Added ${roomForm.name.trim().replace(/\s+/g, ' ')}`);
      } else if (roomForm.roomId) {
        await updateRoom(roomForm.roomId, { name: roomForm.name, floorId: roomForm.floorId ?? null, icon: roomForm.icon ?? '' });
        toast.success('Room saved');
      }
      setRoomForm(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save the room.';
      setRoomForm((form) => (form ? { ...form, error: message } : form));
    } finally {
      setSaving(false);
    }
  };

  const confirmDeleteRoom = async () => {
    if (!deleting || saving) return;
    const room = roomById.get(deleting.roomId);
    setSaving(true);
    try {
      await deleteRoom(deleting.roomId, deleting.moveTo ?? undefined);
      setDeleting(null);
      toast.info(`${room?.name ?? 'Room'} deleted`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete the room.');
    } finally {
      setSaving(false);
    }
  };

  const saveFloor = async () => {
    if (!floorForm || saving) return;
    setSaving(true);
    try {
      if (floorForm.mode === 'add') {
        await addFloor(floorForm.name);
        toast.success(`Added ${floorForm.name.trim().replace(/\s+/g, ' ')}`);
      } else if (floorForm.floorId) {
        await updateFloor(floorForm.floorId, { name: floorForm.name });
        toast.success('Floor saved');
      }
      setFloorForm(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save the floor.';
      setFloorForm((form) => (form ? { ...form, error: message } : form));
    } finally {
      setSaving(false);
    }
  };

  const removeFloor = (floorId: string) => {
    const floor = floors.find((f) => f.id === floorId);
    if (!floor) return;
    const count = rooms.filter((room) => room.floorId === floorId).length;
    Alert.alert(
      `Delete ${floor.name}?`,
      count > 0
        ? `Its ${count} room${count === 1 ? '' : 's'} stay, without a floor. Goals for this floor will cover the whole home.`
        : 'Goals for this floor will cover the whole home.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            setFloorForm(null);
            deleteFloor(floorId)
              .then(() => toast.info(`${floor.name} deleted`))
              .catch((error) => toast.error(error instanceof Error ? error.message : 'Could not delete the floor.'));
          },
        },
      ],
    );
  };

  const moveFloor = (floorId: string, direction: -1 | 1) => {
    const ids = sortedFloors.map((floor) => floor.id);
    const index = ids.indexOf(floorId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    reorderFloors(ids).catch(() => toast.error('Could not reorder the floors.'));
  };

  const assignTo = async (applianceId: string, roomId: string | null) => {
    if (!roomId) { setAssigning(null); return; }
    try {
      await setApplianceRoom(applianceId, roomId);
      const appliance = appliances.find((a) => a.id === applianceId);
      toast.success(`${appliance?.name ?? 'Device'} moved to ${roomById.get(roomId)?.name ?? 'the room'}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not move the device.');
    } finally {
      setAssigning(null);
    }
  };

  // ─── Pieces ─────────────────────────────────────────────────────

  const renderRoom = (row: RoomRow) => {
    const room = roomById.get(row.id);
    const basis = basisOf(row);
    const count = appliances.filter((a) => a.roomId === row.id).length;
    const live = liveWattsShort(liveRoomWatts(appliances, row.id));
    const details = [`${count} device${count === 1 ? '' : 's'}`, live].filter(Boolean).join(' · ');
    const label = `${row.name}: ${formatEnergy(row.kWh)} ${phrase}, ${formatShare(row.share)} of the home` +
      `${basis === 'none' ? '' : `, ${BASIS_LABELS[basis]}`}. ${details}`;
    return (
      <Card key={`room-${row.id}`} padded={false} style={s.roomCard}>
        <View style={s.roomRow}>
          <AccessibleTouchable
            label={label}
            hint="Opens this room's usage, devices and history"
            onPress={() => navigation.navigate('RoomDetail', { roomId: row.id })}
            style={s.roomMain}
          >
            <View style={s.roomTop}>
              <IconBubble icon={room?.icon || DEFAULT_ROOM_ICON} tone="primary" size={40} />
              <View style={s.flex}>
                <Text style={s.roomName} numberOfLines={1}>{row.name}</Text>
                <Text style={s.roomMeta} numberOfLines={1}>{details}</Text>
              </View>
              <View style={s.roomValue}>
                <Text style={s.roomKwh}>{formatEnergy(row.kWh)}</Text>
                <Text style={s.roomCost}>{formatCost(row.cost, settings.currency)}</Text>
              </View>
            </View>
            <ProgressBar progress={row.share} height={6} style={s.shareBar} />
            <View style={s.roomFoot}>
              <BasisPill basis={basis} />
              <Text style={s.roomShare}>{formatShare(row.share)} of home</Text>
            </View>
            {row.inferred ? <Text style={s.note}>Older days placed in this room from today’s layout.</Text> : null}
          </AccessibleTouchable>
          <AccessibleTouchable label={`Edit ${row.name}`} hint="Rename, change icon or floor, or delete" onPress={() => openEditRoom(row.id)} style={s.editButton}>
            <Icon name="pencil-outline" size={20} color={colors.textSecondary} accessible={false} importantForAccessibility="no" />
          </AccessibleTouchable>
        </View>
      </Card>
    );
  };

  const renderFloor = (floor: FloorRow) => {
    const real = floor.id !== NO_FLOOR;
    const isCollapsed = Boolean(collapsed[floor.id]);
    const index = sortedFloors.findIndex((f) => f.id === floor.id);
    const roomCount = floor.rooms.length;
    return (
      <View key={`floor-${floor.id}`} style={s.floorSection}>
        <View style={s.floorHeader}>
          <AccessibleTouchable
            label={`${floor.name}: ${formatEnergy(floor.kWh)} ${phrase}, ${formatShare(floor.share)} of the home, ${roomCount} room${roomCount === 1 ? '' : 's'}`}
            hint={isCollapsed ? 'Shows its rooms' : 'Hides its rooms'}
            accessibilityState={{ expanded: !isCollapsed }}
            onPress={() => setCollapsed((prev) => ({ ...prev, [floor.id]: !isCollapsed }))}
            style={s.floorTitleWrap}
          >
            <Icon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size={22} color={colors.textSecondary} accessible={false} importantForAccessibility="no" />
            <View style={s.flex}>
              <Text style={s.floorTitle} accessibilityRole="header" numberOfLines={1}>{floor.name}</Text>
              <Text style={s.floorMeta}>
                {roomCount} room{roomCount === 1 ? '' : 's'} · {formatEnergy(floor.kWh)} · {formatShare(floor.share)} of home
              </Text>
            </View>
            <BasisPill basis={basisOf(floor)} />
          </AccessibleTouchable>
          {real ? (
            <View style={s.floorActions}>
              <AccessibleTouchable label={`Open ${floor.name}`} hint="Floor totals, room ranking and goals" onPress={() => navigation.navigate('FloorDetail', { floorId: floor.id })} style={s.linkButton}>
                <Text style={s.linkText}>Open</Text>
              </AccessibleTouchable>
              <AccessibleTouchable label={`Rename ${floor.name}`} onPress={() => setFloorForm({ mode: 'edit', floorId: floor.id, name: floor.name, error: null })} style={s.linkButton}>
                <Text style={s.linkText}>Edit</Text>
              </AccessibleTouchable>
              <AccessibleTouchable label={`Move ${floor.name} one level lower`} hint="Floors are listed from the lowest up" disabled={index <= 0} onPress={() => moveFloor(floor.id, -1)} style={[s.linkButton, index <= 0 && s.disabled]}>
                <Text style={s.linkText}>Lower</Text>
              </AccessibleTouchable>
              <AccessibleTouchable label={`Move ${floor.name} one level higher`} hint="Floors are listed from the lowest up" disabled={index >= sortedFloors.length - 1} onPress={() => moveFloor(floor.id, 1)} style={[s.linkButton, index >= sortedFloors.length - 1 && s.disabled]}>
                <Text style={s.linkText}>Higher</Text>
              </AccessibleTouchable>
            </View>
          ) : null}
        </View>
        {!isCollapsed ? (
          <View style={s.roomList}>
            {floor.rooms.map(renderRoom)}
            {real && roomCount === 0 ? (
              <View style={s.emptyFloor}>
                <Text style={s.emptyFloorText}>No rooms on this floor yet.</Text>
                <Button label={`Add a room to ${floor.name}`} size="sm" variant="secondary" icon="plus" onPress={() => openAddRoom(floor.id)} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  const editingRoom = roomForm?.roomId ? roomById.get(roomForm.roomId) : undefined;
  const deletingRoom = deleting ? roomById.get(deleting.roomId) : undefined;
  const deletingCount = deletingRoom ? appliances.filter((a) => a.roomId === deletingRoom.id).length : 0;
  const deletingFloorName = deletingRoom?.floorId ? floors.find((f) => f.id === deletingRoom.floorId)?.name : undefined;
  const assigningAppliance = assigning ? appliances.find((a) => a.id === assigning) : undefined;

  return (
    <Screen withBack>
      <HeroHeader
        withBack
        eyebrow="ROOMS & FLOORS"
        title="Your spaces"
        subtitle="What each part of your home uses, from the same logs as your whole-home total."
        variant="ocean"
      >
        <Segmented
          onDark
          style={s.periods}
          value={period}
          onChange={setPeriod}
          options={SPACE_PERIODS.map((item) => ({ key: item.key, label: item.label }))}
        />
        <GlassPanel style={s.summary}>
          <View
            style={s.flex}
            accessible
            accessibilityLabel={`Whole home ${phrase}: ${formatEnergy(home.kWh)}, ${formatCost(home.cost, settings.currency)}. ${coverageText(home)}`}
          >
            <Text style={s.summaryLabel}>Whole home · {phrase}</Text>
            <Text style={s.summaryValue}>{formatEnergy(home.kWh)}</Text>
            <Text style={s.summarySub}>{formatCost(home.cost, settings.currency)} · {coverageText(home)}</Text>
          </View>
          <BasisPill basis={homeBasis} onDark />
        </GlassPanel>
      </HeroHeader>

      {!hasSpaces ? (
        <View style={s.body}>
          <Card title="Split your home into rooms" subtitle="Optional, and you can change it any time" icon="floor-plan" tone="info">
            <Text style={s.paragraph}>
              Name rooms any way you like (Living room, Hall, Kid’s room) and put each device in one. SaveVolt then shows what
              each room uses, worked out from the same logs as your whole-home numbers.
            </Text>
            <View style={s.buttonStack}>
              <Button label="Add your first room" icon="plus" onPress={() => openAddRoom()} full />
              <Button label="Add a floor" variant="ghost" icon="layers-outline" onPress={() => setFloorForm({ mode: 'add', name: '', error: null })} full hint="Floors group rooms; also optional" />
            </View>
          </Card>
        </View>
      ) : (
        <>
          <View style={s.toolbar}>
            <Button label="Add room" icon="plus" size="sm" onPress={() => openAddRoom()} />
            <Button label="Add floor" icon="layers-plus" size="sm" variant="secondary" onPress={() => setFloorForm({ mode: 'add', name: '', error: null })} />
          </View>

          {breakdown.floors.length > 0 ? (
            breakdown.floors.map(renderFloor)
          ) : (
            <>
              <SectionHeader title="Rooms" subtitle={`${rooms.length} room${rooms.length === 1 ? '' : 's'} · ${phrase}`} />
              <View style={s.roomList}>{breakdown.rooms.map(renderRoom)}</View>
            </>
          )}

          {breakdown.unassigned || breakdown.removed || showUnexplained ? (
            <SectionHeader title="The rest of the home" subtitle="Usage that is not in one of your rooms" />
          ) : null}
          <View style={s.roomList}>
            {breakdown.unassigned ? (
              <Card
                title="Unassigned devices"
                subtitle={unassignedNow.length > 0
                  ? `${unassignedNow.length} device${unassignedNow.length === 1 ? '' : 's'} not in a room · ${formatEnergy(breakdown.unassigned.kWh)} ${phrase}`
                  : `${formatEnergy(breakdown.unassigned.kWh)} ${phrase}, from before these devices had a room`}
                icon="help-box-outline"
                tone="neutral"
              >
                <BasisPill basis={basisOf(breakdown.unassigned)} />
                {unassignedNow.map((appliance, index) => (
                  <ListRow
                    key={`loose-${appliance.id}`}
                    icon={categoryMeta(appliance.category).icon}
                    tone={categoryMeta(appliance.category).tone}
                    title={appliance.name}
                    subtitle="Tap to choose its room"
                    hint="Opens the room picker"
                    onPress={() => setAssigning(appliance.id)}
                    last={index === unassignedNow.length - 1}
                  />
                ))}
              </Card>
            ) : null}

            {breakdown.removed ? (
              <Card padded>
                <ListRow
                  icon="delete-clock-outline"
                  tone="neutral"
                  title="Removed room"
                  subtitle="History from rooms you deleted"
                  right={(
                    <View style={s.rowRight}>
                      <Text style={s.rowValue}>{formatEnergy(breakdown.removed.kWh)}</Text>
                      <BasisPill basis={basisOf(breakdown.removed)} />
                    </View>
                  )}
                  last
                />
              </Card>
            ) : null}

            {showUnexplained ? (
              <Card padded>
                <ListRow
                  icon="gauge"
                  tone="accent"
                  title="Not explained by your devices"
                  subtitle={unexplained.kWh > 0
                    ? 'Your meter measured more than your devices’ hours add up to'
                    : 'Your devices’ hours add up to more than your meter measured'}
                  right={(
                    <View style={s.rowRight}>
                      <Text style={s.rowValue}>{signedEnergy(unexplained.kWh)}</Text>
                      <BasisPill basis="meter" />
                    </View>
                  )}
                  last
                />
              </Card>
            ) : null}
          </View>

          <Text style={s.footnote}>
            Rooms{breakdown.unassigned ? ', unassigned devices' : ''}{breakdown.removed ? ', removed rooms' : ''}
            {showUnexplained ? ' and the meter gap' : ''} add up to the whole-home total.
          </Text>
        </>
      )}

      {/* Add / edit room */}
      <Sheet
        visible={Boolean(roomForm)}
        onClose={() => setRoomForm(null)}
        title={roomForm?.mode === 'edit' ? `Edit ${editingRoom?.name ?? 'room'}` : 'New room'}
        subtitle={roomForm?.mode === 'edit' ? undefined : 'Any name works: Living room, Hall, Dining, Kid’s room…'}
        footer={roomForm ? (
          <View style={s.buttonStack}>
            <Button label={roomForm.mode === 'add' ? 'Add room' : 'Save changes'} icon="check" onPress={saveRoom} loading={saving} full />
            {roomForm.mode === 'edit' && roomForm.roomId ? (
              <Button
                label="Delete room…"
                variant="danger"
                icon="trash-can-outline"
                size="sm"
                full
                onPress={() => { const id = roomForm.roomId!; setRoomForm(null); setDeleting({ roomId: id, moveTo: null }); }}
              />
            ) : null}
          </View>
        ) : null}
      >
        {roomForm ? (
          <>
            <TextField
              label="Room name"
              value={roomForm.name}
              onChangeText={(name) => setRoomForm((form) => (form ? { ...form, name, error: null } : form))}
              placeholder="e.g. Living room"
              maxLength={MAX_SPACE_NAME + 10}
              autoCapitalize="words"
              returnKeyType="done"
              onSubmitEditing={saveRoom}
              error={roomForm.error}
            />
            {sortedFloors.length > 0 ? (
              <View style={s.formGroup}>
                <Text style={s.formLabel}>Floor</Text>
                <View style={s.wrap} accessibilityRole="radiogroup" accessibilityLabel="Floor">
                  <Chip label="No floor" selected={!roomForm.floorId} onPress={() => setRoomForm((form) => (form ? { ...form, floorId: undefined, error: null } : form))} />
                  {sortedFloors.map((floor) => (
                    <Chip
                      key={`form-floor-${floor.id}`}
                      label={floor.name}
                      icon="layers-outline"
                      selected={roomForm.floorId === floor.id}
                      onPress={() => setRoomForm((form) => (form ? { ...form, floorId: floor.id, error: null } : form))}
                    />
                  ))}
                </View>
              </View>
            ) : null}
            <View style={s.formGroup}>
              <Text style={s.formLabel}>Icon</Text>
              <View style={s.iconGrid} accessibilityRole="radiogroup" accessibilityLabel="Room icon">
                {ROOM_ICONS.map((item) => {
                  const selected = (roomForm.icon || '') === item.name;
                  return (
                    <AccessibleTouchable
                      key={`icon-${item.name}`}
                      label={`${item.label} icon`}
                      role="radio"
                      accessibilityState={{ selected, checked: selected }}
                      onPress={() => setRoomForm((form) => (form ? { ...form, icon: selected ? undefined : item.name } : form))}
                      style={[s.iconChoice, selected && s.iconChoiceSelected]}
                    >
                      <Icon name={item.name} size={22} color={selected ? colors.onPrimary : colors.textSecondary} accessible={false} importantForAccessibility="no" />
                    </AccessibleTouchable>
                  );
                })}
              </View>
            </View>
          </>
        ) : null}
      </Sheet>

      {/* Delete room */}
      <Sheet
        visible={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={`Delete ${deletingRoom?.name ?? 'room'}?`}
        subtitle="Its past days stay in your totals and show as “Removed room”."
        footer={(
          <View style={s.buttonStack}>
            <Button label="Delete room" variant="danger" icon="trash-can-outline" onPress={confirmDeleteRoom} loading={saving} full />
            <Button label="Keep room" variant="ghost" size="sm" onPress={() => setDeleting(null)} full />
          </View>
        )}
      >
        {deleting && deletingRoom ? (
          <>
            {deletingCount > 0 ? (
              <View style={s.formGroup}>
                <Text style={s.formLabel}>
                  Its {deletingCount} device{deletingCount === 1 ? '' : 's'} will…
                </Text>
                <View style={s.wrap} accessibilityRole="radiogroup" accessibilityLabel="Where its devices go">
                  <Chip label="Have no room" selected={!deleting.moveTo} onPress={() => setDeleting({ ...deleting, moveTo: null })} />
                  {sortRooms(rooms, floors).filter((room) => room.id !== deletingRoom.id).map((room) => (
                    <Chip
                      key={`move-${room.id}`}
                      label={`Move to ${room.name}`}
                      icon={room.icon || DEFAULT_ROOM_ICON}
                      selected={deleting.moveTo === room.id}
                      onPress={() => setDeleting({ ...deleting, moveTo: room.id })}
                    />
                  ))}
                </View>
              </View>
            ) : (
              <Text style={s.paragraph}>This room has no devices.</Text>
            )}
            <Text style={s.paragraph}>
              Goals and challenges for this room will cover {deletingFloorName ?? 'the whole home'} instead, and its reminders
              become general reminders.
            </Text>
          </>
        ) : null}
      </Sheet>

      {/* Add / rename floor */}
      <Sheet
        visible={Boolean(floorForm)}
        onClose={() => setFloorForm(null)}
        title={floorForm?.mode === 'edit' ? 'Edit floor' : 'New floor'}
        subtitle={floorForm?.mode === 'edit' ? undefined : 'Floors group rooms, e.g. Ground floor, First floor, Basement.'}
        footer={floorForm ? (
          <View style={s.buttonStack}>
            <Button label={floorForm.mode === 'add' ? 'Add floor' : 'Save floor'} icon="check" onPress={saveFloor} loading={saving} full />
            {floorForm.mode === 'edit' && floorForm.floorId ? (
              <Button label="Delete floor…" variant="danger" icon="trash-can-outline" size="sm" full onPress={() => removeFloor(floorForm.floorId!)} />
            ) : null}
          </View>
        ) : null}
      >
        {floorForm ? (
          <TextField
            label="Floor name"
            value={floorForm.name}
            onChangeText={(name) => setFloorForm((form) => (form ? { ...form, name, error: null } : form))}
            placeholder="e.g. Ground floor"
            maxLength={MAX_SPACE_NAME + 10}
            autoCapitalize="words"
            returnKeyType="done"
            onSubmitEditing={saveFloor}
            error={floorForm.error}
          />
        ) : null}
      </Sheet>

      {/* Put an unassigned device in a room */}
      <Sheet
        visible={Boolean(assigningAppliance)}
        onClose={() => setAssigning(null)}
        title={`Where is ${assigningAppliance?.name ?? 'this device'}?`}
        subtitle="Its past days stay where they were; new days count in the room you pick."
      >
        {assigningAppliance ? (
          <RoomPicker value={null} onChange={(roomId) => assignTo(assigningAppliance.id, roomId)} />
        ) : null}
      </Sheet>
    </Screen>
  );
};

const createStyles = (c: ThemeColors) => StyleSheet.create({
  flex: { flex: 1 },
  periods: { marginTop: 18 },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  summaryLabel: { ...Typography.labelSmall, color: c.textOnDarkSub, textTransform: 'uppercase' },
  summaryValue: { ...Typography.displayMedium, color: c.textOnDark, fontVariant: ['tabular-nums'], marginTop: 2 },
  summarySub: { ...Typography.bodySmall, color: c.textOnDarkSub, marginTop: 2 },

  body: { paddingHorizontal: Spacing.page, marginTop: 18 },
  paragraph: { ...Typography.bodyMedium, color: c.textSecondary, lineHeight: 21 },
  buttonStack: { gap: 10, marginTop: 4 },
  toolbar: { flexDirection: 'row', gap: 10, paddingHorizontal: Spacing.page, marginTop: 18 },

  floorSection: { marginTop: 22 },
  floorHeader: { paddingHorizontal: Spacing.page, marginBottom: 8 },
  floorTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  floorTitle: { ...Typography.h2, color: c.text },
  floorMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 2 },
  floorActions: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 26, flexWrap: 'wrap' },
  linkButton: { paddingHorizontal: 8 },
  linkText: { ...Typography.label, color: c.primaryText },
  disabled: { opacity: 0.35 },
  emptyFloor: { gap: 10, alignItems: 'flex-start', paddingVertical: 4 },
  emptyFloorText: { ...Typography.bodySmall, color: c.textSecondary },

  roomList: { paddingHorizontal: Spacing.page, gap: 10 },
  roomCard: { overflow: 'hidden' },
  roomRow: { flexDirection: 'row', alignItems: 'flex-start' },
  roomMain: { flex: 1, padding: 14 },
  roomTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  roomName: { ...Typography.h3, color: c.text },
  roomMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 2 },
  roomValue: { alignItems: 'flex-end' },
  roomKwh: { ...Typography.statSmall, color: c.text, fontVariant: ['tabular-nums'] },
  roomCost: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 1 },
  shareBar: { marginTop: 12 },
  roomFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 },
  roomShare: { ...Typography.labelSmall, color: c.textSecondary },
  note: { ...Typography.bodySmall, color: c.textMuted, marginTop: 6, fontStyle: 'italic' },
  editButton: { width: 48, alignItems: 'center', paddingTop: 10, justifyContent: 'flex-start' },

  rowRight: { alignItems: 'flex-end', gap: 4 },
  rowValue: { ...Typography.statSmall, color: c.text, fontVariant: ['tabular-nums'] },
  footnote: { ...Typography.bodySmall, color: c.textMuted, paddingHorizontal: Spacing.page, marginTop: 16, textAlign: 'center' },

  formGroup: { gap: 8 },
  formLabel: { ...Typography.label, color: c.text },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  iconGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  iconChoice: {
    width: 48, height: 48, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center',
    backgroundColor: c.surfaceMuted, borderWidth: 1, borderColor: c.cardBorder,
  },
  iconChoiceSelected: { backgroundColor: c.primary, borderColor: c.primary },
});

export default RoomsScreen;
