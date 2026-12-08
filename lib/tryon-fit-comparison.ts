/**
 * Shoulder-reference replay on the same 348 compared frames as the torso baseline.
 * Wrist error is the forearm-tip / wrist-bone anchor, not a cuff-mesh vertex.
 * After two-bone IK, median wrist residual vs filtered targets collapses when the
 * projected wrist is geometrically reachable; elbow residual rises (pole trade-off).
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
    elbow: { medianPx: 28.327674694168365, p95Px: 90.51151153110091, medianPct: 12.52094951681485, p95Pct: 35.00839212228166, samples: 696 },
    wrist: { medianPx: 1.9065862296939058e-13, p95Px: 101.46651385828152, medianPct: 8.077163407225948e-14, p95Pct: 37.54890448620497, samples: 696 },
  },
  stillFilteredSkeleton: {
    shoulder: { medianPx: 1.9873193108402603, p95Px: 6.067424131596148, medianPct: 0.8435204205234442, p95Pct: 2.980059470341907, samples: 46 },
    elbow: { medianPx: 29.499137376402846, p95Px: 67.05974309377378, medianPct: 12.52094951681485, p95Pct: 28.854489369402657, samples: 46 },
    wrist: { medianPx: 1.7346558842822478e-13, p95Px: 117.89096782467253, medianPct: 7.280604316537759e-14, p95Pct: 65.01955736569339, samples: 46 },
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
    arm_down: { frames: 167, shoulderMedianPct: 1.5226037189911323, elbowMedianPct: 8.795964154234934, elbowP95Pct: 29.860986636720956, wristMedianPct: 1.705041470183442, wristP95Pct: 54.78236701771165 },
    small_turn: { frames: 124, shoulderMedianPct: 2.201460179649428, elbowMedianPct: 10.697070715896919, elbowP95Pct: 32.30727820158621, wristMedianPct: 9.173415483488202e-14, wristP95Pct: 54.78236701771165 },
    fast: { frames: 207, shoulderMedianPct: 1.4749484911793067, elbowMedianPct: 13.568667822903663, elbowP95Pct: 40.16603343490103, wristMedianPct: 7.701265651878555e-14, wristP95Pct: 39.37892447307018 },
    normal: { frames: 97, shoulderMedianPct: 1.6841375066688244, elbowMedianPct: 10.974970415953717, elbowP95Pct: 28.981722518889992, wristMedianPct: 1.042584774616442e-13, wristP95Pct: 37.54890448620497 },
    hand_forward: { frames: 203, shoulderMedianPct: 1.5726024928917166, elbowMedianPct: 14.115680937934474, elbowP95Pct: 32.90720664817402, wristMedianPct: 6.538874173287697e-14, wristP95Pct: 16.59317980863731 },
    bent_elbow: { frames: 232, shoulderMedianPct: 1.4687566300586439, elbowMedianPct: 12.249212417459606, elbowP95Pct: 35.00839212228166, wristMedianPct: 5.641449935997348e-14, wristP95Pct: 13.734182406176783 },
    reverse: { frames: 9, shoulderMedianPct: 0.9427646399468383, elbowMedianPct: 13.188345261641473, elbowP95Pct: 40.16603343490103, wristMedianPct: 5.4433075414562527e-14, wristP95Pct: 23.28533066760811 },
    raised: { frames: 113, shoulderMedianPct: 1.1609909157414091, elbowMedianPct: 19.12404196706953, elbowP95Pct: 47.053764299142905, wristMedianPct: 9.084908283045078e-14, wristP95Pct: 20.295582257477175 },
    still: { frames: 23, shoulderMedianPct: 0.8435204205234442, elbowMedianPct: 12.52094951681485, elbowP95Pct: 28.854489369402657, wristMedianPct: 7.280604316537759e-14, wristP95Pct: 65.01955736569339 },
    arms_crossed: { frames: 16, shoulderMedianPct: 0.849795973978929, elbowMedianPct: 16.068841019604076, elbowP95Pct: 21.59892602715964, wristMedianPct: 5.08503121675248e-14, wristP95Pct: 9.264162832891915e-14 },
  },
} as const;
