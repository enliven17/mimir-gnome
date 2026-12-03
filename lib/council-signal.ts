/**
 * The council signal: every persona's read on a market folded into one probability an agent can act on.
 * Each opinion leans to side A (1), side B (2) or neither (0) with a confidence; a lean to A at confidence c says
 * P(A) = c, to B says P(A) = 1 - c, neither says 0.5. The signal is the confidence-weighted mean, with how much the
 * personas agree. Pure (tests/node/council-signal.test.ts).
 */

export interface CouncilOpinion {
  slug: string;
  /** 1 side A, 2 side B, 0 neither. */
  lean: number;
  /** 0–100. */
  confidence: number;
  text: string;
  at: number;
}

export interface CouncilSignal {
  /** Confidence-weighted probability that side A wins, 0–1; null without opinions. */
  probabilityA: number | null;
  /** Share of voices on the majority side, 0–1. */
  agreement: number | null;
  voices: number;
  opinions: CouncilOpinion[];
}

const asP = (o: CouncilOpinion) => {
  const c = Math.min(100, Math.max(0, o.confidence)) / 100;
  return o.lean === 1 ? c : o.lean === 2 ? 1 - c : 0.5;
};

export function councilSignal(opinions: CouncilOpinion[]): CouncilSignal {
  const valid = opinions.filter((o) => Number.isFinite(o.confidence) && [0, 1, 2].includes(o.lean));
  if (!valid.length) return { probabilityA: null, agreement: null, voices: 0, opinions: [] };
  // A 50%-confident read says nothing; weight each voice by how far it is from a coin flip (min weight keeps neutral votes counted).
  const weights = valid.map((o) => Math.max(0.05, Math.abs(asP(o) - 0.5) * 2));
  const total = weights.reduce((s, w) => s + w, 0);
  const probabilityA = valid.reduce((s, o, i) => s + asP(o) * weights[i], 0) / total;
  const a = valid.filter((o) => o.lean === 1).length;
  const b = valid.filter((o) => o.lean === 2).length;
  return {
    probabilityA: Math.round(probabilityA * 1000) / 1000,
    agreement: Math.round((Math.max(a, b) / valid.length) * 100) / 100,
    voices: valid.length,
    opinions: [...valid].sort((x, y) => y.at - x.at),
  };
}
