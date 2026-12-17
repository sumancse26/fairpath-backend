import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import type { CustomerPrincipal } from '../../customers-integration/customer-auth/customer-auth.constants.js';
import { OperationsAccessService } from '../common/operations-access.service.js';
import type { SeatmapQuery } from '../dto/operations.dto.js';
import { UNIT_SELECT, toTrip, toUnit } from '../trips/trip-shared.js';
import { TripSupportService } from '../trips/trip-support.service.js';

@Injectable()
export class SeatmapService {
  constructor(
    private readonly db: DatabaseService,
    private readonly ops: OperationsAccessService,
    private readonly support: TripSupportService,
  ) {}

  /**
   * Seat map of one trip. Customers see only the pools of their channel;
   * staff see every pool, or one with `pool_id`. Expired holds and due
   * RELEASE_ON_TIME quotas are settled first.
   */
  async seatmap(
    user: AuthUser | CustomerPrincipal | undefined,
    id: number,
    query: SeatmapQuery,
    tenantHeader?: string,
  ) {
    const caller = await this.ops.resolveCaller(
      user,
      'trip.read',
      tenantHeader,
      false,
    );
    const trip = await this.support.findTrip(BigInt(id), caller.tenantId, true);
    await this.support.settleTrips([trip]);

    const poolFilter = await this.support.poolFilter(caller, query.pool_id);
    const units = await this.db.tripUnit.findMany({
      where: { tripId: trip.id, ...poolFilter },
      select: UNIT_SELECT,
      orderBy: { id: 'asc' },
    });
    return { trip: toTrip(trip), units: units.map(toUnit) };
  }
}
