import { describe, expect, it } from 'vitest';
import { UnprocessableEntityException } from '@nestjs/common';
import { createLayoutSchema } from '../dto/catalog.dto.js';
import { analyzeLayout, type LayoutCellCheck } from './layout-validation.js';

const cell = (over: Partial<LayoutCellCheck> = {}): LayoutCellCheck => ({
  row_index: 0,
  col_index: 0,
  cell_type_code: 'SEAT',
  label: 'A1',
  capacity: 1,
  ...over,
});

describe('analyzeLayout', () => {
  it('sums the capacity of sellable cells and ignores structure', () => {
    const result = analyzeLayout([
      cell({ label: 'A1', col_index: 0 }),
      cell({ label: 'A2', col_index: 1 }),
      cell({ cell_type_code: 'AISLE', col_index: 2, label: '', capacity: 0 }),
      cell({ cell_type_code: 'DRIVER', col_index: 3, label: '', capacity: 0 }),
    ]);
    expect(result.totalCapacity).toBe(2);
  });

  it('sums capacity across a multi-seat cell', () => {
    const result = analyzeLayout([
      cell({ cell_type_code: 'CABIN', label: 'C1', capacity: 2 }),
    ]);
    expect(result.totalCapacity).toBe(2);
  });

  it('allows the same row/column on different rows of the grid', () => {
    expect(() =>
      analyzeLayout([
        cell({ row_index: 0, col_index: 0, label: 'A1' }),
        cell({ row_index: 1, col_index: 0, label: 'B1' }),
      ]),
    ).not.toThrow();
  });

  it.each([
    [
      'two cells in one slot',
      [cell({ label: 'A' }), cell({ label: 'B' })],
    ],
    [
      'a duplicate seat label',
      [
        cell({ label: 'A1', col_index: 0 }),
        cell({ label: 'a1', col_index: 1 }),
      ],
    ],
    ['a sellable cell without a label', [cell({ label: '' })]],
    ['a sellable cell without capacity', [cell({ capacity: 0 })]],
    [
      'a layout with nothing to sell',
      [cell({ cell_type_code: 'AISLE', capacity: 0, label: '' })],
    ],
  ])('rejects %s', (_name, list) => {
    expect(() => analyzeLayout(list)).toThrow(UnprocessableEntityException);
  });
});

describe('createLayoutSchema', () => {
  const body = (cells: unknown[]) => ({
    template: { product_type_id: 1, offering_id: 2, name: 'AC Sleeper' },
    cells,
  });

  it('accepts the id-based cell payload and applies defaults', () => {
    const parsed = createLayoutSchema.parse(
      body([
        {
          row_index: 0,
          col_index: 0,
          cell_type_id: 11,
          unit_type_id: 21,
          position_id: 31,
        },
      ]),
    );
    expect(parsed.cells[0]).toEqual({
      row_index: 0,
      col_index: 0,
      cell_type_id: 11,
      unit_type_id: 21,
      position_id: 31,
      label: '',
      capacity: 1,
    });
  });

  it('rejects code-based cells', () => {
    expect(() =>
      createLayoutSchema.parse(
        body([
          {
            row_index: 0,
            col_index: 0,
            cell_type_code: 'SEAT',
            unit_type_code: 'SEAT_STANDARD',
            position_code: 'WINDOW',
          },
        ]),
      ),
    ).toThrow();
  });
});
