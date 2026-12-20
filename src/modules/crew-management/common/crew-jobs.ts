import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import {
  CLOSED_TRIP,
  WORKED_DUTY,
  tripWindow,
  type Window,
} from './crew-rules.js';

type Db = Prisma.TransactionClient | DatabaseService;

const DAY_MS = 86_400_000;

export interface CrewJob {
  tripCrewId: bigint;
  tripId: bigint;
  tripCode: string;
  dutyCode: string;
  window: Window;
}

/**
 * Trips a person is on the roster of (assigned, confirmed, checked in or
 * completed) whose window may touch `around`, widened by `marginDays`. Open
 * trips are always included, so a long trip is never missed. Cancelled trips
 * and replaced or no-show rows do not count.
 */
export async function crewJobs(
  db: Db,
  tenantId: bigint,
  crewMemberId: bigint,
  around: Window,
  marginDays: number,
  excludeTripId?: bigint,
): Promise<CrewJob[]> {
  const lo = new Date(around.from.getTime() - marginDays * DAY_MS);
  const hi = new Date(around.to.getTime() + marginDays * DAY_MS);
  const rows = await db.tripCrew.findMany({
    where: {
      tenantId,
      crewMemberId,
      dutyStatus: { code: { in: [...WORKED_DUTY] } },
      trip: {
        ...(excludeTripId !== undefined && { id: { not: excludeTripId } }),
        status: { code: { not: 'CANCELLED' } },
        OR: [
          { departureDate: null },
          { departureDate: { gte: lo, lte: hi } },
          { status: { code: { notIn: [...CLOSED_TRIP] } } },
        ],
      },
    },
    select: {
      id: true,
      tripId: true,
      dutyStatus: { select: { code: true } },
      trip: {
        select: {
          tripCode: true,
          departureDate: true,
          tripStops: { select: { scheduledArr: true, scheduledDep: true } },
        },
      },
    },
  });
  return rows.flatMap((r) => {
    const window = tripWindow(r.trip.tripStops, r.trip.departureDate);
    return window
      ? [
          {
            tripCrewId: r.id,
            tripId: r.tripId,
            tripCode: r.trip.tripCode,
            dutyCode: r.dutyStatus.code,
            window,
          },
        ]
      : [];
  });
}
