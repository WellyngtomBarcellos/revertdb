import { describe, expect, it } from 'vitest';

import type { Change, ChangeOperation } from '../../src/models/Change';
import type { FkRelation } from '../../src/models/FkRelation';
import { orderChangesForUndo } from '../../src/undo/changeSetOrder';

function makeChange(overrides: Partial<Change> = {}): Change {
  return {
    id: 'change-1',
    changesetId: 'cs-1',
    schema: 'app',
    table: 'things',
    primaryKey: 1,
    operation: 'INSERT',
    previousState: null,
    newState: { id: 1 },
    timestamp: new Date('2026-01-01T00:00:00Z'),
    userId: null,
    connectionId: null,
    revertedAt: null,
    ...overrides,
  };
}

function relation(
  childTable: string,
  childColumns: string[],
  parentTable: string,
  parentColumns: string[],
  schema = 'app',
): FkRelation {
  return {
    childSchema: schema,
    childTable,
    childColumns,
    parentSchema: schema,
    parentTable,
    parentColumns,
  };
}

function ids(changes: readonly Change[]): string[] {
  return changes.map((change) => change.id);
}

describe('orderChangesForUndo', () => {
  it('returns the base order when there are no relations', () => {
    const changes = [makeChange({ id: 'a' }), makeChange({ id: 'b' }), makeChange({ id: 'c' })];
    expect(orderChangesForUndo(changes, [])).toEqual(changes);
  });

  it('returns the base order for a single change', () => {
    const changes = [makeChange({ id: 'only' })];
    expect(orderChangesForUndo(changes, [relation('things', ['id'], 'things', ['id'])])).toEqual(
      changes,
    );
  });

  it('deletes the child row before the parent row when undoing INSERTs', () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'INSERT',
      newState: { id: 1 },
    });
    const child = makeChange({
      id: 'child',
      table: 'children',
      operation: 'INSERT',
      newState: { id: 10, parent_id: 1 },
    });
    // Base order (newest first) has the parent first — FK requires the opposite.
    const ordered = orderChangesForUndo(
      [parent, child],
      [relation('children', ['parent_id'], 'parents', ['id'])],
    );
    expect(ids(ordered)).toEqual(['child', 'parent']);
  });

  it('restores the parent row before the child row when undoing DELETEs', () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'DELETE',
      previousState: { id: 1 },
      newState: null,
    });
    const child = makeChange({
      id: 'child',
      table: 'children',
      operation: 'DELETE',
      previousState: { id: 10, parent_id: 1 },
      newState: null,
    });
    const ordered = orderChangesForUndo(
      [child, parent],
      [relation('children', ['parent_id'], 'parents', ['id'])],
    );
    expect(ids(ordered)).toEqual(['parent', 'child']);
  });

  it('orders self-referencing rows children-first by row-level FK values', () => {
    // Base order mimics equal timestamps with UUIDv1 tie-break: insertion
    // order, i.e. the parent node first (would violate FK when undone).
    const node1 = makeChange({
      id: 'node1',
      table: 'tree',
      operation: 'INSERT',
      newState: { id: 1, parent_id: null },
    });
    const node2 = makeChange({
      id: 'node2',
      table: 'tree',
      operation: 'INSERT',
      newState: { id: 2, parent_id: 1 },
    });
    const node3 = makeChange({
      id: 'node3',
      table: 'tree',
      operation: 'INSERT',
      newState: { id: 3, parent_id: 2 },
    });
    const ordered = orderChangesForUndo(
      [node1, node2, node3],
      [relation('tree', ['parent_id'], 'tree', ['id'])],
    );
    expect(ids(ordered)).toEqual(['node3', 'node2', 'node1']);
  });

  it('adds no edge when the child row does not reference the parent row', () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'INSERT',
      newState: { id: 1 },
    });
    const unrelated = makeChange({
      id: 'unrelated',
      table: 'children',
      operation: 'INSERT',
      newState: { id: 10, parent_id: 999 },
    });
    const ordered = orderChangesForUndo(
      [parent, unrelated],
      [relation('children', ['parent_id'], 'parents', ['id'])],
    );
    expect(ids(ordered)).toEqual(['parent', 'unrelated']);
  });

  it('imposes no constraint for mixed INSERT/DELETE compensation pairs', () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'DELETE',
      previousState: { id: 1 },
      newState: null,
    });
    const child = makeChange({
      id: 'child',
      table: 'children',
      operation: 'INSERT',
      newState: { id: 10, parent_id: 1 },
    });
    const ordered = orderChangesForUndo(
      [parent, child],
      [relation('children', ['parent_id'], 'parents', ['id'])],
    );
    expect(ids(ordered)).toEqual(['parent', 'child']);
  });

  it('imposes no constraint when both compensations are UPDATEs', () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'UPDATE',
      previousState: { id: 1, label: 'a' },
      newState: { id: 1, label: 'b' },
    });
    const child = makeChange({
      id: 'child',
      table: 'children',
      operation: 'UPDATE',
      previousState: { id: 10, parent_id: 1 },
      newState: { id: 10, parent_id: 1 },
    });
    const ordered = orderChangesForUndo(
      [parent, child],
      [relation('children', ['parent_id'], 'parents', ['id'])],
    );
    expect(ids(ordered)).toEqual(['parent', 'child']);
  });

  it('falls back to base order when FK edges form a cycle', () => {
    const a = makeChange({
      id: 'a',
      table: 'a',
      operation: 'INSERT',
      newState: { id: 1, b_id: 2 },
    });
    const b = makeChange({
      id: 'b',
      table: 'b',
      operation: 'INSERT',
      newState: { id: 2, a_id: 1 },
    });
    const ordered = orderChangesForUndo(
      [a, b],
      [relation('a', ['b_id'], 'b', ['id']), relation('b', ['a_id'], 'a', ['id'])],
    );
    expect(ids(ordered)).toEqual(['a', 'b']);
  });

  it('requires every column of a composite FK to match', () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'INSERT',
      newState: { tenant: 'acme', id: 1 },
    });
    const matching = makeChange({
      id: 'matching',
      table: 'children',
      operation: 'INSERT',
      newState: { id: 10, p_tenant: 'acme', p_id: 1 },
    });
    const mismatch = makeChange({
      id: 'mismatch',
      table: 'children',
      operation: 'INSERT',
      newState: { id: 11, p_tenant: 'other', p_id: 1 },
    });
    const composite = relation('children', ['p_tenant', 'p_id'], 'parents', ['tenant', 'id']);

    const ordered = orderChangesForUndo([parent, matching, mismatch], [composite]);
    // `matching` must be deleted before the parent; `mismatch` keeps base order.
    expect(ids(ordered)).toEqual(['matching', 'parent', 'mismatch']);
  });

  it('ignores relations whose tables have no changes in the set', () => {
    const change = makeChange({ id: 'solo', table: 'things' });
    const ordered = orderChangesForUndo(
      [change],
      [relation('other', ['thing_id'], 'things', ['id'])],
    );
    expect(ids(ordered)).toEqual(['solo']);
  });

  it('does not mutate the input array', () => {
    const parent = makeChange({
      id: 'parent',
      table: 'parents',
      operation: 'INSERT' as ChangeOperation,
      newState: { id: 1 },
    });
    const child = makeChange({
      id: 'child',
      table: 'children',
      operation: 'INSERT',
      newState: { id: 10, parent_id: 1 },
    });
    const input = [parent, child];
    orderChangesForUndo(input, [relation('children', ['parent_id'], 'parents', ['id'])]);
    expect(ids(input)).toEqual(['parent', 'child']);
  });
});
