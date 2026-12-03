/**
 * The News Trader's forecast: one LLM call that reads the market and the latest headlines and returns a calibrated
 * probability for side A, a confidence and the headlines that moved it. Headlines are untrusted text (fenced, never
 * instructions). The model never sees the pool's odds, so its estimate is independent of the crowd it trades against.
 */
import { callLLMWithMeta, extractJson } from "../llm";
import { fenceUntrusted, INJECTION_GUARD } from "../prompt-safety";
import type { Headline } from "./news";

export interface TraderEstimate {
  probabilityA: number;
  confidence: number;
  rationale: string;
  /** Indexes into the headlines the model leaned on. */
  drivers: number[];
  model: string;
}

export interface MarketForEstimate {
  question: string;
  labelA: string;
  labelB: string;
  resolutionUrl: string;
  /** Unix seconds. */
  deadline: number;
}

/** The council's folded read (lib/council-signal.ts), as one more input (never the pool's odds). */
export interface CouncilInput {
  probabilityA: number;
  voices: number;
  agreement: number | null;
}

export function estimatePrompt(m: MarketForEstimate, headlines: Headline[], now = Date.now(), council?: CouncilInput | null): string {
  const news = headlines.map((h, i) => `[${i}] ${new Date(h.publishedAt).toISOString().slice(0, 16)} ${h.source}: ${h.title}`).join("\n");
  return `You are a careful forecaster trading a prediction market. Today is ${new Date(now).toISOString().slice(0, 10)}.
${INJECTION_GUARD}

Market: ${fenceUntrusted("question", m.question)}
Side A: ${fenceUntrusted("side A", m.labelA)}
Side B: ${fenceUntrusted("side B", m.labelB)}
Resolves from: ${fenceUntrusted("source", m.resolutionUrl)}
Deadline: ${new Date(m.deadline * 1000).toISOString()}

Latest headlines, newest first:
${fenceUntrusted("headlines", news || "(none in the last 72 hours)")}

${council ? `Mimir's AI council (${council.voices} personas, ${Math.round((council.agreement ?? 0) * 100)}% agreeing) puts side A at ${Math.round(council.probabilityA * 100)}%. Weigh it as one more opinion, not as the answer.

` : ""}Estimate the probability that side A wins. Be calibrated: with no relevant news, stay near your prior and lower your confidence.
Answer JSON only: {"probabilityA": 0..1, "confidence": 0..100, "rationale": "two sentences", "drivers": [headline indexes]}`;
}

/** Parses and bounds the model's answer; null when it is not usable. */
export function parseEstimate(text: string, headlineCount: number): Omit<TraderEstimate, "model"> | null {
  const raw = extractJson(text, "{");
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const p = Number(j.probabilityA);
    const c = Number(j.confidence);
    if (!Number.isFinite(p) || p < 0 || p > 1 || !Number.isFinite(c)) return null;
    const drivers = Array.isArray(j.drivers) ? j.drivers.map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < headlineCount) : [];
    return { probabilityA: p, confidence: Math.max(0, Math.min(100, Math.round(c))), rationale: String(j.rationale ?? "").slice(0, 600), drivers };
  } catch {
    return null;
  }
}

export async function estimateMarket(m: MarketForEstimate, headlines: Headline[], council?: CouncilInput | null): Promise<TraderEstimate | null> {
  const res = await callLLMWithMeta(estimatePrompt(m, headlines, Date.now(), council), { maxTokens: 400, jsonOnly: true, role: "council", temperature: 0.1 });
  const parsed = parseEstimate(res.text, headlines.length);
  return parsed ? { ...parsed, model: `${res.provider}/${res.model}` } : null;
}
