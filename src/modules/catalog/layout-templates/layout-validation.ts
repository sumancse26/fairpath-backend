import { UnprocessableEntityException } from '@nestjs/common';

/** Cell types a customer can buy; the rest (aisle, door, ...) are structure. */
export const SELLABLE_CELL_TYPES = new Set([
  'SEAT',
  'BERTH',
  'DOUBLE_BERTH',
  'CABIN',
  'STANDING_ZONE',
  'DECK_AREA',
]);

/** A cell with its cell type already resolved to a code. */
export interface LayoutCellCheck {
  row_index: number;
  col_index: number;
  cell_type_code: string;
  label: string;
  capacity: number;
}

function fail(message: string): never {
  throw new UnprocessableEntityException(`Invalid layout: ${message}`);
}

/**
 * Validates the cell grid and returns the template's total capacity.
 *
 * - Two cells cannot occupy the same row and column.
 * - Sellable cells have a capacity and a label, and labels are unique so
 *   customers and staff can tell seats apart.
 * - Capacity is the sum of sellable cells.
 */
export function analyzeLayout(cells: LayoutCellCheck[]): {
  totalCapacity: number;
} {
  const slots = new Set<string>();
  const labels = new Set<string>();
  let totalCapacity = 0;

  cells.forEach((cell, i) => {
    const where = `cells[${i}]`;

    const slot = `${cell.row_index}:${cell.col_index}`;
    if (slots.has(slot)) {
      fail(
        `${where}: row ${cell.row_index}, column ${cell.col_index} is already used`,
      );
    }
    slots.add(slot);

    if (!SELLABLE_CELL_TYPES.has(cell.cell_type_code)) {
      return;
    }
    if (cell.capacity < 1) {
      fail(`${where}: a ${cell.cell_type_code} needs capacity of at least 1`);
    }
    if (!cell.label) {
      fail(`${where}: a ${cell.cell_type_code} needs a label`);
    }
    const labelKey = cell.label.toLowerCase();
    if (labels.has(labelKey)) {
      fail(`${where}: label "${cell.label}" is used twice`);
    }
    labels.add(labelKey);
    totalCapacity += cell.capacity;
  });

  if (totalCapacity < 1) {
    fail('it has no sellable cells');
  }
  return { totalCapacity };
}
