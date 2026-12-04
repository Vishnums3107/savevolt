import React from 'react';
import { StyleProp, View, ViewStyle } from 'react-native';
import { Pill, Tone } from './ui';
import { SpaceTotals } from '../utils/spaces';

/**
 * Where a number came from, as shown next to it:
 *  - logged:   hours the user confirmed × watts
 *  - plug:     a linked smart plug measured it
 *  - estimate: the profile (usual hours)
 *  - meter:    meter readings (for a room/floor: what devices do not explain)
 *  - mixed:    part measured/logged, part estimated
 */
export type Basis = 'logged' | 'plug' | 'estimate' | 'meter' | 'mixed';

export const BASIS_LABELS: Record<Basis, string> = {
  logged: 'Logged',
  plug: 'Measured',
  estimate: 'Estimate',
  meter: 'Meter',
  mixed: 'Partly estimated',
};

const BASIS_LOOK: Record<Basis, { tone: Tone; icon: string; describe: string }> = {
  logged: { tone: 'success', icon: 'check-circle-outline', describe: 'from hours you logged' },
  plug: { tone: 'info', icon: 'power-plug-outline', describe: 'measured by a smart plug' },
  estimate: { tone: 'neutral', icon: 'calculator-variant-outline', describe: 'estimated from your usual hours' },
  meter: { tone: 'accent', icon: 'gauge', describe: 'from your meter readings' },
  mixed: { tone: 'warning', icon: 'chart-donut', describe: 'partly logged or measured, partly estimated' },
};

// Below this a basis part is rounding noise, not usage
const EPSILON = 1e-6;

/**
 * Basis of a room, floor or home total from its logged / plug / estimate kWh:
 *  - only one kind present → that kind
 *  - any estimate together with logged or plug kWh → 'mixed'
 *  - logged and plug but no estimate → 'logged' (everything was confirmed; we do not claim it was
 *    all measured by plugs)
 * When every part is 0 (e.g. a room logged at 0 hours) the day counts decide; no days → 'none'.
 * The home's meter gap (meterKwh) is labelled separately and does not change the basis.
 */
export const basisOf = (
  totals: Pick<SpaceTotals, 'loggedKwh' | 'plugKwh' | 'estimateKwh'> & Partial<Pick<SpaceTotals, 'measuredDays' | 'estimateDays' | 'days'>>,
): Basis | 'none' => {
  const logged = totals.loggedKwh > EPSILON;
  const plug = totals.plugKwh > EPSILON;
  const estimate = totals.estimateKwh > EPSILON;
  if (logged || plug || estimate) {
    if (estimate) return logged || plug ? 'mixed' : 'estimate';
    return logged ? 'logged' : 'plug';
  }
  const measuredDays = totals.measuredDays ?? 0;
  const estimateDays = totals.estimateDays ?? 0;
  if (measuredDays > 0 && estimateDays > 0) return 'mixed';
  if (measuredDays > 0) return 'logged';
  if (estimateDays > 0 || (totals.days ?? 0) > 0) return 'estimate';
  return 'none';
};

interface BasisPillProps {
  /** 'none' renders nothing, so `basisOf(...)` can be passed straight in. */
  basis: Basis | 'none';
  style?: StyleProp<ViewStyle>;
  /** On the hero gradient */
  onDark?: boolean;
}

/** Small label saying where a number came from (Logged / Measured / Estimate / Meter / Partly estimated). */
const BasisPill = ({ basis, style, onDark = false }: BasisPillProps) => {
  if (basis === 'none' || !BASIS_LOOK[basis]) return null;
  const look = BASIS_LOOK[basis];
  return (
    <View style={style} accessible accessibilityLabel={`${BASIS_LABELS[basis]}: ${look.describe}`}>
      <Pill label={BASIS_LABELS[basis]} tone={look.tone} icon={look.icon} onDark={onDark} />
    </View>
  );
};

export default BasisPill;
