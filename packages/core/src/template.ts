import { roll } from './dice.js';
import type { Data, Json } from './types.js';

/**
 * A template describes the fields that sheets of one kind have. It shapes the sheet editor and
 * keeps derived values up to date; it never stops a sheet from holding other fields as well.
 *
 *   number, text, longtext, boolean, select   stored on the sheet as entered
 *   formula   worked out by the server from other number fields and stored on the sheet
 *   dice      a roll offered on the sheet, such as 1d20 + @dex_mod; nothing is stored
 */
export type FieldType = 'number' | 'text' | 'longtext' | 'boolean' | 'select' | 'formula' | 'dice';
export interface TemplateField {
  key: string;
  label: string;
  type: FieldType;
  /** A heading to show the field under. */
  group?: string;
  /** Filled in when a sheet is created. */
  default?: Json;
  /** For select fields. */
  options?: string[];
  /** For formula and dice fields. Uses the dice syntax: @other_field, + - * /, floor(), min(), max() ... */
  formula?: string;
}
export interface Template {
  id: string;
  campaignId: string;
  /** Applies to every sheet of this kind. One template per kind. */
  kind: string;
  name: string;
  fields: TemplateField[];
  updatedAt: number;
}

export const FIELD_TYPES: readonly FieldType[] = ['number', 'text', 'longtext', 'boolean', 'select', 'formula', 'dice'];

const numbers = (data: Data): Record<string, number> => {
  const vars: Record<string, number> = {};
  for (const [k, v] of Object.entries(data)) if (typeof v === 'number') vars[k] = v;
  return vars;
};

/** Why a formula cannot be used, or null. Fields listed in `known` count as numbers. */
export function formulaError(formula: string, known: string[], allowDice: boolean): string | null {
  try {
    const result = roll(formula, { rng: () => 0.5, vars: Object.fromEntries(known.map((k) => [k, 1])) });
    if (!allowDice && result.terms.length) return 'A formula cannot roll dice. Use a dice field for rolls.';
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : 'Invalid formula';
  }
}

/**
 * Returns the sheet data with every formula field recalculated. Formulas run top to bottom, so a
 * formula can use the formulas above it. One that cannot be worked out (a field it needs is not a
 * number yet) is left off the sheet.
 */
export function derive(fields: TemplateField[], data: Data): Data {
  const next = { ...data };
  const vars = numbers(next);
  for (const f of fields) {
    if (f.type !== 'formula' || !f.formula) continue;
    try {
      const value = roll(f.formula, { rng: () => 0.5, vars }).total;
      if (!Number.isFinite(value)) throw new Error('not a number');
      next[f.key] = value;
      vars[f.key] = value;
    } catch {
      delete next[f.key];
      delete vars[f.key];
    }
  }
  return next;
}

/** The starting data for a new sheet: given values first, then the template's defaults. */
export function withDefaults(fields: TemplateField[], data: Data): Data {
  const next = { ...data };
  for (const f of fields) if (f.default !== undefined && f.type !== 'formula' && f.type !== 'dice' && next[f.key] === undefined) next[f.key] = f.default;
  return next;
}
