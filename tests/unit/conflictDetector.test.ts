import { describe, expect, it } from 'vitest';

import { detectConflict, diffColumns } from '../../src/undo/ConflictDetector';
import type { ConflictDetectionInput } from '../../src/undo/ConflictDetector';

function input(overrides: Partial<ConflictDetectionInput> = {}): ConflictDetectionInput {
  return {
    operation: 'UPDATE',
    alreadyReverted: false,
    untracked: false,
    tableMissing: false,
    currentState: { id: 1, label: 'b' },
    expectedState: { id: 1, label: 'b' },
    ...overrides,
  };
}

describe('detectConflict', () => {
  it('returns null when the state still matches', () => {
    expect(detectConflict(input())).toBeNull();
  });

  it('treats key order as irrelevant when comparing states', () => {
    const conflict = detectConflict(
      input({ currentState: { label: 'b', id: 1 }, expectedState: { id: 1, label: 'b' } }),
    );
    expect(conflict).toBeNull();
  });

  it('reports ALREADY_REVERTED before any other reason', () => {
    const conflict = detectConflict(
      input({ alreadyReverted: true, untracked: true, tableMissing: true }),
    );
    expect(conflict?.reason).toBe('ALREADY_REVERTED');
  });

  it('reports UNTRACKED_TABLE before TABLE_MISSING', () => {
    const conflict = detectConflict(input({ untracked: true, tableMissing: true }));
    expect(conflict?.reason).toBe('UNTRACKED_TABLE');
  });

  it('reports TABLE_MISSING when the origin table was dropped', () => {
    const conflict = detectConflict(input({ tableMissing: true }));
    expect(conflict?.reason).toBe('TABLE_MISSING');
  });

  it('reports ROW_MISSING when undoing an INSERT/UPDATE without a row', () => {
    expect(detectConflict(input({ operation: 'INSERT', currentState: null }))?.reason).toBe(
      'ROW_MISSING',
    );
    expect(detectConflict(input({ operation: 'UPDATE', currentState: null }))?.reason).toBe(
      'ROW_MISSING',
    );
  });

  it('reports STATE_DIVERGED with the differing columns', () => {
    const conflict = detectConflict(
      input({
        operation: 'UPDATE',
        currentState: { id: 1, label: 'c', extra: true },
        expectedState: { id: 1, label: 'b' },
      }),
    );
    expect(conflict?.reason).toBe('STATE_DIVERGED');
    expect(conflict?.changedColumns).toEqual(['label']);
    expect(conflict?.message).toContain('label');
  });

  it('detects nested divergence inside JSON columns', () => {
    const conflict = detectConflict(
      input({
        currentState: { prefs: { theme: 'light' } },
        expectedState: { prefs: { theme: 'dark' } },
      }),
    );
    expect(conflict?.reason).toBe('STATE_DIVERGED');
    expect(conflict?.changedColumns).toEqual(['prefs']);
  });

  it('ignores columns added to the table after capture', () => {
    const conflict = detectConflict(
      input({
        currentState: { id: 1, label: 'b', added_later: 'x' },
        expectedState: { id: 1, label: 'b' },
      }),
    );
    expect(conflict).toBeNull();
  });

  it('reports ROW_EXISTS when undoing a DELETE and the row is back', () => {
    const conflict = detectConflict(
      input({ operation: 'DELETE', currentState: { id: 1 }, expectedState: null }),
    );
    expect(conflict?.reason).toBe('ROW_EXISTS');
  });

  it('allows undoing a DELETE while the row is absent', () => {
    expect(
      detectConflict(input({ operation: 'DELETE', currentState: null, expectedState: null })),
    ).toBeNull();
  });
});

describe('diffColumns', () => {
  it('lists only the keys whose values differ', () => {
    expect(diffColumns({ a: 1, b: 'x', c: null }, { a: 1, b: 'y', c: null })).toEqual(['b']);
  });

  it('treats a missing key as a difference', () => {
    expect(diffColumns({ a: 1 }, {})).toEqual(['a']);
  });
});
