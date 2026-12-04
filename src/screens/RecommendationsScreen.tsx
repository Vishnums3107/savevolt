import React, { memo, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { NavigationProp, ParamListBase, useNavigation } from '@react-navigation/native';
import { Typography, Spacing, Radius, Shadows } from '../theme';
import { useEnergy } from '../context/EnergyContext';
import { useTheme, useThemedStyles, ThemeColors } from '../context/ThemeContext';
import AccessibleTouchable from '../components/AccessibleTouchable';
import EmptyState from '../components/EmptyState';
import FocusAwareStatusBar from '../components/FocusAwareStatusBar';
import { SkeletonCard } from '../components/Skeleton';
import AIRecommendationEngine, { AIRecommendation, AppliedAction } from '../services/AIRecommendationEngine';
import { formatEnergy, formatCost } from '../utils/energy';
import { getGeminiRecommendationSummary } from '../services/GeminiService';
import ScopePicker from '../components/ScopePicker';
import { Pill } from '../components/ui';
import { HOME_SCOPE, normalizeScope, scopeLabel } from '../utils/spaces';
import { inTipScope, tipRoom } from '../utils/tipsScope';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'high', label: 'High Priority' },
  { key: 'savings', label: 'Savings' },
  { key: 'behavior', label: 'Behavior' },
] as const;

type Filter = (typeof FILTERS)[number]['key'];

const getPriorityColor = (c: ThemeColors, priority: AIRecommendation['priority']) => {
  switch (priority) {
    case 'high': return c.danger;
    case 'medium': return c.warning;
    default: return c.success;
  }
};

const getCategoryIcon = (category: string) => {
  switch (category) {
    case 'savings': return '💰';
    case 'efficiency': return '⚡';
    case 'behavior': return '🧠';
    case 'upgrade': return '🔧';
    case 'schedule': return '🕐';
    default: return '💡';
  }
};

type Styles = ReturnType<typeof createStyles>;

interface RecommendationCardProps {
  rec: AIRecommendation;
  currency: string;
  /** Current name of the target appliance's room (absent when it has none). */
  roomName?: string;
  roomIcon?: string;
  s: Styles;
  colors: ThemeColors;
  onDismiss: (rec: AIRecommendation) => void;
  onApply?: (rec: AIRecommendation) => void;
}

function RecommendationCard({ rec, currency, roomName, roomIcon, s, colors, onDismiss, onApply }: RecommendationCardProps) {
  const energySaved = `${formatEnergy(rec.potentialSavings)}/mo`;
  const costSaved = `${formatCost(rec.potentialCostSavings, currency)}/mo`;
  const confidence = `${(rec.confidence * 100).toFixed(0)}%`;

  return (
    <View style={s.recCard}>
      <View style={s.recHeader}>
        <Text style={s.recIcon} accessible={false} importantForAccessibility="no">
          {getCategoryIcon(rec.category)}
        </Text>
        <View style={s.recHeaderInfo}>
          <Text style={s.recTitle} accessibilityRole="header">{rec.title}</Text>
          <View
            style={[s.priorityBadge, { backgroundColor: getPriorityColor(colors, rec.priority) }]}
            accessible
            accessibilityLabel={`${rec.priority} priority`}
          >
            <Text style={s.priorityText}>{rec.priority.toUpperCase()}</Text>
          </View>
        </View>
      </View>

      {roomName ? (
        <View style={s.roomPill} accessible accessibilityLabel={`Room: ${roomName}`}>
          <Pill label={roomName} icon={roomIcon || 'door'} tone="info" />
        </View>
      ) : null}

      <Text style={s.recDescription}>{rec.description}</Text>

      <View style={s.recStats}>
        <View style={s.recStat} accessible accessibilityLabel={`Save up to ${formatEnergy(rec.potentialSavings)} per month`}>
          <Text style={s.recStatLabel}>Save up to</Text>
          <Text style={s.recStatValue}>{energySaved}</Text>
        </View>
        <View style={s.recStat} accessible accessibilityLabel={`Cost saved: ${formatCost(rec.potentialCostSavings, currency)} per month`}>
          <Text style={s.recStatLabel}>Cost saved</Text>
          <Text style={s.recStatValue}>{costSaved}</Text>
        </View>
        <View style={s.recStat} accessible accessibilityLabel={`Confidence: ${confidence}`}>
          <Text style={s.recStatLabel}>Confidence</Text>
          <Text style={s.recStatValue}>{confidence}</Text>
        </View>
      </View>

      {rec.action ? (
        <View style={s.actionBox} accessible accessibilityLabel={`Suggested action: ${rec.action}`}>
          <Text style={s.actionLabel}>Suggested Action:</Text>
          <Text style={s.actionText}>{rec.action}</Text>
        </View>
      ) : null}

      <View style={s.btnRow}>
        {rec.action && onApply ? (
          <AccessibleTouchable
            label={`Apply action for ${rec.title}`}
            hint="Executes this recommendation directly in your energy tracking"
            style={[s.applyBtn, { backgroundColor: colors.primary }]}
            onPress={() => onApply(rec)}
          >
            <Text style={s.applyBtnText}>⚡ Apply Action</Text>
          </AccessibleTouchable>
        ) : null}
        <AccessibleTouchable
          label={`Mark ${rec.title} as done`}
          hint="Asks for confirmation, then removes this recommendation"
          style={[s.dismissBtn, rec.action && onApply ? s.dismissBtnFlex : null]}
          onPress={() => onDismiss(rec)}
        >
          <Text style={s.dismissBtnText}>Dismiss</Text>
        </AccessibleTouchable>
      </View>
    </View>
  );
}

// Filtering reuses the same recommendation objects, so unchanged cards skip re-rendering
const MemoRecommendationCard = memo(RecommendationCard);

const RecommendationsScreen = () => {
  const { appliances, usageRecords, settings, rooms, floors, insightScope, setInsightScope } = useEnergy(
    'appliances', 'usageRecords', 'settings', 'rooms', 'floors', 'insightScope', 'setInsightScope',
  );
  const { colors } = useTheme();
  const s = useThemedStyles(createStyles);
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const [recommendations, setRecommendations] = useState<AIRecommendation[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [appliedHistory, setAppliedHistory] = useState<AppliedAction[]>([]);
  const { electricityRate, currency, geminiApiKey, weatherLocation } = settings;
  // Rooms name and tag recommendations. Read through a ref so renaming a room does not re-run
  // the analysis (and the Gemini call); moving a device changes `appliances`, which does.
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;
  const scope = normalizeScope(insightScope, rooms, floors);
  const isWholeHome = scope.kind === 'home';

  // refreshCount re-runs the analysis when the user taps Refresh
  useEffect(() => {
    // Set on cleanup so a superseded or unmounted run never updates state
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      await AIRecommendationEngine.refreshRecommendations(
        appliances,
        usageRecords,
        electricityRate,
        currency,
        roomsRef.current,
      );
      if (cancelled) return;
      setRecommendations(AIRecommendationEngine.getRecommendations());
      setAppliedHistory(AIRecommendationEngine.getAppliedHistory());
      setLoading(false);

      // The Gemini summary is optional; recommendations stay visible while it loads
      if (!geminiApiKey) {
        setAiSummary(null);
        setAiLoading(false);
        return;
      }

      setAiLoading(true);
      try {
        const summary = await getGeminiRecommendationSummary(
          geminiApiKey,
          appliances,
          usageRecords,
          electricityRate,
          currency,
          weatherLocation,
        );
        if (!cancelled) setAiSummary(summary);
      } catch (error: unknown) {
        console.warn('AI recommendation summary unavailable:', error);
        if (!cancelled) setAiSummary(null);
      } finally {
        if (!cancelled) setAiLoading(false);
      }
    };

    load().catch((error: unknown) => {
      console.error('Failed to load recommendations:', error);
      if (!cancelled) {
        setLoading(false);
        setAiLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [appliances, usageRecords, electricityRate, currency, geminiApiKey, weatherLocation, refreshCount]);

  // The shared scope first (Whole home keeps everything), then the category filter
  const scopedRecommendations = useMemo(
    () => (isWholeHome ? recommendations : recommendations.filter((rec) => inTipScope(rec.targetRoomId, scope, rooms))),
    [recommendations, isWholeHome, scope, rooms],
  );

  const filteredRecommendations = useMemo(() => {
    if (filter === 'all') return scopedRecommendations;
    if (filter === 'high') return scopedRecommendations.filter((rec) => rec.priority === 'high');
    return scopedRecommendations.filter((rec) => rec.category === filter);
  }, [scopedRecommendations, filter]);

  const savings = useMemo(
    () => scopedRecommendations.reduce(
      (total, rec) => ({
        energy: total.energy + rec.potentialSavings,
        cost: total.cost + rec.potentialCostSavings,
      }),
      { energy: 0, cost: 0 },
    ),
    [scopedRecommendations],
  );

  const handleApply = useCallback(async (rec: AIRecommendation) => {
    try {
      const result = await AIRecommendationEngine.applyRecommendation(rec);
      if (result.success) {
        setRecommendations((current) => current.filter((item) => item.id !== rec.id));
        setAppliedHistory(AIRecommendationEngine.getAppliedHistory());
        Alert.alert('Action Applied', `${result.message}\n\nYou can undo this anytime using the Undo bar above.`);
      } else {
        Alert.alert('Action Failed', result.message);
      }
    } catch {
      Alert.alert('Error', 'Failed to apply recommendation.');
    }
  }, []);

  const handleUndo = useCallback(async (actionId: string) => {
    try {
      const result = await AIRecommendationEngine.undoAction(actionId);
      if (result.success) {
        setAppliedHistory(AIRecommendationEngine.getAppliedHistory());
        setRecommendations(AIRecommendationEngine.getRecommendations());
        Alert.alert('Action Undone', result.message);
      } else {
        Alert.alert('Undo Failed', result.message);
      }
    } catch {
      Alert.alert('Error', 'Failed to undo action.');
    }
  }, []);

  const handleRefresh = useCallback(() => setRefreshCount((count) => count + 1), []);

  const handleDismiss = useCallback((rec: AIRecommendation) => {
    Alert.alert('Dismiss', 'Mark this recommendation as done?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Done',
        onPress: () => {
          setRecommendations((current) => current.filter((item) => item.id !== rec.id));
          AIRecommendationEngine.markAsActioned(rec.id).catch((error: unknown) => {
            console.error('Failed to save dismissed recommendation:', error);
          });
        },
      },
    ]);
  }, []);

  const openAddAppliance = useCallback(() => {
    navigation.navigate('Track', { screen: 'AddAppliance', initial: false });
  }, [navigation]);

  const showAllRecommendations = useCallback(() => setFilter('all'), []);
  const showWholeHome = useCallback(() => setInsightScope(HOME_SCOPE), [setInsightScope]);
  const openRooms = useCallback(() => {
    navigation.navigate('Track', { screen: 'Rooms', initial: false });
  }, [navigation]);
  const placeName = scopeLabel(scope, rooms, floors);

  const renderEmptyState = () => {
    if (appliances.length === 0) {
      return (
        <EmptyState
          variant="inline"
          icon="🔌"
          title="Add Appliances First"
          body="Add your appliances to get personalized recommendations."
          primaryAction={{
            label: 'Add an appliance',
            hint: 'Opens the Track tab to register a new appliance',
            onPress: openAddAppliance,
          }}
          style={s.emptyCard}
        />
      );
    }

    if (filter !== 'all' && scopedRecommendations.length > 0) {
      const filterLabel = FILTERS.find((item) => item.key === filter)?.label ?? '';
      return (
        <EmptyState
          variant="inline"
          icon="🔍"
          title={`No ${filterLabel} Recommendations`}
          body="Nothing matches this filter right now. Switch back to All to see every recommendation."
          primaryAction={{ label: 'Show all recommendations', onPress: showAllRecommendations }}
          style={s.emptyCard}
        />
      );
    }

    if (!isWholeHome && recommendations.length > 0) {
      return (
        <EmptyState
          variant="inline"
          icon="🚪"
          title={`Nothing for ${placeName} yet`}
          body="None of the current recommendations is about a device here. Home-wide advice is under Whole home."
          primaryAction={{ label: 'Show whole home', onPress: showWholeHome }}
          style={s.emptyCard}
        />
      );
    }

    return (
      <EmptyState
        variant="inline"
        icon="🎉"
        title="No Recommendations"
        body="You're already doing great! Check back after more usage data."
        style={s.emptyCard}
      />
    );
  };

  return (
    <ScrollView style={s.container}>
      <FocusAwareStatusBar variant="hero" />
      <LinearGradient colors={colors.heroGradient} style={s.header}>
        <Text style={s.headerLabel}>SMART INSIGHTS</Text>
        <Text style={s.headerTitle} accessibilityRole="header">Recommendations</Text>
      </LinearGradient>

      {loading ? (
        <View style={s.content}>
          <SkeletonCard lines={2} label="Analyzing your energy usage" style={s.skeleton} />
          <SkeletonCard lines={3} label="Loading recommendations" style={s.skeleton} />
        </View>
      ) : (
        <View style={s.content}>
          {aiLoading ? (
            <SkeletonCard lines={3} label="Generating AI summary" style={s.skeleton} />
          ) : aiSummary ? (
            <View style={s.aiSummaryCard}>
              <Text style={s.aiSummaryTitle} accessibilityRole="header">AI Recommendation Summary</Text>
              <Text style={s.aiSummaryText}>{aiSummary}</Text>
            </View>
          ) : null}

          {/* Savings Summary */}
          <View style={s.savingsCard}>
            <Text style={s.savingsTitle} accessibilityRole="header">
              {isWholeHome ? 'Potential Monthly Savings' : `Potential Monthly Savings · ${placeName}`}
            </Text>
            <View style={s.savingsRow}>
              <View style={s.savingItem} accessible accessibilityLabel={`Energy: ${formatEnergy(savings.energy)}`}>
                <Text style={s.savingValue}>{formatEnergy(savings.energy)}</Text>
                <Text style={s.savingLabel}>Energy</Text>
              </View>
              <View style={s.savingItem} accessible accessibilityLabel={`Cost: ${formatCost(savings.cost, currency)}`}>
                <Text style={s.savingValue}>{formatCost(savings.cost, currency)}</Text>
                <Text style={s.savingLabel}>Cost</Text>
              </View>
            </View>
          </View>

          {/* Recently Applied Actions - Undo Stack */}
          {appliedHistory.length > 0 ? (
            <View style={s.undoContainer}>
              <View style={s.undoHeader}>
                <Text style={s.undoTitle}>↩️ Applied Actions ({appliedHistory.length})</Text>
                <Text style={s.undoSubtitle}>Revert applied adjustments at any time</Text>
              </View>
              {appliedHistory.slice(0, 3).map((item) => (
                <View key={item.id} style={s.undoItem}>
                  <View style={s.undoItemTextWrap}>
                    <Text style={s.undoItemTitle}>{item.summary}</Text>
                    <Text style={s.undoItemTime}>
                      {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </Text>
                  </View>
                  <AccessibleTouchable
                    label={`Undo ${item.summary}`}
                    hint="Reverts this appliance adjustment"
                    style={s.undoBtn}
                    onPress={() => handleUndo(item.id)}
                  >
                    <Text style={s.undoBtnText}>↩️ Undo</Text>
                  </AccessibleTouchable>
                </View>
              ))}
            </View>
          ) : null}

          {/* Where: the shared scope (hidden for homes without rooms) */}
          <ScopePicker bound style={s.scopeRow} contentStyle={s.scopeContent} />
          {!isWholeHome ? (
            <Text style={s.scopeNote}>
              Showing advice about devices in {placeName}. Home-wide advice stays under Whole home.
            </Text>
          ) : null}

          {/* Filter */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={s.filterRow}
            accessibilityRole="tablist"
            accessibilityLabel="Filter recommendations"
          >
            {FILTERS.map((f) => {
              const selected = filter === f.key;
              return (
                <AccessibleTouchable
                  key={f.key}
                  role="tab"
                  label={f.label}
                  accessibilityState={{ selected }}
                  style={[s.filterChip, selected && s.filterChipActive]}
                  onPress={() => setFilter(f.key)}
                >
                  <Text style={[s.filterText, selected && s.filterTextActive]}>{f.label}</Text>
                </AccessibleTouchable>
              );
            })}
          </ScrollView>

          {filteredRecommendations.length === 0
            ? renderEmptyState()
            : filteredRecommendations.map((rec) => (
              <MemoRecommendationCard
                key={rec.id}
                rec={rec}
                currency={currency}
                roomName={tipRoom(rec.targetRoomId, rooms)?.name}
                roomIcon={tipRoom(rec.targetRoomId, rooms)?.icon}
                s={s}
                colors={colors}
                onDismiss={handleDismiss}
                onApply={handleApply}
              />
            ))}

          {/* A gentle way in for homes that have not set up rooms */}
          {rooms.length === 0 && appliances.length > 0 ? (
            <AccessibleTouchable
              label="Set up rooms"
              hint="Opens Rooms, where you can group devices to see advice room by room"
              style={s.roomsLink}
              onPress={openRooms}
            >
              <Text style={s.roomsLinkText}>Group devices by room to see advice room by room</Text>
            </AccessibleTouchable>
          ) : null}

          {/* Refresh */}
          <AccessibleTouchable
            label="Refresh recommendations"
            hint="Re-analyzes your appliances and usage"
            style={s.refreshBtn}
            onPress={handleRefresh}
          >
            <LinearGradient
              colors={[colors.primary, colors.primaryDark]}
              style={s.refreshBtnGradient}
            >
              <Text style={s.refreshBtnText}>Refresh Recommendations</Text>
            </LinearGradient>
          </AccessibleTouchable>
        </View>
      )}
    </ScrollView>
  );
};

const createStyles = (c: ThemeColors) => {
  // Neon primary is too faint as text on light surfaces; use the deeper green there

  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    header: {
      paddingTop: 54,
      paddingBottom: 28,
      paddingHorizontal: Spacing.page,
      alignItems: 'center',
    },
    headerLabel: {
      ...Typography.overline,
      color: c.primary,
      marginBottom: 4,
    },
    headerTitle: {
      ...Typography.displaySmall,
      color: c.textOnDark,
    },
    content: {
      padding: Spacing.lg,
    },
    skeleton: {
      marginBottom: Spacing.lg,
    },
    aiSummaryCard: {
      backgroundColor: c.card,
      borderRadius: Radius.card,
      padding: Spacing.page,
      marginBottom: Spacing.lg,
      borderWidth: 1,
      borderColor: c.primaryLight,
    },
    aiSummaryTitle: {
      ...Typography.h3,
      color: c.text,
      marginBottom: Spacing.sm,
    },
    aiSummaryText: {
      ...Typography.bodyMedium,
      color: c.textSecondary,
      lineHeight: 22,
    },
    undoContainer: {
      backgroundColor: c.card,
      borderRadius: Radius.card,
      padding: Spacing.md,
      marginBottom: Spacing.lg,
      borderWidth: 1.5,
      borderColor: c.primaryLight,
      ...Shadows.sm,
    },
    undoHeader: {
      marginBottom: Spacing.sm,
    },
    undoTitle: {
      ...Typography.h3,
      color: c.text,
      fontSize: 15,
    },
    undoSubtitle: {
      ...Typography.bodySmall,
      color: c.textMuted,
      marginTop: 2,
    },
    undoItem: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: c.background,
      padding: Spacing.sm,
      borderRadius: Radius.sm,
      marginTop: Spacing.xs,
    },
    undoItemTextWrap: {
      flex: 1,
      marginRight: Spacing.sm,
    },
    undoItemTitle: {
      ...Typography.bodySmall,
      color: c.text,
      fontWeight: '600',
    },
    undoItemTime: {
      ...Typography.labelSmall,
      color: c.textMuted,
      marginTop: 2,
    },
    undoBtn: {
      backgroundColor: c.warningSoft,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.xs,
      borderRadius: Radius.pill,
      borderWidth: 1,
      borderColor: c.warning,
    },
    undoBtnText: {
      ...Typography.labelSmall,
      color: c.warning,
      fontWeight: '700',
    },
    savingsCard: {
      backgroundColor: c.card,
      borderRadius: Radius.card,
      padding: Spacing.page,
      marginBottom: Spacing.lg,
      ...Shadows.md,
    },
    savingsTitle: {
      ...Typography.h3,
      color: c.text,
      marginBottom: Spacing.md,
      textAlign: 'center',
    },
    savingsRow: {
      flexDirection: 'row',
      justifyContent: 'space-around',
    },
    savingItem: {
      alignItems: 'center',
    },
    savingValue: {
      ...Typography.stat,
      color: c.primaryText,
    },
    savingLabel: {
      ...Typography.bodySmall,
      color: c.textSecondary,
      marginTop: Spacing.xs,
    },
    filterRow: {
      marginBottom: Spacing.lg,
    },
    scopeRow: {
      marginBottom: Spacing.md,
    },
    scopeContent: {
      paddingHorizontal: 0,
    },
    scopeNote: {
      ...Typography.bodySmall,
      color: c.textMuted,
      marginTop: -Spacing.xs,
      marginBottom: Spacing.md,
    },
    roomPill: {
      flexDirection: 'row',
      marginBottom: Spacing.sm,
    },
    roomsLink: {
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      marginBottom: Spacing.xs,
    },
    roomsLinkText: {
      ...Typography.labelSmall,
      color: c.primaryText,
    },
    filterChip: {
      backgroundColor: c.card,
      borderRadius: Radius.pill,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.sm,
      marginRight: Spacing.sm,
      borderWidth: 1,
      borderColor: c.border,
    },
    filterChipActive: {
      backgroundColor: c.primary,
      borderColor: c.primary,
    },
    filterText: {
      ...Typography.label,
      color: c.textSecondary,
    },
    filterTextActive: {
      color: c.onPrimary,
    },
    emptyCard: {
      backgroundColor: c.card,
      borderRadius: Radius.card,
      marginBottom: Spacing.md,
      ...Shadows.sm,
    },
    recCard: {
      backgroundColor: c.card,
      borderRadius: Radius.card,
      padding: Spacing.lg,
      marginBottom: Spacing.md,
      ...Shadows.md,
    },
    recHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: Spacing.sm,
    },
    recIcon: {
      fontSize: 32,
      marginRight: Spacing.md,
    },
    recHeaderInfo: {
      flex: 1,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    recTitle: {
      ...Typography.h3,
      color: c.text,
      flex: 1,
      marginRight: Spacing.sm,
    },
    priorityBadge: {
      paddingHorizontal: Spacing.sm,
      paddingVertical: 3,
      borderRadius: Radius.pill,
    },
    priorityText: {
      ...Typography.overline,
      // Dark ink stays legible on the danger/warning/success fills in both themes
      color: c.onPrimary,
      letterSpacing: 0.8,
    },
    recDescription: {
      ...Typography.bodyMedium,
      color: c.textSecondary,
      marginBottom: Spacing.md,
    },
    recStats: {
      flexDirection: 'row',
      justifyContent: 'space-around',
      backgroundColor: c.background,
      borderRadius: Radius.sm,
      padding: Spacing.sm,
      marginBottom: Spacing.sm,
    },
    recStat: {
      alignItems: 'center',
    },
    recStatLabel: {
      ...Typography.overline,
      color: c.textMuted,
      marginBottom: 3,
    },
    recStatValue: {
      ...Typography.label,
      color: c.primaryText,
    },
    actionBox: {
      backgroundColor: c.primarySoft,
      borderRadius: Radius.sm,
      padding: Spacing.sm,
      marginBottom: Spacing.sm,
    },
    actionLabel: {
      ...Typography.labelSmall,
      color: c.primaryText,
      marginBottom: 3,
    },
    actionText: {
      ...Typography.bodyMedium,
      color: c.text,
    },
    btnRow: {
      flexDirection: 'row',
      gap: Spacing.sm,
      marginTop: Spacing.xs,
    },
    applyBtn: {
      flex: 1.3,
      borderRadius: Radius.sm,
      paddingVertical: Spacing.sm,
      paddingHorizontal: Spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    applyBtnText: {
      ...Typography.label,
      color: c.onPrimary,
      fontWeight: '700',
    },
    dismissBtnFlex: {
      flex: 0.9,
    },
    dismissBtn: {
      backgroundColor: c.background,
      borderRadius: Radius.sm,
      padding: Spacing.sm,
      alignItems: 'center',
    },
    dismissBtnText: {
      ...Typography.label,
      color: c.textSecondary,
    },
    refreshBtn: {
      borderRadius: Radius.card,
      overflow: 'hidden',
      marginTop: Spacing.sm,
      marginBottom: Spacing.xxxl,
    },
    refreshBtnGradient: {
      borderRadius: Radius.card,
      padding: Spacing.lg,
      alignItems: 'center',
    },
    refreshBtnText: {
      ...Typography.h3,
      color: c.onPrimary,
    },
  });
};

export default RecommendationsScreen;
