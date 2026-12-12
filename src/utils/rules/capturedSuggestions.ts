import type { CapturedExchangeSnapshot } from '../capture/capturedExchange';
import {
  capturedConditionCandidates,
  conditionFromCandidate,
  type CapturedConditionCandidate,
} from './capturedConditions';
import { capturedUrlPattern } from './capturedIdentity';
import type { RuleFilter } from '../../types';

export interface CapturedSuggestion {
  fields: string[];
  coverage: number;
  sampleCount: number;
  conflicts: number;
}

export function capturedSuggestions(snapshots: CapturedExchangeSnapshot[]): CapturedSuggestion[] {
  const samples = snapshots.slice(0, 100);
  if (samples.length < 2) return [];
  const identity = (sample: CapturedExchangeSnapshot): string =>
    `${sample.request.family}:${sample.request.method}:${capturedUrlPattern(sample.request)}`;
  if (samples.some((sample) => identity(sample) !== identity(samples[0]!))) return [];
  const candidates = samples.map((sample) =>
    capturedConditionCandidates(sample).candidates.filter(
      (candidate) => candidate.op === 'eq' && !candidate.sensitive && !candidate.volatile,
    ),
  );
  const common = [...new Set(candidates[0]!.map((candidate) => candidate.id))]
    .filter(
      (id) =>
        candidates.every((rows) => rows.some((candidate) => candidate.id === id)) &&
        new Set(candidates.map((rows) => conditionFromCandidate(rows.find((candidate) => candidate.id === id)!)?.value))
          .size > 1,
    )
    .slice(0, 16);
  const responseKey = (sample: CapturedExchangeSnapshot): string => {
    let body = sample.response.text;
    if (!sample.response.isBase64) {
      try {
        const stable = (value: unknown): unknown =>
          Array.isArray(value)
            ? value.map(stable)
            : value && typeof value === 'object'
              ? Object.fromEntries(
                  Object.entries(value)
                    .sort(([left], [right]) => left.localeCompare(right))
                    .map(([key, item]) => [key, stable(item)]),
                )
              : value;
        body = JSON.stringify(stable(JSON.parse(body ?? '')));
      } catch {
        /* Raw responses are compared as captured. */
      }
    }
    return JSON.stringify([body, sample.response.status, sample.response.mime, sample.response.isBase64]);
  };
  const evaluate = (fields: string[]): CapturedSuggestion => {
    const partitions = new Map<string, Set<string>>();
    for (const [index, sample] of samples.entries()) {
      const key = JSON.stringify(
        fields.map((field) => {
          const candidate = candidates[index]!.find((entry) => entry.id === field)!;
          return conditionFromCandidate(candidate)?.value;
        }),
      );
      const bucket = partitions.get(key) ?? new Set<string>();
      bucket.add(responseKey(sample));
      partitions.set(key, bucket);
    }
    return {
      fields,
      coverage: samples.length,
      sampleCount: samples.length,
      conflicts: [...partitions.values()].filter((bucket) => bucket.size > 1).length,
    };
  };
  if (new Set(samples.map(responseKey)).size < 2) return [];
  const proposals = common.map((field) => evaluate([field]));
  for (let left = 0; left < common.length; left += 1) {
    for (let right = left + 1; right < common.length; right += 1) {
      proposals.push(evaluate([common[left]!, common[right]!]));
      if (common.length <= 10) {
        for (let third = right + 1; third < common.length; third += 1) {
          proposals.push(evaluate([common[left]!, common[right]!, common[third]!]));
        }
      }
    }
  }
  return proposals
    .filter(
      (proposal) =>
        proposal.conflicts === 0 &&
        !proposals.some(
          (other) =>
            other.conflicts === 0 &&
            other.fields.length < proposal.fields.length &&
            other.fields.every((field) => proposal.fields.includes(field)),
        ),
    )
    .sort(
      (left, right) =>
        left.fields.length - right.fields.length ||
        Number(left.fields.some((field) => /page|limit|offset/i.test(field))) -
          Number(right.fields.some((field) => /page|limit|offset/i.test(field))),
    )
    .slice(0, 5);
}

export function capturedFieldTemplate(
  snapshot: CapturedExchangeSnapshot,
  fieldIds: string[],
): { conditions: RuleFilter[]; missing: string[] } {
  const candidates = capturedConditionCandidates(snapshot).candidates;
  const conditions: RuleFilter[] = [];
  const missing: string[] = [];
  for (const field of fieldIds) {
    const candidate: CapturedConditionCandidate | undefined = candidates.find(
      (entry) => entry.id === field && entry.op && !entry.sensitive && !entry.volatile,
    );
    const condition = candidate ? conditionFromCandidate(candidate) : undefined;
    if (condition) {
      conditions.push({ ...condition, id: crypto.randomUUID() });
    } else {
      missing.push(field);
    }
  }
  return { conditions, missing };
}
