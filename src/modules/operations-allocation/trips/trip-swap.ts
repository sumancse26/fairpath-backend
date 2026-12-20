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
 * 1. Occupied old units go first, so a free seat can never take the place an
 *    occupied one needs. Each takes the new unit with the same label when it
 *    has room for what is already held or sold on it.
 * 2. An occupied old unit still unmatched takes a free new unit of the same
 *    unit type with enough room, preferring one whose label no old unit
 *    already uses (so labels stay unique on the trip).
 * 3. If an occupied unit still has nowhere to go, the swap is refused (409)
 *    listing the labels, so no customer silently loses a seat.
 * 4. Free old units then keep the new unit with their label, if still unused.
 * Free, unmatched old units are removed (or blocked when history refers to
 * them), and free new units are created.
 */
export function planSwap(
  oldUnits: SwapOldUnit[],
  drafts: UnitDraft[],
): SwapPlan {
  const byLabel = new Map(drafts.map((d, i) => [d.label.toLowerCase(), i]));
  const oldLabels = new Set(oldUnits.map((u) => u.label.toLowerCase()));
  const used = new Set<number>();
  const keep: SwapPlan['keep'] = [];
  const occupied = oldUnits.filter((u) => u.occupied > 0);
  const free = oldUnits.filter((u) => u.occupied <= 0);

  const takeByLabel = (unit: SwapOldUnit): boolean => {
    const i = byLabel.get(unit.label.toLowerCase());
    if (i === undefined || used.has(i) || drafts[i]!.capacity < unit.occupied) {
      return false;
    }
    used.add(i);
    keep.push({ oldId: unit.id, draft: drafts[i]! });
    return true;
  };

  const unplaced = occupied.filter((u) => !takeByLabel(u));
  const stranded: string[] = [];
  for (const unit of unplaced) {
    const fits = (d: UnitDraft, idx: number) =>
      !used.has(idx) &&
      d.unitTypeId === unit.unitTypeId &&
      d.capacity >= unit.occupied;
    let i = drafts.findIndex(
      (d, idx) => fits(d, idx) && !oldLabels.has(d.label.toLowerCase()),
    );
    if (i === -1) {
      i = drafts.findIndex(fits);
    }
    if (i === -1) {
      stranded.push(unit.label);
    } else {
      used.add(i);
      keep.push({ oldId: unit.id, draft: drafts[i]! });
    }
  }
  if (stranded.length > 0) {
    throw new ConflictException(
      `The new vehicle has no matching seat for: ${stranded.join(', ')}`,
    );
  }

  const remove: bigint[] = [];
  const block: bigint[] = [];
  for (const unit of free) {
    if (takeByLabel(unit)) {
      continue;
    }
    if (unit.referenced) {
      block.push(unit.id);
    } else {
      remove.push(unit.id);
    }
  }
  const create = drafts.filter((_, i) => !used.has(i));
  return { keep, create, remove, block };
}
