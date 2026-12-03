import { isDeepStrictEqual } from 'node:util';

import type { Change, RowImage } from '../models/Change';
import type { FkRelation } from '../models/FkRelation';
import { compensatingActionFor } from './preview';

function tableKey(schema: string, table: string): string {
  return `${schema}.${table}`;
}

/**
 * Whether the child row image references the parent row image through the
 * constraint's column pairs (all pairs must match; missing values do not).
 */
function references(
  childState: RowImage | null,
  childColumns: readonly string[],
  parentState: RowImage | null,
  parentColumns: readonly string[],
): boolean {
  if (childState === null || parentState === null) return false;
  if (childColumns.length === 0 || childColumns.length !== parentColumns.length) return false;
  for (let i = 0; i < childColumns.length; i += 1) {
    const childValue = childState[childColumns[i]!];
    const parentValue = parentState[parentColumns[i]!];
    if (childValue === undefined || parentValue === undefined) return false;
    if (!isDeepStrictEqual(childValue, parentValue)) return false;
  }
  return true;
}

/**
 * Topological pass over `base` (Kahn's algorithm): repeatedly emit the
 * earliest change (in base order) whose dependencies are all emitted.
 * When a cycle blocks every remaining change, the earliest remaining
 * change is emitted anyway so ordering always falls back to `base`.
 */
function kahn(base: readonly Change[], deps: readonly Set<number>[]): Change[] {
  const remaining = new Set<number>();
  for (let i = 0; i < base.length; i += 1) remaining.add(i);

  const ordered: Change[] = [];
  while (remaining.size > 0) {
    let picked = -1;
    for (const i of remaining) {
      let ready = true;
      for (const dep of deps[i]!) {
        if (remaining.has(dep)) {
          ready = false;
          break;
        }
      }
      if (ready) {
        picked = i;
        break;
      }
    }
    if (picked === -1) {
      // Cycle: fall back to base order for the next change.
      for (const i of remaining) {
        if (picked === -1 || i < picked) picked = i;
      }
    }
    ordered.push(base[picked]!);
    remaining.delete(picked);
  }
  return ordered;
}

/**
 * Order changes for undo so foreign keys are never violated mid-batch.
 *
 * `changes` must already be in base undo order — newest first, as
 * `HistoryRepository.find` returns. The result preserves that order except
 * where an FK dependency between two changed rows demands otherwise:
 *
 * - both compensations are `DELETE` (undoing INSERTs): the child row is
 *   deleted before the parent row;
 * - both compensations are `INSERT` (undoing DELETEs): the parent row is
 *   restored before the child row;
 * - `UPDATE` compensations and mixed pairs impose no constraint.
 *
 * Edges are row-level: a pair only constrains the order when the child's
 * FK value (in the state the compensation acts on) actually references the
 * parent's key — required for self-referencing tables, where table-level
 * edges would cycle. Cycles that do occur fall back to base order.
 */
export function orderChangesForUndo(
  changes: readonly Change[],
  relations: readonly FkRelation[],
): Change[] {
  const base = [...changes];
  if (base.length <= 1 || relations.length === 0) return base;

  const byTable = new Map<string, number[]>();
  base.forEach((change, index) => {
    const key = tableKey(change.schema, change.table);
    const list = byTable.get(key);
    if (list === undefined) byTable.set(key, [index]);
    else list.push(index);
  });

  const deps: Set<number>[] = base.map(() => new Set<number>());

  for (const relation of relations) {
    const childIndexes = byTable.get(tableKey(relation.childSchema, relation.childTable)) ?? [];
    const parentIndexes = byTable.get(tableKey(relation.parentSchema, relation.parentTable)) ?? [];
    if (childIndexes.length === 0 || parentIndexes.length === 0) continue;

    for (const childIndex of childIndexes) {
      for (const parentIndex of parentIndexes) {
        if (childIndex === parentIndex) continue;
        const child = base[childIndex]!;
        const parent = base[parentIndex]!;
        const childAction = compensatingActionFor(child.operation);
        const parentAction = compensatingActionFor(parent.operation);

        if (childAction === 'DELETE' && parentAction === 'DELETE') {
          // Undoing INSERTs: delete the referencing row first.
          if (
            references(
              child.newState,
              relation.childColumns,
              parent.newState,
              relation.parentColumns,
            )
          ) {
            deps[parentIndex]!.add(childIndex);
          }
        } else if (childAction === 'INSERT' && parentAction === 'INSERT') {
          // Undoing DELETEs: restore the referenced row first.
          if (
            references(
              child.previousState,
              relation.childColumns,
              parent.previousState,
              relation.parentColumns,
            )
          ) {
            deps[childIndex]!.add(parentIndex);
          }
        }
        // UPDATE compensations and mixed pairs impose no ordering constraint.
      }
    }
  }

  return kahn(base, deps);
}
