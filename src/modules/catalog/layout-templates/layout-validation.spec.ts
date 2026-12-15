import { describe, expect, it } from 'vitest';
import { UnprocessableEntityException } from '@nestjs/common';
import { createLayoutSchema } from '../dto/catalog.dto.js';
import { analyzeLayout } from './layout-validation.js';

const cells = (list: Array<Record<string, unknown>>) =>
  createLayoutSchema.parse({
    template: { product_type_id: 1, offering_id: 1, name: 'T' },
    cells: list.map((c) => ({
      cell_type_code: 'SEAT',
      unit_type_code: 'SEAT_STANDARD',
      position_code: 'WINDOW',
      row_index: 0,
      col_index: 0,
      ...c,
    })),
  }).cells;

describe('analyzeLayout', () => {
  it('sums the capacity of sellable cells and ignores structure', () => {
    const result = analyzeLayout(
      cells([
        { label: 'A1', col_index: 0 },
        { label: 'A2', col_index: 1 },
        { cell_type_code: 'AISLE', col_index: 2, capacity: 0 },
        { cell_type_code: 'DRIVER', col_index: 3, capacity: 0 },
      ]),
    );
    expect(result.totalCapacity).toBe(2);
  });

  it('counts only the berths of a cabin, not the cabin as well', () => {
    const result = analyzeLayout(
      cells([
        { ref: 'c1', cell_type_code: 'CABIN', label: 'C1', capacity: 2 },
        {
          parent_ref: 'c1',
          cell_type_code: 'BERTH',
          label: 'C1-L',
          capacity: 1,
        },
        {
          parent_ref: 'c1',
          cell_type_code: 'BERTH',
          label: 'C1-U',
          capacity: 1,
          level: 2,
        },
      ]),
    );
    expect(result.totalCapacity).toBe(2);
  });

  it('allows the same row/column on different levels', () => {
    expect(() =>
      analyzeLayout(
        cells([
          { label: 'L1', level: 1 },
          { label: 'U1', level: 2 },
        ]),
      ),
    ).not.toThrow();
  });

  it.each([
    ['two cells in one slot', [{ label: 'A' }, { label: 'B' }]],
    [
      'a duplicate seat label in one part',
      [
        { label: 'A1', col_index: 0 },
        { label: 'a1', col_index: 1 },
      ],
    ],
    ['a sellable cell without a label', [{ label: '' }]],
    ['a sellable cell without capacity', [{ label: 'A', capacity: 0 }]],
    ['a parent_ref to an unknown cell', [{ label: 'A', parent_ref: 'nope' }]],
    [
      'a parent_ref to a later cell',
      [
        { label: 'A', parent_ref: 'b' },
        { ref: 'b', label: 'B', col_index: 1 },
      ],
    ],
    [
      'duplicate refs',
      [
        { ref: 'x', label: 'A' },
        { ref: 'x', label: 'B', col_index: 1 },
      ],
    ],
    [
      'a layout with nothing to sell',
      [{ cell_type_code: 'AISLE', capacity: 0 }],
    ],
  ])('rejects %s', (_name, list) => {
    expect(() => analyzeLayout(cells(list))).toThrow(
      UnprocessableEntityException,
    );
  });
});
