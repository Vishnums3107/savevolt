/**
 * AI-Powered Recommendation Engine
 * Provides personalized energy-saving recommendations using pattern analysis
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Appliance, Room, UsageRecord } from '../types';
import { useEnergyStore } from '../store/energyStore';
import { applianceDailyKwh } from '../utils/analytics';
import { applianceLabel, roomOf } from '../utils/spaces';

export interface AIRecommendation {
  id: string;
  title: string;
  description: string;
  category: 'savings' | 'efficiency' | 'behavior' | 'upgrade' | 'schedule';
  priority: 'high' | 'medium' | 'low';
  potentialSavings: number; // kWh per month
  potentialCostSavings: number; // $ per month
  confidence: number; // 0-1
  actionable: boolean;
  action?: string;
  targetApplianceId?: string;
  /** Room of the target appliance when it has one (for the room filter and pill). */
  targetRoomId?: string;
  /** Room name when the recommendation was made; screens prefer the current name by id. */
  targetRoomName?: string;
  actionType?: 'reduce_hours' | 'pause_appliance' | 'create_goal' | 'create_reminder' | 'custom';
  actionPayload?: { hours?: number; goalKwh?: number; reminderTime?: string };
  createdAt: Date;
}

export interface AppliedAction {
  id: string;
  recommendationId: string;
  recommendationTitle: string;
  summary: string;
  timestamp: string;
  actionType: 'reduce_hours' | 'pause_appliance' | 'create_goal' | 'create_reminder' | 'custom';
  targetApplianceId?: string;
  targetApplianceName?: string;
  previousState: {
    hoursPerDay?: number;
    isActive?: boolean;
    createdGoalId?: string;
    createdReminderId?: string;
  };
  newState: {
    hoursPerDay?: number;
    isActive?: boolean;
    createdGoalId?: string;
    createdReminderId?: string;
  };
  rec: AIRecommendation;
}

export interface UsagePattern {
  timeOfDay: 'morning' | 'afternoon' | 'evening' | 'night';
  dayOfWeek: string;
  averageConsumption: number;
  peakHours: number[];
  trends: 'increasing' | 'decreasing' | 'stable';
}

class AIRecommendationEngine {
  private static instance: AIRecommendationEngine;
  private recommendations: AIRecommendation[] = [];
  private appliedHistory: AppliedAction[] = [];
  private usageHistory: UsageRecord[] = [];
  private patterns: UsagePattern[] = [];
  private electricityRate = 0.12;
  private currency = '$';
  private rooms: Room[] = [];

  private constructor() {}

  public static getInstance(): AIRecommendationEngine {
    if (!AIRecommendationEngine.instance) {
      AIRecommendationEngine.instance = new AIRecommendationEngine();
    }
    return AIRecommendationEngine.instance;
  }

  /**
   * Initialize AI engine with historical data
   */
  public async initialize(
    appliances: Appliance[],
    usageRecords: UsageRecord[],
    electricityRate: number = 0.12,
    currency: string = '$',
    rooms: Room[] = [],
  ): Promise<void> {
    try {
      this.usageHistory = usageRecords;
      this.rooms = rooms;
            try {
        const storedHistory = await AsyncStorage.getItem('@savevolt_ai_applied_history');
        if (storedHistory) {
          this.appliedHistory = JSON.parse(storedHistory);
        }
      } catch {
        this.appliedHistory = [];
      }
      this.electricityRate = Math.max(0, electricityRate);
      this.currency = currency || '$';
      await this.analyzeUsagePatterns(appliances, usageRecords);
      await this.generateRecommendations(appliances);
      console.log('AI Recommendation Engine initialized');
    } catch (error) {
      console.error('Failed to initialize AI engine:', error);
    }
  }

  /**
   * Analyze usage patterns
   */
  private async analyzeUsagePatterns(
    appliances: Appliance[],
    usageRecords: UsageRecord[]
  ): Promise<void> {
    // Analyze time-of-day patterns
    const morningUsage = this.analyzeTimePattern(usageRecords, 6, 12);
    const afternoonUsage = this.analyzeTimePattern(usageRecords, 12, 17);
    const eveningUsage = this.analyzeTimePattern(usageRecords, 17, 22);
    const nightUsage = this.analyzeTimePattern(usageRecords, 22, 6);

    this.patterns = [
      {
        timeOfDay: 'morning',
        dayOfWeek: 'all',
        averageConsumption: morningUsage.average,
        peakHours: morningUsage.peakHours,
        trends: morningUsage.trend,
      },
      {
        timeOfDay: 'afternoon',
        dayOfWeek: 'all',
        averageConsumption: afternoonUsage.average,
        peakHours: afternoonUsage.peakHours,
        trends: afternoonUsage.trend,
      },
      {
        timeOfDay: 'evening',
        dayOfWeek: 'all',
        averageConsumption: eveningUsage.average,
        peakHours: eveningUsage.peakHours,
        trends: eveningUsage.trend,
      },
      {
        timeOfDay: 'night',
        dayOfWeek: 'all',
        averageConsumption: nightUsage.average,
        peakHours: nightUsage.peakHours,
        trends: nightUsage.trend,
      },
    ];
  }

  /**
   * Analyze time pattern
   */
  private analyzeTimePattern(
    records: UsageRecord[],
    startHour: number,
    endHour: number
  ): { average: number; peakHours: number[]; trend: 'increasing' | 'decreasing' | 'stable' } {
    if (records.length === 0) {
      return { average: 0, peakHours: [], trend: 'stable' };
    }

    const consumptions = records.map((r) => r.totalConsumption);
    const average = consumptions.reduce((sum, val) => sum + val, 0) / consumptions.length;

    // Simple trend analysis (last 7 days vs previous 7 days)
    const recentAvg = consumptions.slice(-7).reduce((sum, val) => sum + val, 0) / 7;
    const previousAvg = consumptions.slice(-14, -7).reduce((sum, val) => sum + val, 0) / 7;

    let trend: 'increasing' | 'decreasing' | 'stable' = 'stable';
    if (recentAvg > previousAvg * 1.1) trend = 'increasing';
    else if (recentAvg < previousAvg * 0.9) trend = 'decreasing';

    // Peak hours (simplified)
    const peakHours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);

    return { average, peakHours, trend };
  }

  /**
   * Generate AI recommendations
   */
  private async generateRecommendations(appliances: Appliance[]): Promise<void> {
    this.recommendations = [];

    // Analyze each appliance. Paused appliances use nothing, so they get no advice; monthly use
    // counts every unit (quantity), like the rest of the app.
    for (const appliance of appliances) {
      if (!appliance.isActive) continue;
      const monthly = applianceDailyKwh(appliance) * 30;
      // Room-aware name ("Bedroom · AC"); the bare name when the appliance has no room
      const name = applianceLabel(appliance, this.rooms);
      const room = roomOf(appliance, this.rooms);
      const target = room ? { targetRoomId: room.id, targetRoomName: room.name } : {};

      // High consumption recommendations
      if (monthly > 100) {
        // Applying never takes a device below half an hour a day, so never promise more than that
        const cut = Math.min(2, Math.max(appliance.hoursPerDay - 0.5, 0));
        const saved = applianceDailyKwh(appliance, cut) * 30;
        if (cut > 0) {
          this.recommendations.push({
            id: `rec-${Date.now()}-${appliance.id}`,
            title: `High Energy Consumer: ${name}`,
            description: `Your ${name} consumes ${monthly.toFixed(1)} kWh/month. Consider reducing usage by ${cut} hour${cut === 1 ? '' : 's'}/day to save up to ${this.formatCost(saved * this.electricityRate)}/month.`,
            category: 'savings',
            priority: 'high',
            potentialSavings: saved,
            potentialCostSavings: saved * this.electricityRate,
            confidence: 0.9,
            actionable: true,
            action: `Reduce ${name} usage by ${cut} hour${cut === 1 ? '' : 's'} per day`,
            targetApplianceId: appliance.id,
            ...target,
            actionType: 'reduce_hours',
            actionPayload: { hours: cut },
            createdAt: new Date(),
          });
        }
      }

      // Efficiency upgrade recommendations
      if (appliance.category === 'Cooling' && appliance.powerRating > 1500) {
        this.recommendations.push({
          id: `rec-upgrade-${Date.now()}-${appliance.id}`,
          title: `Upgrade to Energy-Efficient ${name}`,
          description: `Upgrading to an energy-efficient model could reduce consumption by 30-40%, saving approximately ${this.formatCost(monthly * 0.35 * this.electricityRate)}/month.`,
          category: 'upgrade',
          priority: 'medium',
          potentialSavings: monthly * 0.35,
          potentialCostSavings: monthly * 0.35 * this.electricityRate,
          confidence: 0.75,
          actionable: true,
          action: `Research Energy Star certified ${appliance.category} appliances`,
          ...target,
          createdAt: new Date(),
        });
      }

      // Schedule optimization
      if (appliance.hoursPerDay > 8) {
        this.recommendations.push({
          id: `rec-schedule-${Date.now()}-${appliance.id}`,
          title: `Optimize ${name} Schedule`,
          description: `Your ${name} runs ${appliance.hoursPerDay} hours/day. Running during off-peak hours (10 PM - 6 AM) could save on electricity costs with time-of-use rates.`,
          category: 'schedule',
          priority: 'medium',
          potentialSavings: 0,
          potentialCostSavings: monthly * 0.03 * this.electricityRate,
          confidence: 0.65,
          actionable: true,
          action: `Shift ${name} usage to off-peak hours`,
          targetApplianceId: appliance.id,
          ...target,
          actionType: 'create_reminder',
          actionPayload: { reminderTime: '22:00' },
          createdAt: new Date(),
        });
      }
    }

    // Pattern-based recommendations
    await this.generatePatternRecommendations();

    // Behavioral recommendations
    await this.generateBehavioralRecommendations();

    // Sort by priority and potential savings
    this.recommendations.sort((a, b) => {
      const priorityOrder = { high: 3, medium: 2, low: 1 };
      const priorityDiff = priorityOrder[b.priority] - priorityOrder[a.priority];
      if (priorityDiff !== 0) return priorityDiff;
      return b.potentialSavings - a.potentialSavings;
    });

    // Keep top 10 recommendations
    this.recommendations = this.recommendations.slice(0, 10);

    // Save to storage
    await AsyncStorage.setItem('ai_recommendations', JSON.stringify(this.recommendations));
  }

  /**
   * Generate pattern-based recommendations
   */
  private async generatePatternRecommendations(): Promise<void> {
    // Peak usage pattern
    const eveningPattern = this.patterns.find((p) => p.timeOfDay === 'evening');
    if (eveningPattern && eveningPattern.averageConsumption > 5) {
      this.recommendations.push({
        id: `rec-pattern-evening-${Date.now()}`,
        title: 'Peak Evening Usage Detected',
        description: `Your evening energy usage is high (${eveningPattern.averageConsumption.toFixed(1)} kWh). Consider spreading some tasks to off-peak hours or using energy-saving modes.`,
        category: 'behavior',
        priority: 'high',
        potentialSavings: eveningPattern.averageConsumption * 0.2 * 30,
        potentialCostSavings: eveningPattern.averageConsumption * 0.2 * 30 * this.electricityRate,
        confidence: 0.8,
        actionable: true,
        action: 'Move high-energy tasks to off-peak hours',
        createdAt: new Date(),
      });
    }

    // Night usage (phantom load)
    const nightPattern = this.patterns.find((p) => p.timeOfDay === 'night');
    if (nightPattern && nightPattern.averageConsumption > 1) {
      this.recommendations.push({
        id: `rec-pattern-night-${Date.now()}`,
        title: 'Phantom Load Detected',
        description: `You're consuming ${nightPattern.averageConsumption.toFixed(1)} kWh at night. Unplug devices or use smart power strips to eliminate phantom loads.`,
        category: 'efficiency',
        priority: 'medium',
        potentialSavings: nightPattern.averageConsumption * 0.5 * 30,
        potentialCostSavings: nightPattern.averageConsumption * 0.5 * 30 * this.electricityRate,
        confidence: 0.85,
        actionable: true,
        action: 'Use smart power strips or unplug devices at night',
        createdAt: new Date(),
      });
    }
  }

  /**
   * Generate behavioral recommendations
   */
  private async generateBehavioralRecommendations(): Promise<void> {
    // Weekend vs weekday analysis
    this.recommendations.push({
      id: `rec-behavior-general-${Date.now()}`,
      title: 'Smart Energy Habits',
      description: 'Small changes can make a big difference: Turn off lights when leaving a room, use natural light during daytime, and set thermostats 2°F higher in summer / 2°F lower in winter.',
      category: 'behavior',
      priority: 'low',
      potentialSavings: 50,
      potentialCostSavings: 50 * this.electricityRate,
      confidence: 0.9,
      actionable: true,
      action: 'Implement smart energy habits',
      actionType: 'create_goal',
      actionPayload: { goalKwh: 50 },
      createdAt: new Date(),
    });
  }

  /**
   * Get recommendations
   */
  public getRecommendations(): AIRecommendation[] {
    return [...this.recommendations];
  }

  /**
   * Get recommendations by category
   */
  public getRecommendationsByCategory(
    category: AIRecommendation['category']
  ): AIRecommendation[] {
    return this.recommendations.filter((rec) => rec.category === category);
  }

  /**
   * Get high-priority recommendations
   */
  public getHighPriorityRecommendations(): AIRecommendation[] {
    return this.recommendations.filter((rec) => rec.priority === 'high');
  }

  /**
   * Apply recommendation directly into the app state with full undo recording
   */
  public async applyRecommendation(
    rec: AIRecommendation
  ): Promise<{ success: boolean; message: string; actionId?: string }> {
    try {
      // using top-level useEnergyStore
      const store = useEnergyStore.getState();

      if (rec.actionType === 'reduce_hours' && rec.targetApplianceId) {
        const app = store.appliances.find((a) => a.id === rec.targetApplianceId);
        if (app) {
          const reduction = rec.actionPayload?.hours ?? 2;
          const prevHours = app.hoursPerDay;
          const newHours = Math.max(0.5, app.hoursPerDay - reduction);
          await store.updateAppliance(app.id, { hoursPerDay: newHours });

          const actionRecord: AppliedAction = {
            id: 'applied-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
            recommendationId: rec.id,
            recommendationTitle: rec.title,
            summary: `Reduced ${app.name} runtime from ${prevHours}h to ${newHours}h/day`,
            timestamp: new Date().toISOString(),
            actionType: 'reduce_hours',
            targetApplianceId: app.id,
            targetApplianceName: app.name,
            previousState: { hoursPerDay: prevHours },
            newState: { hoursPerDay: newHours },
            rec,
          };
          this.appliedHistory.unshift(actionRecord);
          await AsyncStorage.setItem('@savevolt_ai_applied_history', JSON.stringify(this.appliedHistory));
          await this.markAsActioned(rec.id);
          return { success: true, message: `Reduced ${app.name} usage to ${newHours}h/day.`, actionId: actionRecord.id };
        }
      }

      if (rec.actionType === 'pause_appliance' && rec.targetApplianceId) {
        const app = store.appliances.find((a) => a.id === rec.targetApplianceId);
        if (app) {
          const prevActive = app.isActive;
          await store.updateAppliance(app.id, { isActive: false });

          const actionRecord: AppliedAction = {
            id: 'applied-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
            recommendationId: rec.id,
            recommendationTitle: rec.title,
            summary: `Paused ${app.name} standby draw`,
            timestamp: new Date().toISOString(),
            actionType: 'pause_appliance',
            targetApplianceId: app.id,
            targetApplianceName: app.name,
            previousState: { isActive: prevActive },
            newState: { isActive: false },
            rec,
          };
          this.appliedHistory.unshift(actionRecord);
          await AsyncStorage.setItem('@savevolt_ai_applied_history', JSON.stringify(this.appliedHistory));
          await this.markAsActioned(rec.id);
          return { success: true, message: `Paused ${app.name} to eliminate phantom load.`, actionId: actionRecord.id };
        }
      }

      if (rec.actionType === 'create_goal') {
        const goalKwh = rec.actionPayload?.goalKwh ?? Math.round(rec.potentialSavings || 50);
        const deadline = new Date();
        deadline.setDate(deadline.getDate() + 30);
        const prevGoalIds = new Set(store.goals.map((g) => g.id));
        await store.addGoal({
          type: 'consumption',
          target: goalKwh,
          deadline: deadline.toISOString(),
        });
        const currentGoals = useEnergyStore.getState().goals;
        const createdGoal = currentGoals.find((g) => !prevGoalIds.has(g.id));

        const actionRecord: AppliedAction = {
          id: 'applied-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
          recommendationId: rec.id,
          recommendationTitle: rec.title,
          summary: `Created 30-day goal to save ${goalKwh} kWh`,
          timestamp: new Date().toISOString(),
          actionType: 'create_goal',
          previousState: {},
          newState: { createdGoalId: createdGoal?.id },
          rec,
        };
        this.appliedHistory.unshift(actionRecord);
        await AsyncStorage.setItem('@savevolt_ai_applied_history', JSON.stringify(this.appliedHistory));
        await this.markAsActioned(rec.id);
        return { success: true, message: `Created new monthly goal to save ${goalKwh} kWh.`, actionId: actionRecord.id };
      }

      if (rec.actionType === 'create_reminder') {
        const time = rec.actionPayload?.reminderTime ?? '22:00';
        const prevReminderIds = new Set(store.reminders.map((r) => r.id));
        await store.addReminder({
          title: 'Off-Peak Energy Reminder',
          message: rec.action || 'Shift heavy appliances to off-peak hours now to save money.',
          time,
          days: [1, 2, 3, 4, 5],
          isActive: true,
        });
        const currentReminders = useEnergyStore.getState().reminders;
        const createdReminder = currentReminders.find((r) => !prevReminderIds.has(r.id));

        const actionRecord: AppliedAction = {
          id: 'applied-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
          recommendationId: rec.id,
          recommendationTitle: rec.title,
          summary: `Created off-peak reminder for ${time}`,
          timestamp: new Date().toISOString(),
          actionType: 'create_reminder',
          previousState: {},
          newState: { createdReminderId: createdReminder?.id },
          rec,
        };
        this.appliedHistory.unshift(actionRecord);
        await AsyncStorage.setItem('@savevolt_ai_applied_history', JSON.stringify(this.appliedHistory));
        await this.markAsActioned(rec.id);
        return { success: true, message: `Created off-peak reminder for ${time}.`, actionId: actionRecord.id };
      }

      await this.markAsActioned(rec.id);
      return { success: true, message: `Action completed for "${rec.title}".` };
    } catch (error) {
      console.error('Failed to apply recommendation:', error);
      return { success: false, message: error instanceof Error ? error.message : 'Action failed.' };
    }
  }

  /**
   * Undo a previously applied action and restore prior state
   */
  public async undoAction(
    actionId: string
  ): Promise<{ success: boolean; message: string; restoredRec?: AIRecommendation }> {
    const actionIndex = this.appliedHistory.findIndex((a) => a.id === actionId);
    if (actionIndex < 0) {
      return { success: false, message: 'Action not found in undo history.' };
    }
    const action = this.appliedHistory[actionIndex];

    try {
      // using top-level useEnergyStore
      const store = useEnergyStore.getState();

      if (action.actionType === 'reduce_hours' && action.targetApplianceId && action.previousState.hoursPerDay !== undefined) {
        await store.updateAppliance(action.targetApplianceId, { hoursPerDay: action.previousState.hoursPerDay });
      } else if (action.actionType === 'pause_appliance' && action.targetApplianceId && action.previousState.isActive !== undefined) {
        await store.updateAppliance(action.targetApplianceId, { isActive: action.previousState.isActive });
      } else if (action.actionType === 'create_goal' && action.newState.createdGoalId) {
        await store.deleteGoal(action.newState.createdGoalId);
      } else if (action.actionType === 'create_reminder' && action.newState.createdReminderId) {
        await store.deleteReminder(action.newState.createdReminderId);
      }

      // Restore recommendation back into active list
      if (action.rec && !this.recommendations.some((r) => r.id === action.rec.id)) {
        this.recommendations.unshift(action.rec);
        await AsyncStorage.setItem('ai_recommendations', JSON.stringify(this.recommendations));
      }

      // Remove from history
      this.appliedHistory.splice(actionIndex, 1);
      await AsyncStorage.setItem('@savevolt_ai_applied_history', JSON.stringify(this.appliedHistory));

      return {
        success: true,
        message: `Successfully undone: ${action.summary}`,
        restoredRec: action.rec,
      };
    } catch (error) {
      console.error('Failed to undo action:', error);
      return { success: false, message: error instanceof Error ? error.message : 'Undo failed.' };
    }
  }

  /**
   * Undo the most recently applied action
   */
  public async undoLastAction(): Promise<{ success: boolean; message: string; restoredRec?: AIRecommendation }> {
    if (this.appliedHistory.length === 0) {
      return { success: false, message: 'No actions to undo.' };
    }
    return this.undoAction(this.appliedHistory[0].id);
  }

  /**
   * Get all applied actions eligible for undo
   */
  public getAppliedHistory(): AppliedAction[] {
    return [...this.appliedHistory];
  }

  /**
   * Clear all applied actions history
   */
  public async clearAppliedHistory(): Promise<void> {
    this.appliedHistory = [];
    await AsyncStorage.removeItem('@savevolt_ai_applied_history');
  }


  public async markAsActioned(recommendationId: string): Promise<void> {
    const index = this.recommendations.findIndex((rec) => rec.id === recommendationId);
    if (index >= 0) {
      this.recommendations.splice(index, 1);
      await AsyncStorage.setItem('ai_recommendations', JSON.stringify(this.recommendations));
    }
  }

  /**
   * Get total potential savings
   */
  public getTotalPotentialSavings(): { energy: number; cost: number } {
    const energy = this.recommendations.reduce((sum, rec) => sum + rec.potentialSavings, 0);
    const cost = this.recommendations.reduce((sum, rec) => sum + rec.potentialCostSavings, 0);
    return { energy, cost };
  }

  /**
   * Refresh recommendations
   */
  public async refreshRecommendations(
    appliances: Appliance[],
    usageRecords: UsageRecord[],
    electricityRate: number = 0.12,
    currency: string = '$',
    rooms: Room[] = [],
  ): Promise<void> {
    await this.initialize(appliances, usageRecords, electricityRate, currency, rooms);
  }

  private formatCost(value: number): string {
    return `${this.currency}${value.toFixed(2)}`;
  }

  /**
   * Get usage patterns
   */
  public getUsagePatterns(): UsagePattern[] {
    return [...this.patterns];
  }
}

export default AIRecommendationEngine.getInstance();
