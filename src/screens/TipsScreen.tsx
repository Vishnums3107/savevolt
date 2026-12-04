import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Alert, RefreshControl, TextInput } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import LinearGradient from 'react-native-linear-gradient';
import { useEnergy } from '../context/EnergyContext';
import { useTheme, useThemedStyles, ThemeColors } from '../context/ThemeContext';
import AccessibleTouchable from '../components/AccessibleTouchable';
import EmptyState from '../components/EmptyState';
import FocusAwareStatusBar from '../components/FocusAwareStatusBar';
import { SkeletonCard } from '../components/Skeleton';
import WeatherWidget from '../components/WeatherWidget';
import { EnergyTip } from '../types';
import { formatEnergy } from '../utils/energy';
import { speakEnergyTip, stopSpeaking } from '../utils/voice';
import { Typography, Spacing, Radius, Shadows } from '../theme';
import ScopePicker from '../components/ScopePicker';
import BasisPill from '../components/BasisPill';
import { Pill } from '../components/ui';
import { HOME_SCOPE, normalizeScope, scopeLabel } from '../utils/spaces';
import { inTipScope, tipRoom } from '../utils/tipsScope';

type Priority = EnergyTip['priority'];


const CATEGORIES = ['All', 'Favorites', 'Cooling', 'Heating', 'Kitchen', 'Behavior', 'Lighting'] as const;
type CategoryFilter = (typeof CATEGORIES)[number];

const PRIORITY_GROUPS: { priority: Priority; title: string }[] = [
  { priority: 'high', title: 'High Priority' },
  { priority: 'medium', title: 'Medium Priority' },
  { priority: 'low', title: 'Low Priority' },
];

// Room-level tips (about a room, not one device) are sized from the usual-hours profile
const isRoomTip = (tip: EnergyTip) => Boolean(tip.roomId && !tip.applianceId);

const describeTip = (tip: EnergyTip, priorityTitle: string, roomName?: string) =>
  [
    tip.title,
    priorityTitle,
    tip.isPersonalized ? 'Personalized for you' : null,
    tip.description,
    roomName ? `Room: ${roomName}` : null,
    isRoomTip(tip) ? 'Estimate from your usual hours' : null,
    `Category: ${tip.category}`,
    `Saves up to ${formatEnergy(tip.potentialSavings)} per month`,
  ]
    .filter(Boolean)
    .join('. ');

const TipsScreen = ({ navigation }: any) => {
  const {
    tips, weatherData, isWeatherLoading, refreshWeatherData, settings, rooms, floors, insightScope, setInsightScope,
  } = useEnergy(
    'tips',
    'weatherData',
    'isWeatherLoading',
    'refreshWeatherData',
    'settings',
    'rooms',
    'floors',
    'insightScope',
    'setInsightScope',
  );
  const { colors } = useTheme();
  const s = useThemedStyles(createStyles);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>('All');
  const [favorites, setFavorites] = useState<string[]>([]);

  useEffect(() => {
    AsyncStorage.getItem('@savevolt_favorite_tips')
      .then((data) => {
        if (data) setFavorites(JSON.parse(data));
      })
      .catch(() => {});
  }, []);

  const toggleFavorite = useCallback(async (tipId: string) => {
    setFavorites((prev) => {
      const next = prev.includes(tipId) ? prev.filter((id) => id !== tipId) : [...prev, tipId];
      AsyncStorage.setItem('@savevolt_favorite_tips', JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  // The shared scope (Whole home keeps every tip); home-wide tips only show under Whole home
  const scope = normalizeScope(insightScope, rooms, floors);
  const isWholeHome = scope.kind === 'home';
  const placeName = scopeLabel(scope, rooms, floors);
  const scopedTips = useMemo(
    () => (isWholeHome ? tips : tips.filter((tip) => inTipScope(tip.roomId, scope, rooms))),
    [tips, isWholeHome, scope, rooms],
  );

  const filteredTips = useMemo(() => {
    return scopedTips.filter((tip) => {
      // Category filter
      if (selectedCategory === 'Favorites') {
        if (!favorites.includes(tip.id)) return false;
      } else if (selectedCategory !== 'All') {
        if (tip.category.toLowerCase() !== selectedCategory.toLowerCase()) return false;
      }

      // Search filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          tip.title.toLowerCase().includes(q) ||
          tip.description.toLowerCase().includes(q) ||
          tip.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [scopedTips, selectedCategory, favorites, searchQuery]);

  const groups = useMemo(
    () =>
      PRIORITY_GROUPS.map((group) => ({
        ...group,
        items: filteredTips.filter((tip) => tip.priority === group.priority),
      })).filter((group) => group.items.length > 0),
    [filteredTips],
  );
  const totalSavings = useMemo(() => scopedTips.reduce((sum, tip) => sum + tip.potentialSavings, 0), [scopedTips]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshWeatherData();
    } catch (error) {
      // Keep showing the last reading; the store already logs fetch failures
      console.warn('Weather refresh failed:', error);
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshWeatherData]);

  const handleSpeak = async (tip: EnergyTip) => {
    if (!settings.voiceEnabled) { Alert.alert('Voice Disabled', 'Enable voice in Settings'); return; }
    if (speakingId === tip.id) { await stopSpeaking(); setSpeakingId(null); }
    else { setSpeakingId(tip.id); await speakEnergyTip(tip.title, tip.description, tip.potentialSavings); setSpeakingId(null); }
  };

  const dotStyles = { high: s.dotHigh, medium: s.dotMedium, low: s.dotLow };

  return (
    <ScrollView
      style={s.screen}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={handleRefresh}
          tintColor={colors.primary}
          colors={[colors.primary]}
          progressBackgroundColor={colors.card}
        />
      }
    >
      <FocusAwareStatusBar variant="hero" />
      <LinearGradient colors={colors.heroGradient} style={s.header}>
        <Text style={s.headerLabel}>ENERGY TIPS</Text>
        <Text style={s.headerTitle} accessibilityRole="header">Smart Savings</Text>
      </LinearGradient>

      <View style={s.body}>
        {/* Weather — pull down to refresh; the widget reads as one summary for screen readers */}
        {weatherData ? (
          <View style={s.weather}>
            <WeatherWidget weather={weatherData} />
          </View>
        ) : isWeatherLoading ? (
          <SkeletonCard lines={2} label="Loading weather" style={s.weather} />
        ) : null}

        {tips.length > 0 ? (
          <>
        {/* Where: the shared scope (hidden for homes without rooms) */}
        <ScopePicker bound style={s.scopeRow} contentStyle={s.scopeContent} />

        {/* Search & Category Filter */}
        <View style={s.searchRow}>
          <Text style={s.searchIcon}>🔍</Text>
          <TextInput
            style={s.searchInput}
            placeholder="Search smart tips by appliance or habit..."
            placeholderTextColor={colors.textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
            clearButtonMode="while-editing"
            accessibilityLabel="Search energy tips"
          />
          {searchQuery ? (
            <AccessibleTouchable
              label="Clear search"
              style={s.clearBtn}
              onPress={() => setSearchQuery('')}
            >
              <Text style={s.clearBtnText}>✕</Text>
            </AccessibleTouchable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={s.filterRow}
          contentContainerStyle={s.filterContent}
        >
          {CATEGORIES.map((cat) => {
            const isSel = selectedCategory === cat;
            const count = cat === 'All' ? scopedTips.length : cat === 'Favorites' ? favorites.length : scopedTips.filter(t => t.category.toLowerCase() === cat.toLowerCase()).length;
            return (
              <AccessibleTouchable
                key={cat}
                label={`Filter ${cat}`}
                style={[s.filterChip, isSel && s.filterChipActive]}
                onPress={() => setSelectedCategory(cat)}
              >
                <Text style={[s.filterChipText, isSel && s.filterChipTextActive]}>
                  {cat === 'Favorites' ? '⭐ Favorites' : cat} ({count})
                </Text>
              </AccessibleTouchable>
            );
          })}
        </ScrollView>
            {/* Summary */}
            <View
              style={s.summaryCard}
              accessible
              accessibilityLabel={`${scopedTips.length} ${scopedTips.length === 1 ? 'tip' : 'tips'} available${isWholeHome ? '' : ` for ${placeName}`}. Save up to ${formatEnergy(totalSavings)} per month`}
            >
              <Text style={s.summaryVal}>{scopedTips.length}</Text>
              <Text style={s.summaryLbl}>{isWholeHome ? 'tips available' : `tips for ${placeName}`}</Text>
              <Text style={s.summaryPot}>Save up to {formatEnergy(totalSavings)}/mo</Text>
              {!isWholeHome ? <Text style={s.summaryNote}>Home-wide tips stay under Whole home.</Text> : null}
            </View>

            {!isWholeHome && scopedTips.length === 0 ? (
              <EmptyState
                variant="inline"
                icon="🚪"
                title={`No tips for ${placeName} yet`}
                body="None of today's tips is about a device here. Home-wide tips are under Whole home."
                primaryAction={{ label: 'Show whole home', onPress: () => setInsightScope(HOME_SCOPE) }}
              />
            ) : null}

            {/* Tips */}
            {groups.map(({ priority, title, items }) => (
              <View key={priority} style={s.section}>
                <View
                  style={s.secHeader}
                  accessible
                  accessibilityRole="header"
                  accessibilityLabel={`${title}, ${items.length} ${items.length === 1 ? 'tip' : 'tips'}`}
                >
                  <View style={[s.priorityDot, dotStyles[priority]]} />
                  <Text style={s.secTitle}>{title}</Text>
                  <View style={s.countBadge}>
                    <Text style={s.countTxt}>{items.length}</Text>
                  </View>
                </View>
                {items.map((tip) => {
                  const isSpeaking = speakingId === tip.id;
                  const room = tipRoom(tip.roomId, rooms);
                  return (
                    <View key={tip.id} style={s.tipCard}>
                      <View style={s.tipTop}>
                        {/* The title carries the whole card's text so the card reads as one item plus its button */}
                        <Text style={s.tipTitle} accessibilityLabel={describeTip(tip, title, room?.name)}>{tip.title}</Text>
                        <View style={s.tipActions}>
                          {tip.isPersonalized && (
                            <View style={s.forYou} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                              <Text style={s.forYouTxt}>For You</Text>
                            </View>
                          )}
                          <AccessibleTouchable
                            label={favorites.includes(tip.id) ? `Remove ${tip.title} from favorites` : `Add ${tip.title} to favorites`}
                            onPress={() => toggleFavorite(tip.id)}
                            style={s.favBtn}
                          >
                            <Text style={s.favIcon}>{favorites.includes(tip.id) ? '⭐' : '☆'}</Text>
                          </AccessibleTouchable>
                          <AccessibleTouchable
                            label={isSpeaking ? `Stop reading ${tip.title}` : `Read ${tip.title} aloud`}
                            hint={settings.voiceEnabled ? undefined : 'Voice is turned off. Enable it in Settings.'}
                            onPress={() => handleSpeak(tip)}
                            style={s.voiceBtn}
                          >
                            <Text style={s.voiceIcon}>{isSpeaking ? '🔊' : '🔈'}</Text>
                          </AccessibleTouchable>
                        </View>
                      </View>
                      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                        <Text style={s.tipDesc}>{tip.description}</Text>
                        {room || isRoomTip(tip) ? (
                          <View style={s.tagRow}>
                            {room ? <Pill label={room.name} icon={room.icon || 'door'} tone="info" /> : null}
                            {isRoomTip(tip) ? <BasisPill basis="estimate" /> : null}
                          </View>
                        ) : null}
                        <View style={s.tipFooter}>
                          <View style={s.catTag}><Text style={s.catTxt}>{tip.category}</Text></View>
                          <Text style={s.saveTxt}>Save {formatEnergy(tip.potentialSavings)}/mo</Text>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            ))}

            {/* A gentle way in for homes that have not set up rooms */}
            {rooms.length === 0 ? (
              <AccessibleTouchable
                label="Set up rooms"
                hint="Opens Rooms, where you can group devices to see tips room by room"
                style={s.roomsLink}
                onPress={() => navigation.navigate('Track', { screen: 'Rooms', initial: false })}
              >
                <Text style={s.roomsLinkText}>Group devices by room to see tips room by room</Text>
              </AccessibleTouchable>
            ) : null}
          </>
        ) : (
          <EmptyState
            variant="inline"
            icon="💡"
            title="No tips yet"
            body="Add the appliances you use and SaveVolt will suggest personalized ways to save, ranked by impact."
            primaryAction={{
              label: 'Add an appliance',
              hint: 'Opens the add appliance form',
              onPress: () => navigation.navigate('Track', { screen: 'AddAppliance', initial: false }),
            }}
          />
        )}
      </View>
    </ScrollView>
  );
};

const createStyles = (c: ThemeColors) => {
  // Neon green is too light for text on light surfaces; the deeper shade keeps the accent readable
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.background },
    header: { paddingTop: 54, paddingBottom: 28, paddingHorizontal: Spacing.page, alignItems: 'center' },
    headerLabel: { ...Typography.overline, color: c.primary, marginBottom: 4 },
    headerTitle: { ...Typography.displaySmall, color: c.textOnDark },
    body: { padding: Spacing.page },
    weather: { marginBottom: 14 },
    scopeRow: { marginBottom: Spacing.md },
    scopeContent: { paddingHorizontal: 0 },
    summaryNote: { ...Typography.labelSmall, color: c.textMuted, marginTop: 4 },
    tagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
    roomsLink: { alignItems: 'center', paddingVertical: Spacing.sm },
    roomsLinkText: { ...Typography.labelSmall, color: c.primaryText },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.card,
      borderRadius: Radius.card,
      paddingHorizontal: Spacing.md,
      marginBottom: Spacing.md,
      borderWidth: 1,
      borderColor: c.border,
    },
    searchIcon: {
      fontSize: 16,
      marginRight: Spacing.sm,
    },
    searchInput: {
      flex: 1,
      ...Typography.bodyMedium,
      color: c.text,
      paddingVertical: Spacing.md,
    },
    clearBtn: {
      padding: Spacing.xs,
    },
    clearBtnText: {
      fontSize: 14,
      color: c.textMuted,
    },
    filterRow: {
      marginBottom: Spacing.lg,
    },
    filterContent: {
      gap: 8,
      paddingRight: Spacing.md,
    },
    filterChip: {
      backgroundColor: c.card,
      borderRadius: Radius.pill,
      paddingHorizontal: Spacing.md,
      paddingVertical: 7,
      borderWidth: 1,
      borderColor: c.border,
    },
    filterChipActive: {
      backgroundColor: c.primary,
      borderColor: c.primary,
    },
    filterChipText: {
      ...Typography.labelSmall,
      color: c.textSecondary,
    },
    filterChipTextActive: {
      color: c.onPrimary,
      fontWeight: '700',
    },
    favBtn: {
      padding: 4,
    },
    favIcon: {
      fontSize: 18,
    },

    summaryCard: { backgroundColor: c.card, borderRadius: Radius.card, padding: 20, alignItems: 'center', ...Shadows.md, marginBottom: 20 },
    summaryVal: { ...Typography.displayMedium, color: c.primaryText },
    summaryLbl: { ...Typography.label, color: c.textSecondary, marginTop: 2 },
    summaryPot: { ...Typography.bodySmall, color: c.textMuted, marginTop: 8 },
    section: { marginBottom: 10 },
    secHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
    priorityDot: { width: 10, height: 10, borderRadius: 5, marginRight: 10 },
    dotHigh: { backgroundColor: c.danger },
    dotMedium: { backgroundColor: c.warning },
    dotLow: { backgroundColor: c.success },
    secTitle: { ...Typography.h3, color: c.text, flex: 1 },
    countBadge: { width: 26, height: 26, borderRadius: 13, backgroundColor: c.background, justifyContent: 'center', alignItems: 'center' },
    countTxt: { ...Typography.labelSmall, color: c.textSecondary },
    tipCard: { backgroundColor: c.card, borderRadius: Radius.card, padding: 16, marginBottom: 10, ...Shadows.sm },
    tipTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 },
    tipTitle: { ...Typography.h3, color: c.text, flex: 1, marginRight: 8 },
    tipActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    forYou: { backgroundColor: c.warningSoft, borderRadius: Radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
    forYouTxt: { ...Typography.labelSmall, color: c.text },
    // 44pt target; the negative margins keep the row as compact as the old 26pt button
    voiceBtn: { alignItems: 'center', marginVertical: -11, marginRight: -8 },
    voiceIcon: { fontSize: 18 },
    tipDesc: { ...Typography.bodyMedium, color: c.textSecondary, lineHeight: 20, marginBottom: 10 },
    tipFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    catTag: { backgroundColor: c.background, borderRadius: Radius.sm, paddingHorizontal: 10, paddingVertical: 4 },
    catTxt: { ...Typography.labelSmall, color: c.textSecondary },
    saveTxt: { ...Typography.labelSmall, color: c.primaryText },
  });
};

export default TipsScreen;
