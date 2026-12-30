import {
  type HouseHuntMemoryDoc,
  type HuntRole,
  type MemoryRule,
  type MemoryRuleCategory,
  type SanitizedStructuredCriteria,
  type StructuredCriteria,
  sanitizeCriteriaForLlm,
} from './index.js';

export const HUNT_ROLE_RANK: Record<HuntRole, number> = {
  viewer: 1,
  editor: 2,
  owner: 3,
};

export function hasMinimumHuntRole(actual: HuntRole, required: HuntRole): boolean {
  return HUNT_ROLE_RANK[actual] >= HUNT_ROLE_RANK[required];
}

/**
 * Redacts `annualGrossIncomeUsd` for all non-owner roles so household income
 * never crosses API boundaries to editors or viewers.
 */
export function serializeStructuredCriteriaForRole(
  criteria: StructuredCriteria,
  role: HuntRole,
): StructuredCriteria | SanitizedStructuredCriteria {
  if (role === 'owner') {
    return criteria;
  }
  return sanitizeCriteriaForLlm(criteria);
}

const RENDERED_PROMPT_SECTIONS: ReadonlyArray<{
  category: MemoryRuleCategory;
  heading: string;
}> = [
  { category: 'hard_constraint', heading: '## Hard Constraints' },
  { category: 'strong_preference', heading: '## Strong Preferences' },
  { category: 'soft_signal', heading: '## Positive Soft Signals' },
  { category: 'dislike', heading: '## Dislikes & Penalties' },
];

function formatRuleLine(rule: MemoryRule): string {
  const statement = rule.statement.trim();
  const rationale = rule.rationale?.trim();
  if (rationale) {
    return `- [${rule.ruleId}] ${statement} — ${rationale}`;
  }
  return `- [${rule.ruleId}] ${statement}`;
}

/**
 * Deterministically compiles `HouseHuntMemoryDoc` into the exact Markdown structure
 * stored in `house_hunts.rendered_prompt` and fed to Stage 2 evaluation.
 */
export function compileRenderedPrompt(preferencesDoc: HouseHuntMemoryDoc): string {
  const blocks: string[] = [`## Renter Summary\n${preferencesDoc.narrativeSummary.trim()}`];

  for (const { category, heading } of RENDERED_PROMPT_SECTIONS) {
    const matching = preferencesDoc.rules.filter((rule) => rule.category === category);
    const body =
      matching.length > 0 ? matching.map(formatRuleLine).join('\n') : '- None specified.';
    blocks.push(`${heading}\n${body}`);
  }

  return blocks.join('\n\n');
}
