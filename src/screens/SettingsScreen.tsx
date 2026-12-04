import React, { useState, useEffect } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TextInput, Switch, Alert, TouchableOpacity, Share,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import { useEnergy } from '../context/EnergyContext';
import { EnergyStore, useEnergyStore } from '../store/energyStore';
import { ThemeColors, useTheme, useThemedStyles } from '../context/ThemeContext';
import AccessibleTouchable from '../components/AccessibleTouchable';
import FocusAwareStatusBar from '../components/FocusAwareStatusBar';
import { ListRow } from '../components/ui';
import { DEVICE_SETTING_KEYS, HouseholdData } from '../types';
import { validateGeminiKey, getActiveGeminiModel } from '../services/GeminiService';
import { Typography, Spacing, Radius, Shadows } from '../theme';

const REGIONAL_PRESETS = [
  { label: '🇺🇸 US', rate: '0.16', currency: '$', name: 'United States' },
  { label: '🇪🇺 Europe', rate: '0.28', currency: '€', name: 'Eurozone' },
  { label: '🇬🇧 UK', rate: '0.245', currency: '£', name: 'United Kingdom' },
  { label: '🇮🇳 India', rate: '7.50', currency: '₹', name: 'India' },
  { label: '🇦🇺 Australia', rate: '0.32', currency: 'A$', name: 'Australia' },
  { label: '🇨🇦 Canada', rate: '0.14', currency: 'C$', name: 'Canada' },
];

const TOGGLES = [
  { label: 'Dark Mode', desc: 'Switch to dark theme', hint: 'Switches the app between the light and dark theme', key: 'darkMode' as const, icon: '🌙' },
  { label: 'Notifications', desc: 'Reminders & alerts', hint: 'Turns reminder notifications and energy alerts on or off', key: 'notificationsEnabled' as const, icon: '🔔' },
  { label: 'Voice Tips', desc: 'Text-to-speech', hint: 'Reads energy tips aloud with text-to-speech', key: 'voiceEnabled' as const, icon: '🔊' },
];

const GEMINI_GRADIENT = ['#7c3aed', '#6d28d9'];
const GEMINI_BUSY_GRADIENT = ['#4a4a4a', '#3a3a3a'];

/**
 * The current home as a backup Account sync can restore: the same envelope and data as its JSON
 * export (appliances, history, rooms and floors, goals, rates…). Device-only settings such as the
 * Gemini key, theme and notification switch never leave this phone.
 */
export const buildSettingsBackup = (state: Pick<EnergyStore, 'exportHouseholdData' | 'households' | 'activeHouseholdId'>) => {
  const data = state.exportHouseholdData();
  const settings: Record<string, unknown> = { ...data.settings };
  DEVICE_SETTING_KEYS.forEach((key) => { delete settings[key]; });
  return {
    format: 'savevolt_home_backup',
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    homeName: state.households.find((home) => home.id === state.activeHouseholdId)?.name ?? 'My Home',
    data: { ...data, settings: settings as HouseholdData['settings'] },
  };
};

const SettingsScreen = ({ navigation }: any) => {
  const { settings, updateSettings, rooms, floors } = useEnergy('settings', 'updateSettings', 'rooms', 'floors');
  const { colors, isDark } = useTheme();
  const s = useThemedStyles(createStyles);
  const [rate, setRate] = useState(settings.electricityRate.toString());
  const [currency, setCurrency] = useState(settings.currency);
  const [location, setLocation] = useState(settings.weatherLocation);
  const [co2Factor, setCo2Factor] = useState(settings.co2Factor.toString());
  const [geminiKey, setGeminiKey] = useState(settings.geminiApiKey ?? '');
  const [showApiKey, setShowApiKey] = useState(false);
  const [testingGemini, setTestingGemini] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ success: boolean; message: string } | null>(null);
  const keyboardAppearance = isDark ? 'dark' : 'light';

  useEffect(() => {
    setRate(settings.electricityRate.toString());
    setCurrency(settings.currency);
    setLocation(settings.weatherLocation);
    setCo2Factor(settings.co2Factor.toString());
    setGeminiKey(settings.geminiApiKey ?? '');
  }, [settings.electricityRate, settings.currency, settings.weatherLocation, settings.co2Factor, settings.geminiApiKey]);

  const handleSave = async () => {
    const parsedRate = Number.parseFloat(rate);
    const parsedCo2Factor = Number.parseFloat(co2Factor);
    if (!Number.isFinite(parsedRate) || parsedRate < 0) {
      Alert.alert('Check electricity rate', 'Enter a valid rate of zero or more per kWh.');
      return;
    }
    if (!Number.isFinite(parsedCo2Factor) || parsedCo2Factor < 0) {
      Alert.alert('Check CO2 factor', 'Enter a valid emission factor of zero or more.');
      return;
    }
    try {
      await updateSettings({
        electricityRate: parsedRate,
        currency: currency.trim() || '$',
        weatherLocation: location.trim() || 'New York',
        co2Factor: parsedCo2Factor,
        geminiApiKey: geminiKey.trim(),
      });
      Alert.alert('Saved', 'Settings updated successfully. Your changes are live in Chat Assistant and throughout SaveVolt!');
    } catch {
      Alert.alert('Error', 'Failed to save settings.');
    }
  };

  const handleTestGemini = async () => {
    const cleanedKey = geminiKey.trim();
    if (!cleanedKey) {
      Alert.alert('No API key', 'Enter a Gemini API key before testing the connection.');
      setTestFeedback({ success: false, message: 'Please enter an API key above to test.' });
      return;
    }

    setTestingGemini(true);
    setTestFeedback(null);
    try {
      const result = await validateGeminiKey(cleanedKey);
      if (result.success) {
        const modelName = result.model || getActiveGeminiModel();
        const successMsg = `Connected successfully! Responded from Google Gemini (${modelName}). Your Assistant is fully AI-powered.`;
        setTestFeedback({ success: true, message: successMsg });
        Alert.alert('Connection Successful', successMsg);
      } else {
        const errorMsg = result.error || 'The key could not be validated. Please check the key and your connection.';
        setTestFeedback({ success: false, message: errorMsg });
        Alert.alert('Connection Failed', errorMsg);
      }
    } catch {
      const err = 'Unable to validate the Gemini API key right now. Please check your network connection.';
      setTestFeedback({ success: false, message: err });
      Alert.alert('Connection Failed', err);
    } finally {
      setTestingGemini(false);
    }
  };

  const handleClearKey = () => {
    setGeminiKey('');
    setTestFeedback(null);
  };

  const handleSelectPreset = (p: typeof REGIONAL_PRESETS[0]) => {
    setRate(p.rate);
    setCurrency(p.currency);
    Alert.alert(
      'Preset Applied',
      `Applied ${p.name} standard (${p.currency}${p.rate}/kWh). Tap Save Settings below to confirm.`,
    );
  };

  const handleResetDefaults = () => {
    Alert.alert(
      'Reset Energy Defaults',
      'Reset electricity rate to $0.15/kWh and CO₂ emission factor to 0.85 kg/kWh?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset to Defaults',
          style: 'destructive',
          onPress: () => {
            setRate('0.15');
            setCurrency('$');
            setCo2Factor('0.85');
            Alert.alert('Reset', 'Values set to standard defaults. Tap Save Settings to apply.');
          },
        },
      ],
    );
  };

  const handleExportData = async () => {
    try {
      const jsonStr = JSON.stringify(buildSettingsBackup(useEnergyStore.getState()), null, 2);
      await Share.share({
        title: 'SaveVolt Complete Backup Export',
        message: jsonStr,
      });
    } catch {
      Alert.alert('Export Failed', 'Could not share the backup export payload.');
    }
  };

  const hasKey = geminiKey.trim().length > 0;
  const layoutSummary = rooms.length === 0 && floors.length === 0
    ? 'Optional: name your rooms to see where your energy goes'
    : `${rooms.length} ${rooms.length === 1 ? 'room' : 'rooms'} · ${floors.length} ${floors.length === 1 ? 'floor' : 'floors'}`;

  return (
    <ScrollView style={s.screen} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <FocusAwareStatusBar variant="hero" />
      <LinearGradient colors={colors.heroGradient} style={s.header}>
        <Text style={s.headerLabel}>SETTINGS</Text>
        <Text style={s.headerTitle} accessibilityRole="header">Preferences</Text>
      </LinearGradient>

      <View style={s.body}>
        {/* Energy */}
        <Text style={s.secTitle} accessibilityRole="header">Energy</Text>
        <View style={s.card}>
          <Text style={s.subLabel}>Quick Regional Presets</Text>
          <View style={s.presetGrid}>
            {REGIONAL_PRESETS.map((p) => {
              const isSelected = rate === p.rate && currency === p.currency;
              return (
                <TouchableOpacity
                  key={p.label}
                  style={[s.presetChip, isSelected && s.presetChipSelected]}
                  onPress={() => handleSelectPreset(p)}
                  accessibilityRole="button"
                  accessibilityLabel={`Apply ${p.name} standard preset`}
                >
                  <Text style={[s.presetChipText, isSelected && s.presetChipTextSelected]}>
                    {p.label} ({p.currency}{p.rate})
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={s.label}>Electricity Rate (per kWh)</Text>
          <TextInput
            style={s.input}
            value={rate}
            onChangeText={setRate}
            keyboardType="decimal-pad"
            placeholder="0.12"
            placeholderTextColor={colors.textMuted}
            keyboardAppearance={keyboardAppearance}
            accessibilityLabel="Electricity rate per kWh"
            accessibilityHint="Your local rate for cost calculations"
          />
          <Text style={s.hint}>Your local rate for cost calculations</Text>
          <View style={s.divider} />
          <Text style={s.label}>Currency Symbol</Text>
          <TextInput
            style={s.input}
            value={currency}
            onChangeText={setCurrency}
            placeholder="$"
            maxLength={3}
            placeholderTextColor={colors.textMuted}
            keyboardAppearance={keyboardAppearance}
            accessibilityLabel="Currency symbol"
          />
          <TouchableOpacity
            style={s.resetDefaultsBtn}
            onPress={handleResetDefaults}
            accessibilityRole="button"
            accessibilityLabel="Reset to standard defaults"
          >
            <Icon name="refresh" size={14} color={colors.textSecondary} />
            <Text style={s.resetDefaultsText}>Reset to Standard Defaults ($0.15/kWh)</Text>
          </TouchableOpacity>
        </View>

        {/* Home layout */}
        <Text style={s.secTitle} accessibilityRole="header">Home layout</Text>
        <View style={[s.card, s.listCard]}>
          <ListRow
            icon="floor-plan"
            title="Rooms & floors"
            subtitle={layoutSummary}
            hint="Opens Rooms & floors in Track"
            onPress={() => navigation?.navigate('Track', { screen: 'Rooms' })}
            last
          />
        </View>

        {/* Location */}
        <Text style={s.secTitle} accessibilityRole="header">Location</Text>
        <View style={s.card}>
          <Text style={s.label}>Weather Location</Text>
          <TextInput
            style={s.input}
            value={location}
            onChangeText={setLocation}
            placeholder="New York"
            placeholderTextColor={colors.textMuted}
            keyboardAppearance={keyboardAppearance}
            accessibilityLabel="Weather location"
            accessibilityHint="City name for weather-based tips"
          />
          <Text style={s.hint}>City name for weather-based tips</Text>
        </View>

        {/* Toggles */}
        <Text style={s.secTitle} accessibilityRole="header">Preferences</Text>
        <View style={s.card}>
          {TOGGLES.map((t, i) => (
            <View key={t.key}>
              {i > 0 && <View style={s.divider} />}
              <View style={s.switchRow}>
                <Text style={s.switchIcon} accessible={false} importantForAccessibility="no">{t.icon}</Text>
                <View style={s.switchCopy}>
                  <Text style={s.switchLabel}>{t.label}</Text>
                  <Text style={s.switchDesc}>{t.desc}</Text>
                </View>
                <Switch
                  value={settings[t.key]}
                  onValueChange={(v) => updateSettings({ [t.key]: v })}
                  trackColor={{ false: colors.border, true: colors.primaryLight }}
                  thumbColor={settings[t.key] ? colors.primary : colors.switchThumbOff}
                  accessibilityLabel={t.label}
                  accessibilityHint={t.hint}
                />
              </View>
            </View>
          ))}
        </View>

        {/* AI Assistant */}
        <Text style={s.secTitle} accessibilityRole="header">AI Assistant & Gemini</Text>
        <View style={s.card}>
          <View style={s.aiStatusRow}>
            <Text style={s.label}>Google Gemini API Key</Text>
            <View style={[s.statusBadge, hasKey ? s.statusBadgeActive : s.statusBadgeInactive]}>
              <View style={[s.statusDot, hasKey ? s.statusDotActive : s.statusDotInactive]} />
              <Text style={[s.statusText, hasKey ? s.statusTextActive : s.statusTextInactive]}>
                {hasKey ? 'Gemini AI Ready' : 'Local Engine Mode'}
              </Text>
            </View>
          </View>

          <View style={s.inputWithAction}>
            <TextInput
              style={[s.input, s.keyInputFlex]}
              value={geminiKey}
              onChangeText={(text) => {
                setGeminiKey(text);
                setTestFeedback(null);
              }}
              placeholder="AIzaSy..."
              placeholderTextColor={colors.textMuted}
              secureTextEntry={!showApiKey}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardAppearance={keyboardAppearance}
              accessibilityLabel="Gemini API key"
              accessibilityHint="Enter your Google AI Studio Gemini API key"
            />
            <TouchableOpacity
              onPress={() => setShowApiKey((v) => !v)}
              style={s.iconBtn}
              accessibilityLabel={showApiKey ? 'Hide API key' : 'Show API key'}
              accessibilityRole="button"
            >
              <Icon
                name={showApiKey ? 'eye-off' : 'eye'}
                size={20}
                color={colors.textSecondary}
              />
            </TouchableOpacity>
            {hasKey && (
              <TouchableOpacity
                onPress={handleClearKey}
                style={s.iconBtn}
                accessibilityLabel="Clear API key"
                accessibilityRole="button"
              >
                <Icon name="close-circle-outline" size={20} color={colors.textMuted} />
              </TouchableOpacity>
            )}
          </View>

          <Text style={s.hint}>
            Get a free API key at <Text style={s.highlight}>aistudio.google.com</Text>. When configured, the Energy Assistant provides conversational deep analysis and audit recommendations.
          </Text>

          <View style={s.modelInfoChip}>
            <Icon name="lightning-bolt" size={14} color="#7c3aed" />
            <Text style={s.modelInfoText}>
              Primary: <Text style={s.boldText}>gemini-2.5-flash</Text> (Auto fallback to 2.0 & 1.5)
            </Text>
          </View>

          {testFeedback && (
            <View style={[s.feedbackBanner, testFeedback.success ? s.feedbackSuccess : s.feedbackError]}>
              <Icon
                name={testFeedback.success ? 'check-circle' : 'alert-circle'}
                size={18}
                color={testFeedback.success ? '#10b981' : '#ef4444'}
              />
              <Text style={[s.feedbackText, testFeedback.success ? s.feedbackTextSuccess : s.feedbackTextError]}>
                {testFeedback.message}
              </Text>
            </View>
          )}

          <AccessibleTouchable
            label={testingGemini ? 'Validating Gemini API key' : 'Test Gemini connection'}
            hint="Verifies that your Google Gemini API key works correctly with Google AI"
            style={s.testGeminiButton}
            onPress={handleTestGemini}
            disabled={testingGemini}
            accessibilityState={{ disabled: testingGemini, busy: testingGemini }}
          >
            <LinearGradient
              colors={testingGemini ? GEMINI_BUSY_GRADIENT : GEMINI_GRADIENT}
              style={s.testGeminiButtonGradient}
            >
              <View style={s.testBtnContent}>
                <Icon name={testingGemini ? 'loading' : 'shield-check'} size={18} color="#fff" />
                <Text style={s.testGeminiButtonText}>
                  {testingGemini ? 'Validating Key...' : 'Test Gemini Connection'}
                </Text>
              </View>
            </LinearGradient>
          </AccessibleTouchable>
        </View>

        {/* CO2 */}
        <Text style={s.secTitle} accessibilityRole="header">Environmental</Text>
        <View style={s.card}>
          <Text style={s.label}>CO₂ Emission Factor (kg/kWh)</Text>
          <TextInput
            style={s.input}
            value={co2Factor}
            onChangeText={setCo2Factor}
            keyboardType="decimal-pad"
            placeholder="0.92"
            placeholderTextColor={colors.textMuted}
            keyboardAppearance={keyboardAppearance}
            accessibilityLabel="CO2 emission factor in kg per kWh"
            accessibilityHint="Used in every impact and CO2 calculation"
          />
          <Text style={s.hint}>Used in every impact and CO₂ calculation</Text>
        </View>

        {/* Save */}
        <AccessibleTouchable
          label="Save Settings"
          hint="Persists all energy rates, environmental factors, and feature preferences"
          onPress={handleSave}
        >
          <LinearGradient colors={[colors.primary, colors.primaryDark]} style={s.saveBtn}>
            <Text style={s.saveTxt}>Save Settings</Text>
          </LinearGradient>
        </AccessibleTouchable>

        {/* Data & Backup */}
        <Text style={s.secTitle} accessibilityRole="header">Data & Backup</Text>
        <View style={s.card}>
          <Text style={s.label}>Full Snapshot Backup (JSON)</Text>
          <Text style={s.hint}>
            Export this home’s appliances, rooms and floors, usage logs, goals, and energy rates to an offline JSON snapshot. Restore it from Account sync. API keys and device preferences stay on this phone.
          </Text>
          <AccessibleTouchable
            label="Export full JSON backup"
            hint="Shares your complete SaveVolt data snapshot"
            style={{ marginTop: 12 }}
            onPress={handleExportData}
          >
            <View style={s.exportBtn}>
              <Icon name="download" size={18} color={colors.primary} />
              <Text style={s.exportBtnText}>Export Full JSON Backup</Text>
            </View>
          </AccessibleTouchable>
        </View>

        {/* About */}
        <View style={[s.card, s.aboutSection]} accessible>
          <Text style={s.aboutTitle}>SaveVolt</Text>
          <Text style={s.aboutBody}>Version 1.0.0{'\n'}Track, analyze, and reduce your energy.</Text>
        </View>
      </View>
    </ScrollView>
  );
};

const createStyles = (c: ThemeColors) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.background },
  header: { paddingTop: 54, paddingBottom: 28, paddingHorizontal: Spacing.page, alignItems: 'center' },
  headerLabel: { ...Typography.overline, color: c.primary, marginBottom: 4 },
  headerTitle: { ...Typography.displaySmall, color: c.textOnDark },
  body: { padding: Spacing.page },
  secTitle: { ...Typography.label, color: c.textSecondary, marginTop: 20, marginBottom: 10, letterSpacing: 0.5 },
  card: { backgroundColor: c.card, borderRadius: Radius.card, padding: Spacing.lg, ...Shadows.sm },
  listCard: { paddingVertical: Spacing.xs },
  aboutSection: { alignItems: 'center', marginTop: 24, marginBottom: 40 },
  label: { ...Typography.label, color: c.textSecondary, marginBottom: 6 },
  input: {
    backgroundColor: c.inputBg,
    borderRadius: Radius.sm,
    padding: 14,
    ...Typography.bodyLarge,
    color: c.text,
    borderWidth: 1,
    borderColor: c.border,
  },
  inputWithAction: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.inputBg,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: c.border,
    paddingRight: 6,
  },
  keyInputFlex: {
    flex: 1,
    borderWidth: 0,
    backgroundColor: 'transparent',
  },
  iconBtn: {
    padding: 8,
  },
  aiStatusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.pill,
    gap: 5,
  },
  statusBadgeActive: {
    backgroundColor: 'rgba(124, 58, 237, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(124, 58, 237, 0.3)',
  },
  statusBadgeInactive: {
    backgroundColor: 'rgba(100, 116, 139, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(100, 116, 139, 0.25)',
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusDotActive: {
    backgroundColor: '#7c3aed',
  },
  statusDotInactive: {
    backgroundColor: '#94a3b8',
  },
  statusText: {
    fontSize: 11,
    fontWeight: '700',
  },
  statusTextActive: {
    color: '#7c3aed',
  },
  statusTextInactive: {
    color: c.textSecondary,
  },
  modelInfoChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(124, 58, 237, 0.08)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.sm,
    marginTop: 10,
  },
  modelInfoText: {
    fontSize: 12,
    color: c.textSecondary,
  },
  boldText: {
    fontWeight: '700',
    color: '#7c3aed',
  },
  feedbackBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: Radius.sm,
    marginTop: 10,
  },
  feedbackSuccess: {
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.25)',
  },
  feedbackError: {
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.25)',
  },
  feedbackText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
  },
  feedbackTextSuccess: {
    color: '#059669',
  },
  feedbackTextError: {
    color: '#dc2626',
  },
  hint: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 4 },
  highlight: { color: '#7c3aed', fontWeight: '600' },
  testGeminiButton: { marginTop: 14 },
  testGeminiButtonGradient: { borderRadius: Radius.md, paddingVertical: 12, alignItems: 'center' },
  testBtnContent: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  testGeminiButtonText: { ...Typography.label, color: '#ffffff', fontWeight: '700' },
  divider: { height: 1, backgroundColor: c.divider, marginVertical: 16 },
  switchRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  switchIcon: { fontSize: 20, marginRight: 12 },
  switchCopy: { flex: 1 },
  switchLabel: { ...Typography.h3, color: c.text },
  switchDesc: { ...Typography.bodySmall, color: c.textSecondary, marginTop: 1 },
  saveBtn: { borderRadius: Radius.md, paddingVertical: 16, alignItems: 'center', marginTop: 24 },
  saveTxt: { ...Typography.h3, color: c.onPrimary },
  subLabel: { ...Typography.bodySmall, color: c.textSecondary, marginBottom: 8, fontWeight: '600' },
  presetGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    backgroundColor: c.inputBg,
    borderWidth: 1,
    borderColor: c.border,
  },
  presetChipSelected: {
    backgroundColor: c.primary,
    borderColor: c.primary,
  },
  presetChipText: {
    fontSize: 12,
    color: c.text,
    fontWeight: '600',
  },
  presetChipTextSelected: {
    color: c.onPrimary,
  },
  resetDefaultsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 12,
    paddingVertical: 4,
  },
  resetDefaultsText: {
    fontSize: 12,
    color: c.textSecondary,
    fontWeight: '500',
  },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: Radius.sm,
    borderWidth: 1,
    borderColor: c.primary,
    backgroundColor: 'rgba(16, 185, 129, 0.08)',
  },
  exportBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: c.primary,
  },
  aboutTitle: { ...Typography.h2, color: c.text, marginBottom: 8 },
  aboutBody: { ...Typography.bodySmall, color: c.textSecondary, textAlign: 'center', lineHeight: 18 },
});

export default SettingsScreen;
