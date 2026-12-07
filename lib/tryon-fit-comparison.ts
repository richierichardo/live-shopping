/**
 * Shoulder-reference replay on the same 348 compared frames as the torso baseline.
 * Wrist error is the forearm-tip anchor, not a cuff-mesh vertex.
 * Wrist medians refreshed after 2B L1+L2 reach projection; shoulder/elbow match the prior 2A table.
 * These numbers are the measured table. They are not an INBook result.
 */
export const FIT_2A_ON_BASELINE = {
  sampled: 369,
  compared: 348,
  rejected: 21,
  sharedUsed: 348,
  sharedMissing: 0,
  stillUsed: 23,
  stillMissing: 0,
  filteredSkeleton: {
    shoulder: { medianPx: 3.561175567749961, p95Px: 14.23815261108183, medianPct: 1.5515866013016544, p95Pct: 5.332031858492336, samples: 696 },
    elbow: { medianPx: 14.658744401958327, p95Px: 72.07281116986361, medianPct: 6.2824193970649755, p95Pct: 26.575155708272863, samples: 696 },
    wrist: { medianPx: 33.384806992034946, p95Px: 169.65460687603309, medianPct: 14.763905843709207, p95Pct: 63.35118056378922, samples: 696 },
  },
  stillFilteredSkeleton: {
    shoulder: { medianPx: 1.9873193108402603, p95Px: 6.067424131596148, medianPct: 0.8435204205234442, p95Pct: 2.980059470341907, samples: 46 },
    elbow: { medianPx: 15.782113645627794, p95Px: 56.68539702776963, medianPct: 6.639882867735112, p95Pct: 24.478209527522548, samples: 46 },
    wrist: { medianPx: 36.612860690836875, p95Px: 141.30451794988392, medianPct: 15.717016552142523, p95Pct: 67.39404694370441, samples: 46 },
  },
} as const;

/**
 * 2B chain-reach classes on the same shoulder replay as FIT_2A_ON_BASELINE.
 * too_far / too_close use L1+L2; segment length gap is not the reach label.
 * Two sides on 348 compared frames. Limits stay 2.4 and 2.2 rad.
 * solver milliseconds are zero because the replay clock is the media timestamp,
 * not a device measurement.
 */
export const FIT_2B_ON_2A = {
  classes: { too_far: 225, reachable: 455, clamped: 15, low_confidence: 1 },
  clampFrames: { compared: 348, clamped: 15, tooFar: 225, tooClose: 0, low: 1 },
  solverMedianMs: 0,
  solverP95Ms: 0,
  scenario: {
    arm_down: { frames: 167, shoulderMedianPct: 1.5226037189911323, elbowMedianPct: 5.15260535805677, elbowP95Pct: 24.478209527522548, wristMedianPct: 13.618780041833864, wristP95Pct: 57.13705602199883 },
    small_turn: { frames: 124, shoulderMedianPct: 2.201460179649428, elbowMedianPct: 6.276434122943066, elbowP95Pct: 30.154174470014887, wristMedianPct: 14.556268522206722, wristP95Pct: 64.41657751118711 },
    fast: { frames: 207, shoulderMedianPct: 1.4749484911793067, elbowMedianPct: 6.6598588968373145, elbowP95Pct: 29.316845419497838, wristMedianPct: 14.556268522206722, wristP95Pct: 68.04954391355999 },
    normal: { frames: 97, shoulderMedianPct: 1.6841375066688244, elbowMedianPct: 5.8609177086390485, elbowP95Pct: 21.705048090034268, wristMedianPct: 15.152096833431333, wristP95Pct: 52.279793889808246 },
    hand_forward: { frames: 203, shoulderMedianPct: 1.5726024928917166, elbowMedianPct: 6.840008012111847, elbowP95Pct: 26.575155708272863, wristMedianPct: 14.394654917687017, wristP95Pct: 65.99431061810077 },
    bent_elbow: { frames: 232, shoulderMedianPct: 1.4687566300586439, elbowMedianPct: 5.865561788231228, elbowP95Pct: 23.655324542803875, wristMedianPct: 10.70000648730907, wristP95Pct: 51.73069226244188 },
    reverse: { frames: 9, shoulderMedianPct: 0.9427646399468383, elbowMedianPct: 6.386501248629588, elbowP95Pct: 23.655324542803875, wristMedianPct: 10.84190965865556, wristP95Pct: 47.750747754347884 },
    raised: { frames: 113, shoulderMedianPct: 1.1609909157414091, elbowMedianPct: 9.494142439177661, elbowP95Pct: 32.43702368732394, wristMedianPct: 19.21885370878782, wristP95Pct: 79.49852890685044 },
    still: { frames: 23, shoulderMedianPct: 0.8435204205234442, elbowMedianPct: 6.639882867735112, elbowP95Pct: 24.478209527522548, wristMedianPct: 15.717016552142523, wristP95Pct: 67.39404694370441 },
    arms_crossed: { frames: 16, shoulderMedianPct: 0.849795973978929, elbowMedianPct: 5.73127874203248, elbowP95Pct: 11.35620173997775, wristMedianPct: 14.89279504825713, wristP95Pct: 21.458580586700627 },
  },
} as const;
