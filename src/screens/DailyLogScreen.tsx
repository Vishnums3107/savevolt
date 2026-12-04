import React, { useEffect, useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { format } from 'date-fns';
import { useEnergy } from '../context/EnergyContext';
import { ThemeColors, useTheme, useThemedStyles } from '../context/ThemeContext';
import { Radius, Spacing, Typography } from '../theme';
import {
  AnimatedNumber, Button, Card, Chip, GlassPanel, HeroHeader, IconBubble, ListRow, Pill, Screen, SectionHeader,
  Segmented, Stepper, TextField, toast,
} from '../components/ui';
import EmptyState from '../components/EmptyState';
import AccessibleTouchable from '../components/AccessibleTouchable';
import BasisPill from '../components/BasisPill';
import {
  addDayKey, applianceDailyKwh, dayKey, defaultHours, isMeasured, meterDailyUsage, normalizeRecords, parseDayKey,
  profileDailyKwh, recordSource, toDayKey,
} from '../utils/analytics';
import { formatCost, formatEnergy } from '../utils/energy';
import { categoryMeta, formatHours } from '../utils/categoryMeta';
import { POINTS } from '../utils/gamification';
import { applianceLabel, NO_FLOOR, sortFloors, sortRooms, UNASSIGNED } from '../utils/spaces';
import { Appliance, Room, UsageRecord } from '../types';

type Mode = 'hours' | 'meter';

const SOURCE_LABEL: Record<string, string> = {
  logged: 'LOGGED', meter: 'METER', 'smart-plug': 'SMART PLUG', estimate: 'ESTIMATE',
};

/** Where a section's hours stand: saved as confirmed, still the usual-hours guess, or edited and not saved. */
type SectionState = 'logged' | 'estimate' | 'unsaved' | 'mixed';

interface LogSection {
  key: string;
  title: string;
  icon: string;
  appliances: Appliance[];
}

interface LogGroup {
  key: string;
  /** Floor heading; absent when the home has no floors (and for devices not in a room). */
  title?: string;
  sections: LogSection[];
}

interface DailyLogScreenProps {
  navigation: { navigate: (screen: string, params?: object) => void; goBack: () => void };
  /** roomId (optional): log just that room; the rest of the day keeps what it had. */
  route?: { params?: { mode?: Mode; date?: string; roomId?: string } };
}

const DailyLogScreen = ({ navigation, route }: DailyLogScreenProps) => {
  const {
    appliances, rooms, floors, usageRecords, meterReadings, settings, logDay, deleteUsageRecord, addMeterReading, deleteMeterReading,
  } = useEnergy(
    'appliances', 'rooms', 'floors', 'usageRecords', 'meterReadings', 'settings', 'logDay', 'deleteUsageRecord', 'addMeterReading',
    'deleteMeterReading',
  );
  const s = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const todayKey = dayKey(new Date());
  const [mode, setMode] = useState<Mode>(route?.params?.mode ?? 'hours');
  const [date, setDate] = useState<string>(route?.params?.date ?? todayKey);
  const [hours, setHours] = useState<Record<string, number>>({});
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState('');
  const [readingWhen, setReadingWhen] = useState<'now' | 'yesterday'>('now');
  const [readingNote, setReadingNote] = useState('');
  const [readingError, setReadingError] = useState<string | null>(null);
  const [roomFilter, setRoomFilter] = useState<string | null>(route?.params?.roomId ?? null);

  useEffect(() => {
    if (route?.params?.mode) setMode(route.params.mode);
    if (route?.params?.date) setDate(route.params.date);
  }, [route?.params?.mode, route?.params?.date]);

  useEffect(() => {
    setRoomFilter(route?.params?.roomId ?? null);
  }, [route?.params?.roomId]);

  // The same record logDay updates when this day is saved
  const existing = useMemo<UsageRecord | undefined>(
    () => normalizeRecords(usageRecords.filter((r) => toDayKey(r.date) === date))[0],
    [usageRecords, date],
  );

  // The saved hours for this day, or the usual hours when it has not been logged yet
  const loadedHours = useMemo(() => {
    const base = defaultHours(appliances);
    return existing?.applianceHours ? { ...base, ...existing.applianceHours } : base;
  }, [existing, appliances]);

  useEffect(() => {
    setHours(loadedHours);
    setNote(existing?.note ?? '');
  }, [date, existing, loadedHours]);

  const days = useMemo(() => Array.from({ length: 14 }, (_, i) => addDayKey(todayKey, -i)), [todayKey]);
  const loggedDays = useMemo(() => new Set(usageRecords.filter(isMeasured).map((r) => toDayKey(r.date))), [usageRecords]);

  const room = roomFilter ? rooms.find((r) => r.id === roomFilter) : undefined;
  // Room-only mode logs just this room's devices; the whole-home log keeps saving every device
  const visible = useMemo(
    () => (room ? appliances.filter((a) => a.roomId === room.id) : appliances),
    [appliances, room],
  );

  const dayMeasured = Boolean(existing && isMeasured(existing));
  // Same rule as logDay: an earlier full log confirmed every device it had, a room log its own list
  const confirmedIds = useMemo(() => new Set<string>(existing && isMeasured(existing) && existing.applianceHours
    ? existing.confirmedAppliances ?? Object.keys(existing.applianceHours)
    : []), [existing]);
  const partialDay = dayMeasured && Boolean(existing?.confirmedAppliances);

  // Rooms that have devices to log, in floor → room order
  const roomGroups = useMemo(() => sortRooms(rooms, floors)
    .map((r) => ({ room: r, members: appliances.filter((a) => a.roomId === r.id) }))
    .filter((entry) => entry.members.length > 0), [rooms, floors, appliances]);
  const isConfirmed = (members: Appliance[]) => members.length > 0 && members.every((a) => confirmedIds.has(a.id));
  const confirmedRooms = roomGroups.filter((entry) => isConfirmed(entry.members));

  // Whole-home mode groups devices floor → room, with devices not in a room last
  const groups = useMemo<LogGroup[]>(() => {
    if (roomGroups.length === 0) return [];
    const floorIds = new Set(floors.map((f) => f.id));
    const sectionOf = ({ room: r, members }: { room: Room; members: Appliance[] }): LogSection => ({
      key: `room-${r.id}`, title: r.name, icon: r.icon || 'door', appliances: members,
    });
    const result: LogGroup[] = [];
    if (floors.length > 0) {
      sortFloors(floors).forEach((floor) => {
        const sections = roomGroups.filter((entry) => entry.room.floorId === floor.id).map(sectionOf);
        if (sections.length > 0) result.push({ key: `floor-${floor.id}`, title: floor.name, sections });
      });
      const loose = roomGroups.filter((entry) => !entry.room.floorId || !floorIds.has(entry.room.floorId)).map(sectionOf);
      if (loose.length > 0) result.push({ key: NO_FLOOR, title: 'No floor', sections: loose });
    } else {
      result.push({ key: 'rooms', sections: roomGroups.map(sectionOf) });
    }
    const roomIds = new Set(rooms.map((r) => r.id));
    const unassigned = appliances.filter((a) => !a.roomId || !roomIds.has(a.roomId));
    if (unassigned.length > 0) {
      result.push({
        key: UNASSIGNED,
        sections: [{ key: `section-${UNASSIGNED}`, title: 'Not in a room', icon: 'home-outline', appliances: unassigned }],
      });
    }
    return result;
  }, [roomGroups, floors, rooms, appliances]);

  const kwhOf = (list: Appliance[]) => list.reduce((sum, a) => sum + applianceDailyKwh(a, hours[a.id] ?? 0), 0);
  const sectionState = (list: Appliance[]): SectionState => {
    if (list.some((a) => (hours[a.id] ?? 0) !== (loadedHours[a.id] ?? 0))) return 'unsaved';
    return isConfirmed(list) ? 'logged' : 'estimate';
  };
  const groupState = (group: LogGroup): SectionState => {
    const states = new Set(group.sections.map((section) => sectionState(section.appliances)));
    if (states.has('unsaved')) return 'unsaved';
    return states.size === 1 ? [...states][0] : 'mixed';
  };

  const baseline = profileDailyKwh(visible);
  const total = kwhOf(visible);
  // The meter measures the whole home, so a single room always shows its own hours
  const metered = existing?.source === 'meter' && !room;
  const dayTotal = metered ? existing!.totalConsumption : total;
  const diff = baseline - dayTotal;
  const changed = existing?.applianceHours
    ? visible.some((a) => (existing.applianceHours![a.id] ?? 0) !== (hours[a.id] ?? 0)) || (existing.note ?? '') !== note
    : true;
  const roomSaved = room ? isConfirmed(visible) : false;

  const meterUsage = useMemo(() => meterDailyUsage(meterReadings), [meterReadings]);
  const sortedReadings = useMemo(() => [...meterReadings].sort((a, b) => b.takenAt.localeCompare(a.takenAt)), [meterReadings]);
  const lastReading = sortedReadings[0];

  const dayPhrase = date === todayKey ? 'today' : date === addDayKey(todayKey, -1) ? 'yesterday' : format(parseDayKey(date), 'EEE d MMM');

  if (appliances.length === 0 && mode === 'hours') {
    return (
      <Screen statusBar="surface" withBack>
        <EmptyState
          icon="📝"
          title="Nothing to log yet"
          body="Add the appliances in your home first. Then each day you can confirm how long they actually ran, and SaveVolt measures your real savings."
          primaryAction={{ label: 'Add an appliance', onPress: () => navigation.navigate('AddAppliance') }}
          secondaryAction={{ label: 'Enter a meter reading instead', onPress: () => setMode('meter') }}
        />
      </Screen>
    );
  }

  if (mode === 'hours' && roomFilter && (!room || visible.length === 0)) {
    return (
      <Screen statusBar="surface" withBack>
        <EmptyState
          icon={room ? '🚪' : '🔍'}
          title={room ? `Nothing to log in ${room.name}` : 'This room no longer exists'}
          body={room
            ? 'Put a device in this room first. Until then you can log the whole home.'
            : 'It may have been deleted. You can still log every device in your home.'}
          primaryAction={room
            ? { label: 'Add an appliance here', onPress: () => navigation.navigate('AddAppliance', { roomId: room.id }) }
            : { label: 'Log the whole home', onPress: () => setRoomFilter(null) }}
          secondaryAction={room ? { label: 'Log the whole home', onPress: () => setRoomFilter(null) } : undefined}
        />
      </Screen>
    );
  }

  const save = async () => {
    setSaving(true);
    try {
      const wasLogged = dayMeasured;
      if (room) await logDay(date, hours, note, { roomId: room.id });
      else await logDay(date, hours, note);
      const saved = baseline - total;
      const usual = room ? `${room.name}'s usual day` : 'your usual day';
      const message = saved > 0.05
        ? `Saved! ${formatEnergy(saved)} below ${usual} (${formatCost(saved * settings.electricityRate, settings.currency)}).`
        : saved < -0.05 ? `Saved. ${formatEnergy(-saved)} above ${usual}.` : `Saved. Right on ${usual}.`;
      if (!wasLogged) toast.reward(`${message} +${POINTS.dailyLog} pts`);
      else toast.success(message);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save this day.');
    } finally {
      setSaving(false);
    }
  };

  const removeLog = () => {
    if (!existing) return;
    Alert.alert('Delete this log?', `Remove what you logged for ${format(parseDayKey(date), 'EEEE d MMMM')}?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => deleteUsageRecord(existing.id).then(() => toast.info('Log deleted')) },
    ]);
  };

  const saveReading = async () => {
    const value = Number.parseFloat(reading.replace(',', '.'));
    const takenAt = new Date();
    if (readingWhen === 'yesterday') {
      takenAt.setDate(takenAt.getDate() - 1);
      takenAt.setHours(20, 0, 0, 0);
    }
    setSaving(true);
    setReadingError(null);
    try {
      const { daysUpdated } = await addMeterReading({ value, takenAt: takenAt.toISOString(), note: readingNote });
      setReading('');
      setReadingNote('');
      toast.reward(daysUpdated > 0
        ? `Reading saved. ${daysUpdated} day${daysUpdated === 1 ? '' : 's'} now use real meter data. +${POINTS.meterReading} pts`
        : `First reading saved. Add another tomorrow to measure a full day. +${POINTS.meterReading} pts`);
    } catch (error) {
      setReadingError(error instanceof Error ? error.message : 'Could not save the reading.');
    } finally {
      setSaving(false);
    }
  };

  const removeReading = (id: string, value: number) => {
    Alert.alert('Delete reading?', `Remove the ${value} kWh reading? Days it measured go back to your logs.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => deleteMeterReading(id) },
    ]);
  };

  const dateLabel = date === todayKey ? 'Today' : date === addDayKey(todayKey, -1) ? 'Yesterday' : format(parseDayKey(date), 'EEE d MMM');
  const roomsSummary = confirmedRooms.length === 0
    ? `No room logged for ${dayPhrase} yet. Pick one to log it on its own.`
    : confirmedRooms.length === roomGroups.length
      ? `Every room is logged for ${dayPhrase}.`
      : `Logged for ${dayPhrase}: ${confirmedRooms.map((entry) => entry.room.name).join(', ')}.`;
  const saveLabel = room
    ? roomSaved ? (changed ? `Update ${room.name}` : 'Saved') : `Save ${room.name}`
    : dayMeasured ? (partialDay ? 'Save the whole day' : changed ? 'Update log' : 'Saved') : `Save ${dayPhrase}`;
  const saveDisabled = room ? roomSaved && !changed : dayMeasured && !partialDay && !changed;

  const renderDevice = (appliance: Appliance) => {
    const h = hours[appliance.id] ?? 0;
    const usual = appliance.isActive ? appliance.hoursPerDay : 0;
    const meta = categoryMeta(appliance.category);
    const kWh = applianceDailyKwh(appliance, h);
    const delta = applianceDailyKwh(appliance, usual) - kWh;
    // Two rooms can each have a "Fan": the room keeps the stepper's spoken label unique
    const spoken = applianceLabel(appliance, rooms);
    return (
      <Card key={appliance.id} style={s.deviceCard}>
        <View style={s.deviceTop}>
          <IconBubble icon={meta.icon} tone={meta.tone} size={42} />
          <View style={s.deviceInfo}>
            <Text style={s.deviceName} numberOfLines={1}>{appliance.name}</Text>
            <Text style={s.deviceMeta}>
              {appliance.quantity > 1 ? `${appliance.quantity} × ` : ''}{appliance.powerRating} W · usually {formatHours(usual)}
            </Text>
          </View>
          <View style={s.deviceKwh}>
            <Text style={s.deviceKwhValue}>{formatEnergy(kWh)}</Text>
            {Math.abs(delta) >= 0.01 ? (
              <Text style={[s.deviceDelta, { color: delta > 0 ? colors.primaryText : colors.warning }]}>
                {delta > 0 ? '−' : '+'}{formatEnergy(Math.abs(delta))}
              </Text>
            ) : null}
          </View>
        </View>
        <View style={s.deviceControls}>
          <Stepper
            label={`Hours ${spoken} ran`}
            value={h}
            step={appliance.hoursPerDay >= 24 ? 1 : 0.25}
            min={0}
            max={24}
            format={formatHours}
            onChange={(value) => setHours((prev) => ({ ...prev, [appliance.id]: value }))}
          />
          <View style={s.quick}>
            <Chip label="Off" selected={h === 0} onPress={() => setHours((prev) => ({ ...prev, [appliance.id]: 0 }))} />
            <Chip label="Usual" selected={h === usual && usual > 0} onPress={() => setHours((prev) => ({ ...prev, [appliance.id]: appliance.hoursPerDay }))} />
          </View>
        </View>
      </Card>
    );
  };

  // "Not saved" is not a data basis, so it gets its own pill; the rest say where the numbers come from
  const statePill = (state: SectionState) => (state === 'unsaved'
    ? <Pill label="Not saved" tone="warning" icon="pencil-outline" />
    : <BasisPill basis={state} />);
  const stateWords: Record<SectionState, string> = {
    logged: 'logged', estimate: 'usual hours, not logged yet', unsaved: 'changed, not saved yet', mixed: 'partly logged',
  };

  return (
    <Screen withBack>
      <HeroHeader
        withBack
        eyebrow="DAILY LOG"
        title={mode === 'hours' ? (room ? `Logging ${room.name}` : `${dateLabel}'s energy`) : 'Meter reading'}
        subtitle={mode === 'hours'
          ? room
            ? `${dateLabel}: set how long each device in this room ran. Other rooms keep what they already have for the day.`
            : 'Adjust how long each device actually ran. SaveVolt compares it with your usual day.'
          : 'Read the kWh counter on your electricity meter. Two readings give real usage for every day between them.'}
        variant={mode === 'hours' ? 'volt' : 'ocean'}
      >
        <Segmented
          onDark
          style={s.modeSwitch}
          value={mode}
          onChange={setMode}
          options={[{ key: 'hours', label: 'Device hours' }, { key: 'meter', label: 'Meter reading' }]}
        />
        {mode === 'hours' ? (
          <GlassPanel style={s.summary}>
            <View style={s.summaryMain}>
              <AnimatedNumber value={dayTotal} format={formatEnergy} style={s.summaryValue} />
              <Text style={s.summaryLabel}>
                {metered
                  ? 'measured by your meter'
                  : `vs ${formatEnergy(baseline)} on a usual day${room ? ` in ${room.name}` : ''}`}
              </Text>
            </View>
            <View style={[s.deltaPill, { backgroundColor: diff >= 0 ? colors.primary : colors.warning }]}>
              <Text style={s.deltaText}>
                {Math.abs(diff) < 0.05 ? 'Usual' : `${diff > 0 ? '−' : '+'}${formatEnergy(Math.abs(diff))}`}
              </Text>
            </View>
          </GlassPanel>
        ) : null}
      </HeroHeader>

      {mode === 'hours' ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.days}>
            {days.map((key) => {
              const selected = key === date;
              const logged = loggedDays.has(key);
              const d = parseDayKey(key);
              return (
                <AccessibleTouchable
                  key={key}
                  label={`${format(d, 'EEEE d MMMM')}${logged ? ', logged' : ''}`}
                  role="radio"
                  accessibilityState={{ selected }}
                  onPress={() => setDate(key)}
                  style={[s.day, selected && s.daySelected]}
                >
                  <Text style={[s.dayName, selected && s.dayTextSelected]}>{key === todayKey ? 'Today' : format(d, 'EEE')}</Text>
                  <Text style={[s.dayNum, selected && s.dayTextSelected]}>{format(d, 'd')}</Text>
                  <View style={[s.dayDot, logged && { backgroundColor: selected ? colors.onPrimary : colors.primary }]} />
                </AccessibleTouchable>
              );
            })}
          </ScrollView>

          {existing ? (
            <View style={s.statusRow}>
              <Pill label={SOURCE_LABEL[recordSource(existing)]} tone={isMeasured(existing) ? 'primary' : 'neutral'} icon="check" />
              <Text style={s.statusText}>
                {room
                  ? roomSaved ? `${room.name} is logged for this day. Changes update it.` : dayMeasured
                    ? `Other rooms are logged for this day. Saving adds ${room.name}.`
                    : 'Saving logs this room; the rest of the day stays at usual hours.'
                  : metered ? 'The meter sets this day\'s total; hours show where it went.'
                    : partialDay ? 'Some rooms are logged. Saving here confirms every device.'
                      : 'Already logged. Changes update it.'}
              </Text>
            </View>
          ) : null}

          {roomGroups.length > 0 ? (
            <View style={s.roomStrip}>
              <Text style={s.roomStripText}>{roomsSummary}</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={s.roomChips}
                accessibilityRole="radiogroup"
                accessibilityLabel="What to log"
              >
                <Chip key="log-whole-home" label="Whole home" icon="home-outline" selected={!room} onPress={() => setRoomFilter(null)} />
                {roomGroups.map(({ room: r, members }) => (
                  <Chip
                    key={`log-room-${r.id}`}
                    label={r.name}
                    icon={isConfirmed(members) ? 'check-circle' : r.icon || 'door'}
                    selected={room?.id === r.id}
                    onPress={() => setRoomFilter(r.id)}
                  />
                ))}
              </ScrollView>
            </View>
          ) : null}

          <SectionHeader
            title={room ? `Devices in ${room.name}` : 'Devices'}
            subtitle={`${visible.filter((a) => (hours[a.id] ?? 0) > 0).length} of ${visible.length} ran`}
            action={{ label: 'Reset to usual', onPress: () => setHours((prev) => ({ ...prev, ...defaultHours(visible) })) }}
          />
          {rooms.length === 0 ? (
            <Button
              label="Sort devices into rooms"
              variant="ghost"
              size="sm"
              icon="floor-plan"
              hint="Optional: log one room at a time and see what each room uses"
              onPress={() => navigation.navigate('Rooms')}
              style={s.roomsEntry}
            />
          ) : null}
          {room || groups.length === 0 ? (
            <View style={s.list}>{visible.map(renderDevice)}</View>
          ) : (
            <View style={s.list}>
              {groups.map((group) => {
                const groupKwh = kwhOf(group.sections.flatMap((section) => section.appliances));
                const gState = groupState(group);
                return (
                  <View key={group.key} style={s.group}>
                    {group.title ? (
                      <View
                        style={s.floorHead}
                        accessible
                        accessibilityRole="header"
                        accessibilityLabel={`${group.title}: ${formatEnergy(groupKwh)}, ${stateWords[gState]}`}
                      >
                        <Text style={s.floorTitle}>{group.title}</Text>
                        <View style={s.headRight}>
                          {statePill(gState)}
                          <Text style={s.floorKwh}>{formatEnergy(groupKwh)}</Text>
                        </View>
                      </View>
                    ) : null}
                    {group.sections.map((section) => {
                      const sectionKwh = kwhOf(section.appliances);
                      const ran = section.appliances.filter((a) => (hours[a.id] ?? 0) > 0).length;
                      const state = sectionState(section.appliances);
                      return (
                        <View key={section.key} style={s.section}>
                          <View
                            style={s.sectionHead}
                            accessible
                            accessibilityRole="header"
                            accessibilityLabel={`${section.title}: ${formatEnergy(sectionKwh)}, ${ran} of ${section.appliances.length} ran, ${stateWords[state]}`}
                          >
                            <IconBubble icon={section.icon} tone="neutral" size={32} />
                            <View style={s.sectionText}>
                              <Text style={s.sectionTitle} numberOfLines={1}>{section.title}</Text>
                              <Text style={s.sectionMeta}>{ran} of {section.appliances.length} ran</Text>
                            </View>
                            <View style={s.sectionRight}>
                              <Text style={s.sectionKwh}>{formatEnergy(sectionKwh)}</Text>
                              {statePill(state)}
                            </View>
                          </View>
                          {section.appliances.map(renderDevice)}
                        </View>
                      );
                    })}
                  </View>
                );
              })}
            </View>
          )}

          <View style={s.footer}>
            <TextField
              label="Note (optional)"
              placeholder="e.g. Guests over, hot day, worked from home"
              value={note}
              onChangeText={setNote}
              maxLength={200}
            />
            <Button
              label={saveLabel}
              icon="check-circle-outline"
              onPress={save}
              loading={saving}
              disabled={saveDisabled}
              full
              size="lg"
            />
            {existing ? (
              <Button
                label={room ? "Delete this day's log (all rooms)" : "Delete this day's log"}
                variant="danger"
                icon="trash-can-outline"
                onPress={removeLog}
                full
                size="sm"
              />
            ) : null}
          </View>
        </>
      ) : (
        <View style={s.meter}>
          <Card title="New reading" subtitle={lastReading ? `Last: ${lastReading.value} kWh on ${format(new Date(lastReading.takenAt), 'd MMM, HH:mm')}` : 'Your first reading starts the count.'} icon="counter" tone="info">
            <View style={s.meterForm}>
              <TextField
                label="Meter shows"
                placeholder={lastReading ? String(lastReading.value) : 'e.g. 15234.6'}
                keyboardType="decimal-pad"
                value={reading}
                onChangeText={(text) => { setReading(text); setReadingError(null); }}
                suffix="kWh"
                error={readingError}
                hint="Use the main kWh register. Ignore digits after a red mark or decimal point if unsure."
              />
              <Text style={s.fieldLabel}>Taken</Text>
              <View style={s.quick}>
                <Chip label="Just now" selected={readingWhen === 'now'} onPress={() => setReadingWhen('now')} />
                <Chip label="Yesterday evening" selected={readingWhen === 'yesterday'} onPress={() => setReadingWhen('yesterday')} />
              </View>
              <TextField label="Note (optional)" value={readingNote} onChangeText={setReadingNote} maxLength={120} placeholder="e.g. after holiday" />
              <Button label="Save reading" icon="content-save-outline" onPress={saveReading} loading={saving} disabled={!reading.trim()} full />
            </View>
          </Card>

          {meterUsage.size > 0 ? (
            <Card title="Measured days" subtitle="Usage between your readings, spread evenly over the days" icon="chart-timeline-variant" tone="primary">
              {[...meterUsage.entries()].reverse().slice(0, 10).map(([key, kWh], i, list) => (
                <ListRow
                  key={key}
                  title={format(parseDayKey(key), 'EEEE d MMM')}
                  subtitle={formatCost(kWh * settings.electricityRate, settings.currency)}
                  right={<Text style={s.rowValue}>{formatEnergy(kWh)}</Text>}
                  last={i === list.length - 1}
                />
              ))}
            </Card>
          ) : null}

          {sortedReadings.length > 0 ? (
            <Card title="Reading history" icon="history" tone="neutral">
              {sortedReadings.map((r, i) => (
                <ListRow
                  key={r.id}
                  title={`${r.value.toLocaleString()} kWh`}
                  subtitle={`${format(new Date(r.takenAt), 'EEE d MMM yyyy, HH:mm')}${r.note ? ` · ${r.note}` : ''}`}
                  right={(
                    <AccessibleTouchable label={`Delete reading ${r.value}`} onPress={() => removeReading(r.id, r.value)} style={s.iconButton}>
                      <Text style={s.deleteText}>Delete</Text>
                    </AccessibleTouchable>
                  )}
                  last={i === sortedReadings.length - 1}
                />
              ))}
            </Card>
          ) : (
            <Card title="How it works" icon="information-outline" tone="info">
              <Text style={s.help}>
                1. Find the kWh number on your electricity meter (it only ever goes up).{'\n'}
                2. Enter it here now, and again tomorrow at about the same time.{'\n'}
                3. SaveVolt turns the difference into real usage for each day, replacing estimates in your trends, goals and challenges.
              </Text>
            </Card>
          )}
        </View>
      )}
    </Screen>
  );
};

const createStyles = (c: ThemeColors) => StyleSheet.create({
  modeSwitch: { marginTop: 18 },
  summary: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  summaryMain: { flex: 1 },
  summaryValue: { ...Typography.displayMedium, color: c.textOnDark, fontVariant: ['tabular-nums'] },
  summaryLabel: { ...Typography.bodySmall, color: c.textOnDarkSub, marginTop: 2 },
  deltaPill: { borderRadius: Radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
  deltaText: { ...Typography.label, color: c.onPrimary },

  days: { paddingHorizontal: Spacing.page, paddingTop: 16, gap: 8 },
  day: {
    width: 58, paddingVertical: 10, borderRadius: Radius.lg, alignItems: 'center', backgroundColor: c.card,
    borderWidth: 1, borderColor: c.cardBorder,
  },
  daySelected: { backgroundColor: c.primary, borderColor: c.primary },
  dayName: { ...Typography.labelSmall, color: c.textSecondary },
  dayNum: { ...Typography.h2, color: c.text, marginTop: 2 },
  dayTextSelected: { color: c.onPrimary },
  dayDot: { width: 6, height: 6, borderRadius: 3, marginTop: 4, backgroundColor: 'transparent' },

  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: Spacing.page, marginTop: 14 },
  statusText: { flex: 1, ...Typography.bodySmall, color: c.textSecondary },

  roomStrip: { marginTop: 14, gap: 8 },
  roomStripText: { ...Typography.bodySmall, color: c.textSecondary, paddingHorizontal: Spacing.page },
  roomChips: { paddingHorizontal: Spacing.page, gap: 8 },
  roomsEntry: { alignSelf: 'flex-start', marginHorizontal: Spacing.page, marginTop: -6, marginBottom: 6 },

  list: { paddingHorizontal: Spacing.page, gap: 10 },
  group: { gap: 10 },
  floorHead: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    marginTop: 8, paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.divider,
  },
  floorTitle: { ...Typography.overline, color: c.textSecondary, flex: 1 },
  floorKwh: { ...Typography.label, color: c.text, fontVariant: ['tabular-nums'] },
  headRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  section: { gap: 10 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  sectionText: { flex: 1 },
  sectionTitle: { ...Typography.h3, color: c.text },
  sectionMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 1 },
  sectionRight: { alignItems: 'flex-end', gap: 4 },
  sectionKwh: { ...Typography.statSmall, color: c.text, fontVariant: ['tabular-nums'] },
  deviceCard: { padding: 14 },
  deviceTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  deviceInfo: { flex: 1 },
  deviceName: { ...Typography.h3, color: c.text },
  deviceMeta: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 2 },
  deviceKwh: { alignItems: 'flex-end' },
  deviceKwhValue: { ...Typography.statSmall, color: c.text, fontVariant: ['tabular-nums'] },
  deviceDelta: { ...Typography.labelSmall, marginTop: 2 },
  deviceControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, gap: 8 },
  quick: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },

  footer: { paddingHorizontal: Spacing.page, marginTop: 20, gap: 12 },

  meter: { paddingHorizontal: Spacing.page, marginTop: 18, gap: 14 },
  meterForm: { gap: 14 },
  fieldLabel: { ...Typography.label, color: c.text, marginBottom: -6 },
  rowValue: { ...Typography.statSmall, color: c.text },
  iconButton: { paddingHorizontal: 8 },
  deleteText: { ...Typography.label, color: c.dangerText },
  help: { ...Typography.bodyMedium, color: c.textSecondary, lineHeight: 22 },
});

export default DailyLogScreen;
