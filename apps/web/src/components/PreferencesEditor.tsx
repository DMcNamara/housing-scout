import {
  compileRenderedPrompt,
  type HouseHuntMemoryDoc,
  MAX_MEMORY_RULES,
  type MemoryRule,
  type MemoryRuleCategory,
} from '@housing-scout/shared';
import { type FormEvent, useId, useState } from 'react';

export interface PreferencesEditorProps {
  value: HouseHuntMemoryDoc;
  readOnly?: boolean;
  onChange?: (next: HouseHuntMemoryDoc) => void;
  showPromptPreview?: boolean;
  headingLevel?: 'h2' | 'h3';
}

const CATEGORY_SECTIONS: ReadonlyArray<{
  category: MemoryRuleCategory;
  title: string;
  description: string;
  emptyText: string;
  badgeClass: string;
}> = [
  {
    category: 'hard_constraint',
    title: 'Must-Haves',
    description: 'Strict requirements that every apartment should meet.',
    emptyText: 'No must-have rules listed yet.',
    badgeClass: 'border-red-900 bg-red-50 text-red-950',
  },
  {
    category: 'strong_preference',
    title: 'Strong Preferences',
    description: 'Very important features that strongly raise a listing’s score.',
    emptyText: 'No strong preferences listed yet.',
    badgeClass: 'border-blue-900 bg-blue-50 text-blue-950',
  },
  {
    category: 'soft_signal',
    title: 'Nice-to-Haves',
    description: 'Helpful bonuses when comparing otherwise good apartments.',
    emptyText: 'No nice-to-haves listed yet.',
    badgeClass: 'border-emerald-900 bg-emerald-50 text-emerald-950',
  },
  {
    category: 'dislike',
    title: 'Things to Avoid',
    description: 'Features or surroundings that should lower a listing’s score.',
    emptyText: 'No dislikes listed yet.',
    badgeClass: 'border-amber-900 bg-amber-50 text-amber-950',
  },
];

function createUniqueRuleId(statement: string, existing: ReadonlyArray<MemoryRule>): string {
  const base =
    statement
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'rule';
  const taken = new Set(existing.map((r) => r.ruleId));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) {
    n += 1;
  }
  return `${base}-${n}`;
}

export function PreferencesEditor({
  value,
  readOnly = false,
  onChange,
  showPromptPreview = true,
  headingLevel = 'h2',
}: PreferencesEditorProps) {
  const summaryId = useId();
  const newCategoryId = useId();
  const newStatementId = useId();
  const newRationaleId = useId();
  const addErrorId = useId();
  const editStatementId = useId();
  const editRationaleId = useId();
  const editCategoryId = useId();

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editStatement, setEditStatement] = useState('');
  const [editRationale, setEditRationale] = useState('');
  const [editCategory, setEditCategory] = useState<MemoryRuleCategory>('strong_preference');

  const [newCategory, setNewCategory] = useState<MemoryRuleCategory>('strong_preference');
  const [newStatement, setNewStatement] = useState('');
  const [newRationale, setNewRationale] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const HeadingTag = headingLevel;
  const atLimit = value.rules.length >= MAX_MEMORY_RULES;
  const renderedPrompt = compileRenderedPrompt(value);

  function updateSummary(nextSummary: string) {
    if (readOnly || !onChange) return;
    onChange({
      ...value,
      narrativeSummary: nextSummary,
    });
  }

  function removeRule(ruleId: string) {
    if (readOnly || !onChange) return;
    onChange({
      ...value,
      rules: value.rules.filter((rule) => rule.ruleId !== ruleId),
    });
    if (editingRuleId === ruleId) {
      setEditingRuleId(null);
    }
  }

  function startEditing(rule: MemoryRule) {
    setEditingRuleId(rule.ruleId);
    setEditCategory(rule.category);
    setEditStatement(rule.statement);
    setEditRationale(rule.rationale ?? '');
  }

  function saveEdit(ruleId: string) {
    if (readOnly || !onChange) return;
    const trimmed = editStatement.trim();
    if (!trimmed) return;
    const rationale = editRationale.trim();
    onChange({
      ...value,
      rules: value.rules.map((rule) =>
        rule.ruleId === ruleId
          ? {
              ...rule,
              category: editCategory,
              statement: trimmed.slice(0, 200),
              ...(rationale ? { rationale: rationale.slice(0, 400) } : { rationale: undefined }),
              updatedAt: new Date().toISOString(),
            }
          : rule,
      ),
    });
    setEditingRuleId(null);
  }

  function handleAddRule(event: FormEvent) {
    event.preventDefault();
    if (readOnly || !onChange) return;
    setAddError(null);

    if (value.rules.length >= MAX_MEMORY_RULES) {
      setAddError(`You can save up to ${MAX_MEMORY_RULES} preference rules.`);
      return;
    }

    const trimmed = newStatement.trim();
    if (!trimmed) {
      setAddError('Please enter a short rule description before adding it.');
      return;
    }

    const rationale = newRationale.trim();
    const newRule: MemoryRule = {
      ruleId: createUniqueRuleId(trimmed, value.rules),
      category: newCategory,
      statement: trimmed.slice(0, 200),
      ...(rationale ? { rationale: rationale.slice(0, 400) } : {}),
      updatedAt: new Date().toISOString(),
    };

    onChange({
      ...value,
      rules: [...value.rules, newRule],
    });
    setNewStatement('');
    setNewRationale('');
  }

  return (
    <div className="space-y-8">
      <div className="rounded-2xl border-2 border-stone-300 bg-white p-6">
        <label htmlFor={summaryId} className="block text-xl font-bold text-stone-950">
          Plain-English Search Summary
        </label>
        <p className="mt-1 text-base text-stone-800">
          This short summary guides how Housing Scout ranks apartments for you.
        </p>
        {readOnly ? (
          <p className="mt-3 text-lg leading-relaxed text-stone-950">{value.narrativeSummary}</p>
        ) : (
          <textarea
            id={summaryId}
            name="narrativeSummary"
            rows={4}
            maxLength={1500}
            value={value.narrativeSummary}
            onChange={(event) => updateSummary(event.target.value)}
            className="mt-3 w-full rounded-xl border-2 border-stone-600 bg-white p-4 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
          />
        )}
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <HeadingTag className="text-2xl font-bold text-stone-950">Preference Rules</HeadingTag>
        <p className="text-base font-semibold text-stone-800" aria-live="polite">
          {value.rules.length} of {MAX_MEMORY_RULES} rules used
        </p>
      </div>

      <div className="space-y-6">
        {CATEGORY_SECTIONS.map((section) => {
          const rulesInSection = value.rules.filter((rule) => rule.category === section.category);
          return (
            <section
              key={section.category}
              className="rounded-2xl border-2 border-stone-300 bg-white p-6"
            >
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-xl font-bold text-stone-950">{section.title}</h3>
                <span
                  className={`rounded-full border-2 px-3 py-0.5 text-base font-semibold ${section.badgeClass}`}
                >
                  {rulesInSection.length}
                </span>
              </div>
              <p className="mt-1 text-base text-stone-800">{section.description}</p>

              {rulesInSection.length === 0 ? (
                <p className="mt-4 text-base italic text-stone-700">{section.emptyText}</p>
              ) : (
                <ul className="mt-4 space-y-4">
                  {rulesInSection.map((rule) => {
                    const isEditing = editingRuleId === rule.ruleId;
                    if (isEditing && !readOnly) {
                      return (
                        <li
                          key={rule.ruleId}
                          className="rounded-xl border-2 border-blue-900 bg-blue-50/40 p-4"
                        >
                          <div className="space-y-3">
                            <div>
                              <label
                                htmlFor={editCategoryId}
                                className="block text-base font-semibold text-stone-950"
                              >
                                Group
                              </label>
                              <select
                                id={editCategoryId}
                                value={editCategory}
                                onChange={(e) =>
                                  setEditCategory(e.target.value as MemoryRuleCategory)
                                }
                                className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-3 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                              >
                                {CATEGORY_SECTIONS.map((opt) => (
                                  <option key={opt.category} value={opt.category}>
                                    {opt.title}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label
                                htmlFor={editStatementId}
                                className="block text-base font-semibold text-stone-950"
                              >
                                Rule wording
                              </label>
                              <input
                                id={editStatementId}
                                type="text"
                                maxLength={200}
                                value={editStatement}
                                onChange={(e) => setEditStatement(e.target.value)}
                                className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-3 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                              />
                            </div>
                            <div>
                              <label
                                htmlFor={editRationaleId}
                                className="block text-base font-semibold text-stone-950"
                              >
                                Why it matters (optional)
                              </label>
                              <input
                                id={editRationaleId}
                                type="text"
                                maxLength={400}
                                value={editRationale}
                                onChange={(e) => setEditRationale(e.target.value)}
                                className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-3 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                              />
                            </div>
                            <div className="flex flex-wrap gap-3 pt-1">
                              <button
                                type="button"
                                onClick={() => saveEdit(rule.ruleId)}
                                className="tap-target rounded-xl bg-blue-900 px-5 py-2 text-lg font-semibold text-white hover:bg-blue-800 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                              >
                                Save rule
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingRuleId(null)}
                                className="tap-target rounded-xl border-2 border-stone-700 bg-white px-5 py-2 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                              >
                                Cancel edit
                              </button>
                            </div>
                          </div>
                        </li>
                      );
                    }

                    return (
                      <li
                        key={rule.ruleId}
                        className="flex flex-wrap items-start justify-between gap-4 rounded-xl border-2 border-stone-200 bg-stone-50 p-4"
                      >
                        <div className="max-w-[60ch]">
                          <p className="text-lg font-semibold text-stone-950">{rule.statement}</p>
                          {rule.rationale ? (
                            <p className="mt-1 text-base text-stone-800">{rule.rationale}</p>
                          ) : null}
                        </div>
                        {readOnly ? null : (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => startEditing(rule)}
                              aria-label={`Edit rule: ${rule.statement}`}
                              className="tap-target rounded-xl border-2 border-stone-700 bg-white px-4 py-2 text-base font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => removeRule(rule.ruleId)}
                              aria-label={`Remove rule: ${rule.statement}`}
                              className="tap-target rounded-xl border-2 border-red-900 bg-white px-4 py-2 text-base font-semibold text-red-950 hover:bg-red-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-red-900"
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {readOnly ? null : (
        <div className="rounded-2xl border-2 border-stone-300 bg-white p-6">
          <h3 className="text-xl font-bold text-stone-950">Add a New Rule</h3>
          <div className="mt-4 space-y-4">
            {addError ? (
              <div
                id={addErrorId}
                role="alert"
                className="rounded-xl border-2 border-red-800 bg-red-50 p-3 text-base font-medium text-red-950"
              >
                {addError}
              </div>
            ) : null}

            <div>
              <label
                htmlFor={newCategoryId}
                className="block text-base font-semibold text-stone-950"
              >
                How important is this rule?
              </label>
              <select
                id={newCategoryId}
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as MemoryRuleCategory)}
                className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-3 py-2 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
              >
                {CATEGORY_SECTIONS.map((opt) => (
                  <option key={opt.category} value={opt.category}>
                    {opt.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor={newStatementId}
                className="block text-base font-semibold text-stone-950"
              >
                Rule description
              </label>
              <input
                id={newStatementId}
                type="text"
                maxLength={200}
                value={newStatement}
                onChange={(e) => {
                  setNewStatement(e.target.value);
                  if (addError) setAddError(null);
                }}
                aria-invalid={addError ? 'true' : undefined}
                aria-describedby={addError ? addErrorId : undefined}
                placeholder="Example: Close to a grocery store or pharmacy"
                className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
              />
            </div>

            <div>
              <label
                htmlFor={newRationaleId}
                className="block text-base font-semibold text-stone-950"
              >
                Why this matters (optional)
              </label>
              <input
                id={newRationaleId}
                type="text"
                maxLength={400}
                value={newRationale}
                onChange={(e) => setNewRationale(e.target.value)}
                placeholder="Example: Makes errands easier without driving"
                className="tap-target mt-1 w-full rounded-xl border-2 border-stone-600 bg-white px-4 py-3 text-lg text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800"
              />
            </div>

            <button
              type="button"
              onClick={handleAddRule}
              disabled={atLimit}
              className="tap-target rounded-xl border-2 border-blue-900 bg-white px-6 py-3 text-lg font-semibold text-blue-950 hover:bg-blue-50 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
            >
              {atLimit ? `Maximum of ${MAX_MEMORY_RULES} rules reached` : 'Add Rule'}
            </button>
          </div>
        </div>
      )}

      {showPromptPreview ? (
        <details className="rounded-2xl border-2 border-stone-300 bg-white p-6">
          <summary className="tap-target cursor-pointer text-lg font-bold text-stone-950 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800">
            View Full Instructions Sent to Listing Reviewer
          </summary>
          <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-xl bg-stone-100 p-4 font-sans text-base leading-relaxed text-stone-900">
            {renderedPrompt}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
