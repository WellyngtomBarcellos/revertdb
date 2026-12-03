import { ValidationError } from '../exceptions/ValidationError';

/**
 * Conservative allowlist for unquoted-style SQL identifiers.
 *
 * Rationale: even though MySQL can quote almost any identifier with backticks,
 * RevertDB only ever accepts identifiers matching this pattern. That makes
 * injection through dynamic identifiers structurally impossible — we never need
 * to "escape" a hostile name because hostile names are rejected outright.
 * See docs/architecture.md (ADR-003).
 */
const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** MySQL limit for identifier length (64 chars). */
const MAX_IDENTIFIER_LENGTH = 64;

export function isValidIdentifier(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  if (name.length === 0 || name.length > MAX_IDENTIFIER_LENGTH) return false;
  return IDENTIFIER_PATTERN.test(name);
}

/**
 * Validate a single SQL identifier, throwing {@link ValidationError} if invalid.
 * @returns the same name, for convenient inline use.
 */
export function assertIdentifier(name: unknown, label = 'identifier'): string {
  if (!isValidIdentifier(name)) {
    throw new ValidationError(`Invalid SQL ${label}: ${JSON.stringify(name)}`, {
      value: typeof name === 'string' ? name : undefined,
    });
  }
  return name;
}

/**
 * Validate and quote an identifier with backticks for use in SQL text.
 * The name must pass {@link assertIdentifier} first; backtick escaping is
 * applied as defense-in-depth but is unreachable for valid names.
 */
export function quoteIdentifier(name: unknown, label = 'identifier'): string {
  const safe = assertIdentifier(name, label);
  return `\`${safe.replace(/`/g, '``')}\``;
}

/**
 * Split and validate a possibly qualified name (`schema.table` or `table`).
 * @returns validated parts in order.
 */
export function splitQualifiedName(
  name: unknown,
  label = 'qualified name',
  maxParts = 2,
): string[] {
  if (typeof name !== 'string' || name.length === 0) {
    throw new ValidationError(`Invalid SQL ${label}: ${JSON.stringify(name)}`);
  }
  const parts = name.split('.');
  if (parts.length > maxParts) {
    throw new ValidationError(`Invalid SQL ${label}: too many qualifiers in "${name}"`, {
      value: name,
    });
  }
  return parts.map((part) => assertIdentifier(part, label));
}

/**
 * Quote each part of a qualified name and join with dots.
 */
export function quoteQualifiedName(name: unknown, label = 'qualified name'): string {
  return splitQualifiedName(name, label)
    .map((part) => quoteIdentifier(part, label))
    .join('.');
}
