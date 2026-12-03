/**
 * A foreign-key relationship between two tables, with the column pairs of
 * the constraint (composite FKs list every column in `ORDINAL_POSITION`
 * order on both sides).
 */
export interface FkRelation {
  /** Schema of the table holding the `FOREIGN KEY`. */
  childSchema: string;
  /** Table holding the `FOREIGN KEY`. */
  childTable: string;
  /** FK columns, in constraint ordinal order. */
  childColumns: readonly string[];
  /** Schema of the referenced (`REFERENCES`) table. */
  parentSchema: string;
  /** Referenced table. */
  parentTable: string;
  /** Referenced columns, aligned with `childColumns`. */
  parentColumns: readonly string[];
}
