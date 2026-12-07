/**
 * Residuals from one frozen GPU IMAGE replay of VID_20261204.
 * The older CPU/Python percentages stay a reproduction reference, not this result.
 * This run does not claim that elbow or wrist error improved.
 */
export const FIT_LANDMARK_SHA256 = "f8915abc68ac3bfc117d69d71caa2dadc741cbcca49b9db2788c0b98f5d604b4";

export const FIT_REPLAY_BASELINE = {
  delegate: "GPU",
  coverage: {
    sampled: 369,
    compared: 348,
    rejected: 21,
    reasons: { none: 348, pose_held: 10, calibration_failed: 2, unsupported_orientation: 9 },
  },
  stillCoverage: {
    sampled: 31,
    compared: 23,
    rejected: 8,
    reasons: { none: 23, pose_held: 5, calibration_failed: 2, unsupported_orientation: 1 },
  },
  full: {
    rawFiltered: {
      shoulder: { medianPx: 4.61099813241191, p95Px: 11.597544494660008, medianPct: 1.9286075335241653, p95Pct: 4.872629145602265, samples: 696 },
      elbow: { medianPx: 10.350217743421052, p95Px: 23.112915428097676, medianPct: 4.46032139747456, p95Pct: 10.094013572453138, samples: 696 },
      wrist: { medianPx: 12.295534209724337, p95Px: 27.913415698407757, medianPct: 4.998185615495021, p95Pct: 12.181859650196262, samples: 696 },
    },
    filteredSkeleton: {
      shoulder: { medianPx: 3.561175567749961, p95Px: 14.23815261108183, medianPct: 1.5515866013016544, p95Pct: 5.332031858492336, samples: 696 },
      elbow: { medianPx: 39.278304388068136, p95Px: 77.18757235366853, medianPct: 16.771697243543805, p95Pct: 31.569978784066393, samples: 696 },
      // Wrist medians refreshed after 2B chain-reach projection (shoulder/elbow unchanged).
      wrist: { medianPx: 74.91581918385373, p95Px: 165.30916175921018, medianPct: 32.79905457937517, p95Pct: 67.50250897185649, samples: 696 },
    },
    rawSkeleton: {
      shoulder: { medianPx: 6.605172600849111, p95Px: 17.181262772240466, medianPct: 2.791388079521064, p95Pct: 6.760063492275694, samples: 696 },
      elbow: { medianPx: 41.39265492162988, p95Px: 79.36566305470203, medianPct: 17.271538462407626, p95Pct: 31.2315593354287, samples: 696 },
      wrist: { medianPx: 76.18447193257644, p95Px: 165.52410517050336, medianPct: 33.4287956809331, p95Pct: 66.6245673685259, samples: 696 },
    },
  },
  still: {
    rawFiltered: {
      shoulder: { medianPx: 7.523857144381203, p95Px: 13.429486902377256, medianPct: 3.5141747102340473, p95Pct: 5.778444252601896, samples: 46 },
      elbow: { medianPx: 13.631583772755993, p95Px: 25.423821984513054, medianPct: 5.889257975804976, p95Pct: 10.609588918773984, samples: 46 },
      wrist: { medianPx: 9.65701979338555, p95Px: 30.369838782497975, medianPct: 4.062920957183926, p95Pct: 12.673606085191217, samples: 46 },
    },
    filteredSkeleton: {
      shoulder: { medianPx: 1.9873193108402603, p95Px: 6.067424131596148, medianPct: 0.8435204205234442, p95Pct: 2.980059470341907, samples: 46 },
      elbow: { medianPx: 29.521769477890647, p95Px: 73.30483284533283, medianPct: 12.441052632796199, p95Pct: 38.15264450805293, samples: 46 },
      wrist: { medianPx: 77.32824310030513, p95Px: 171.6586395624843, medianPct: 32.79905457937517, p95Pct: 101.05769102285562, samples: 46 },
    },
    rawSkeleton: {
      shoulder: { medianPx: 7.426596106096053, p95Px: 13.289672885964988, medianPct: 3.1634938354437154, p95Pct: 6.825366357040874, samples: 46 },
      elbow: { medianPx: 30.506555693859426, p95Px: 81.1832319852033, medianPct: 12.613098797439475, p95Pct: 46.11472069360019, samples: 46 },
      wrist: { medianPx: 79.46776014842565, p95Px: 195.64323450896123, medianPct: 32.85637093947887, p95Pct: 116.52605794771756, samples: 46 },
    },
  },
} as const;
