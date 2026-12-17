import { ConflictException } from '@nestjs/common';
import type { UnitDraft } from './trip-generation.js';

export interface SwapOldUnit {
  id: bigint;
  label: string;
  unitTypeId: bigint;
  /** Seats currently held or sold on the unit. */
  occupied: number;
  /** True when holds, bookings, spans or allocation events point at the unit. */
  referenced: boolean;
}

export interface SwapPlan {
  /** Old units kept, with the draft whose label and types they take. */
  keep: { oldId: bigint; draft: UnitDraft }[];
  /** Drafts with no old unit: new units. */
  create: UnitDraft[];
  /** Old units nothing maps to and nothing references: removed. */
  remove: bigint[];
  /** Old units nothing maps to but that history references: blocked. */
  block: bigint[];
}

/**
 * Best-effort seat preservation for an emergency vehicle swap.
 *
 * 1. Every old unit takes the new unit with the same label when the new one
 *    has room for what is already held or sold on it.
 * 2. An occupied old unit still unmatched takes a free new unit of the same
 *    unit type with enough room.
 * 3. If an occupied unit still has nowhere to go, the swap is refused (409)
 *    listing the labels, so no customer silently loses a seat.
 * Free, unmatched old units are removed (or blocked when history refers to
 * them), and free new units are created.
 */
export function planSwap(
  oldUnits: SwapOldUnit[],
  drafts: UnitDraft[],
): SwapPlan {
  const byLabel = new Map(drafts.map((d, i) => [d.label.toLowerCase(), i]));
  const used = new Set<number>();
  const keep: SwapPlan['keep'] = [];
  const leftover: SwapOldUnit[] = [];

  for (const unit of oldUnits) {
    const i = byLabel.get(unit.label.toLowerCase());
    const draft = i === undefined ? undefined : drafts[i]!;
    if (
      draft &&
      i !== undefined &&
      !used.has(i) &&
      draft.capacity >= unit.occupied
    ) {
      used.add(i);
      keep.push({ oldId: unit.id, draft });
    } else {
      leftover.push(unit);
    }
  }

  const stranded: string[] = [];
  const remove: bigint[] = [];
  const block: bigint[] = [];
  for (const unit of leftover) {
    if (unit.occupied > 0) {
      const i = drafts.findIndex(
        (d, idx) =>
          !used.has(idx) &&
          d.unitTypeId === unit.unitTypeId &&
          d.capacity >= unit.occupied,
      );
      if (i === -1) {
        stranded.push(unit.label);
      } else {
        used.add(i);
        keep.push({ oldId: unit.id, draft: drafts[i]! });
      }
    } else if (unit.referenced) {
      block.push(unit.id);
    } else {
      remove.push(unit.id);
    }
  }

  if (stranded.length > 0) {
    throw new ConflictException(
      `The new vehicle has no matching seat for: ${stranded.join(', ')}`,
    );
  }
  const create = drafts.filter((_, i) => !used.has(i));
  return { keep, create, remove, block };
}
