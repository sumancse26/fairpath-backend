import { UnprocessableEntityException } from '@nestjs/common';
import type { LayoutCellDto } from '../dto/catalog.dto.js';

/** Cell types a customer can buy; the rest (aisle, door, ...) are structure. */
export const SELLABLE_CELL_TYPES = new Set([
  'SEAT',
  'BERTH',
  'DOUBLE_BERTH',
  'CABIN',
  'STANDING_ZONE',
  'DECK_AREA',
]);

function fail(message: string): never {
  throw new UnprocessableEntityException(`Invalid layout: ${message}`);
}

/**
 * Validates the cell grid and returns the template's total capacity.
 *
 * - `ref`s are unique and a `parent_ref` points at an earlier cell, so the
 *   parent tree can be created in order and can never contain a cycle.
 * - Two cells cannot occupy the same (parent, part, level, row, column).
 * - Sellable cells have a capacity and a label, and labels are unique within
 *   a part so customers and staff can tell seats apart.
 * - Capacity counts leaf sellable cells only: a CABIN that contains BERTHs
 *   sells through its berths, not twice.
 */
export function analyzeLayout(cells: LayoutCellDto[]): {
  totalCapacity: number;
} {
  const indexByRef = new Map<string, number>();
  const hasSellableChild = new Set<number>();
  const slots = new Set<string>();
  const labels = new Set<string>();

  cells.forEach((cell, i) => {
    const where = `cells[${i}]`;
    if (cell.ref !== undefined) {
      if (indexByRef.has(cell.ref)) {
        fail(`${where}: duplicate ref "${cell.ref}"`);
      }
      indexByRef.set(cell.ref, i);
    }

    let parentIndex: number | undefined;
    if (cell.parent_ref) {
      parentIndex = indexByRef.get(cell.parent_ref);
      if (parentIndex === undefined) {
        fail(
          `${where}: parent_ref "${cell.parent_ref}" must name an earlier cell`,
        );
      }
      if (cells[parentIndex]!.part_no !== cell.part_no) {
        fail(`${where}: a cell must be in the same part as its parent`);
      }
    }

    const slot = [
      parentIndex ?? 'root',
      cell.part_no,
      cell.level,
      cell.row_index,
      cell.col_index,
    ].join(':');
    if (slots.has(slot)) {
      fail(
        `${where}: position part ${cell.part_no}, level ${cell.level}, row ${cell.row_index}, column ${cell.col_index} is already used`,
      );
    }
    slots.add(slot);

    if (SELLABLE_CELL_TYPES.has(cell.cell_type_code)) {
      if (cell.capacity < 1) {
        fail(`${where}: a ${cell.cell_type_code} needs capacity of at least 1`);
      }
      if (!cell.label) {
        fail(`${where}: a ${cell.cell_type_code} needs a label`);
      }
      const labelKey = `${cell.part_no}:${cell.label.toLowerCase()}`;
      if (labels.has(labelKey)) {
        fail(
          `${where}: label "${cell.label}" is used twice in part ${cell.part_no}`,
        );
      }
      labels.add(labelKey);
      if (parentIndex !== undefined) {
        hasSellableChild.add(parentIndex);
      }
    }
  });

  let totalCapacity = 0;
  cells.forEach((cell, i) => {
    if (
      SELLABLE_CELL_TYPES.has(cell.cell_type_code) &&
      !hasSellableChild.has(i)
    ) {
      totalCapacity += cell.capacity;
    }
  });
  if (totalCapacity < 1) {
    fail('it has no sellable cells');
  }
  return { totalCapacity };
}
