import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  CREW_MANAGE,
  CREW_READ,
  CrewAccessService,
} from '../common/crew-access.service.js';
import { crewJobs } from '../common/crew-jobs.js';
import {
  ACTIVE_DUTY,
  CLOSED_TRIP,
  DEFAULT_MIN_REST_HOURS,
  LICENSE_ROLES,
  clampRestHours,
  leaveWindow,
  licenseProblem,
  overlaps,
  restConflict,
  tripWindow,
  type Window,
} from '../common/crew-rules.js';
import type {
  AssignCrewDto,
  ReplaceCrewDto,
  RosterListQuery,
} from '../dto/crew.dto.js';

type Tx = Prisma.TransactionClient;

const SELECT = {
  id: true,
  tenantId: true,
  tripId: true,
  crewMemberId: true,
  assignedBy: true,
  replacedById: true,
  crewRoleId: true,
  dutyStatusId: true,
  assignedAt: true,
  checkedInAt: true,
  confirmedAt: true,
  notes: true,
} satisfies Prisma.TripCrewSelect;

type Row = Prisma.TripCrewGetPayload<{ select: typeof SELECT }>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const num = (v: bigint | null) => (v === null ? null : Number(v));

export function toTripCrew(row: Row) {
  return {
    id: Number(row.id),
    tenant_id: Number(row.tenantId),
    trip_id: Number(row.tripId),
    crew_member_id: Number(row.crewMemberId),
    assigned_by: num(row.assignedBy),
    replaced_by_id: num(row.replacedById),
    crew_role_id: Number(row.crewRoleId),
    duty_status_id: Number(row.dutyStatusId),
    assigned_at: iso(row.assignedAt),
    checked_in_at: iso(row.checkedInAt),
    confirmed_at: iso(row.confirmedAt),
    notes: row.notes,
  };
}

interface TripInfo {
  id: bigint;
  productTypeId: bigint;
  serviceLineId: bigint;
  statusCode: string;
  window: Window;
}

@Injectable()
export class TripCrewService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly lookups: LookupResolver,
    private readonly crew: CrewAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    tripId: number,
    query: RosterListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      CREW_READ,
      tenantHeader,
      false,
    );
    const trip = await this.db.trip.findFirst({
      where: {
        id: BigInt(tripId),
        ...(tenantId !== undefined && { tenantId }),
      },
      select: { id: true },
    });
    if (!trip) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }
    const { page, limit } = query;
    const where: Prisma.TripCrewWhereInput = {
      tripId: trip.id,
      ...(query.duty_status_id !== undefined && {
        dutyStatusId: BigInt(query.duty_status_id),
      }),
      ...(query.crew_role_id !== undefined && {
        crewRoleId: BigInt(query.crew_role_id),
      }),
    };
    const [rows, total] = await Promise.all([
      this.db.tripCrew.findMany({
        where,
        select: SELECT,
        orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.tripCrew.count({ where }),
    ]);
    return paginated(rows.map(toTripCrew), total, page, limit);
  }

  /**
   * Puts a crew member on a trip in a role. The person must be active, hold the
   * role, have a driving licence valid until the trip ends (driving roles), no
   * approved leave and no other trip overlapping it or leaving less than the
   * tenant's minimum rest (`crew.min_rest_hours`, default 8). The role must
   * also have room under the crew requirement's maximum.
   */
  async assign(
    user: AuthUser | undefined,
    tripId: number,
    dto: AssignCrewDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CREW_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actor = this.access.requireUser(user);
    const roleId = await this.roleId(tenantId, dto.crew_role_id);

    const row = await this.db.$transaction(async (tx) => {
      await this.crew.lock(tx, `trip-crew:${tripId}`);
      await this.crew.lock(tx, `crew:${tenantId}:${dto.crew_member_id}`);
      const trip = await this.loadTrip(tx, tenantId, tripId, false);
      const created = await this.place(tx, {
        tenantId,
        trip,
        crewMemberId: BigInt(dto.crew_member_id),
        roleId,
        actorId: BigInt(actor.id),
        notes: dto.notes ?? null,
      });
      await this.record(
        tx,
        tenantId,
        trip.id,
        actor.id,
        null,
        created.crewMemberId,
        roleId,
      );
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: 'CREATE',
        entity: 'TRIP_CREW',
        entityId: created.id,
        diff: { after: toTripCrew(created) } as Prisma.InputJsonValue,
      });
      return created;
    });
    return toTripCrew(row);
  }

  /**
   * Swaps a crew member out (sick, absent). The substitute goes through the same
   * checks in the same role; the old assignment becomes REPLACED and points at
   * the new one through `replaced_by_id`. Returns the new assignment.
   */
  async replace(
    user: AuthUser | undefined,
    tripId: number,
    tripCrewId: number,
    dto: ReplaceCrewDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CREW_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actor = this.access.requireUser(user);

    const row = await this.db.$transaction(async (tx) => {
      await this.crew.lock(tx, `trip-crew:${tripId}`);
      const current = await tx.tripCrew.findFirst({
        where: { id: BigInt(tripCrewId), tripId: BigInt(tripId), tenantId },
        select: { ...SELECT, dutyStatus: { select: { code: true } } },
      });
      if (!current) {
        throw new NotFoundException(
          `Trip crew assignment ${tripCrewId} not found on trip ${tripId}`,
        );
      }
      if (
        !(ACTIVE_DUTY as readonly string[]).includes(current.dutyStatus.code)
      ) {
        throw new ConflictException(
          `Assignment ${tripCrewId} is ${current.dutyStatus.code} and cannot be replaced`,
        );
      }
      const newId = BigInt(dto.new_crew_member_id);
      if (newId === current.crewMemberId) {
        throw new UnprocessableEntityException(
          'The replacement must be a different crew member',
        );
      }
      // Both people's locks, in id order, so two swaps can never wait on each other.
      for (const id of [current.crewMemberId, newId].sort((a, b) =>
        a < b ? -1 : 1,
      )) {
        await this.crew.lock(tx, `crew:${tenantId}:${id}`);
      }
      const trip = await this.loadTrip(tx, tenantId, tripId, true);
      const note = dto.reason
        ? `Replaces crew member ${current.crewMemberId}: ${dto.reason}`
        : `Replaces crew member ${current.crewMemberId}`;
      const created = await this.place(tx, {
        tenantId,
        trip,
        crewMemberId: newId,
        roleId: current.crewRoleId,
        actorId: BigInt(actor.id),
        notes: note.slice(0, 500),
        ignoreTripCrewId: current.id,
      });
      await tx.tripCrew.update({
        where: { id: current.id },
        data: {
          dutyStatusId: await this.crew.requireId('DUTY_STATUS', 'REPLACED'),
          replacedById: created.id,
        },
      });
      await this.record(
        tx,
        tenantId,
        trip.id,
        actor.id,
        current.crewMemberId,
        created.crewMemberId,
        current.crewRoleId,
        dto.reason,
      );
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: 'UPDATE',
        entity: 'TRIP_CREW',
        entityId: current.id,
        diff: {
          before: { duty_status: current.dutyStatus.code },
          after: {
            duty_status: 'REPLACED',
            replaced_by_id: Number(created.id),
            reason: dto.reason ?? null,
          },
        },
      });
      return created;
    });
    return toTripCrew(row);
  }

  // ----------------------------------------------------------------- checks

  private async roleId(tenantId: bigint, id: number): Promise<bigint> {
    await this.crew.assertCrewRoles(tenantId, [BigInt(id)]);
    return BigInt(id);
  }

  /** The trip and its window; refuses trips whose roster can no longer change. */
  private async loadTrip(
    tx: Tx,
    tenantId: bigint,
    tripId: number,
    live: boolean,
  ): Promise<TripInfo> {
    const trip = await tx.trip.findFirst({
      where: { id: BigInt(tripId), tenantId },
      select: {
        id: true,
        productTypeId: true,
        serviceLineId: true,
        departureDate: true,
        status: { select: { code: true } },
        tripStops: { select: { scheduledArr: true, scheduledDep: true } },
      },
    });
    if (!trip) {
      throw new NotFoundException(`Trip ${tripId} not found`);
    }
    const code = trip.status.code;
    const blocked = live ? [...CLOSED_TRIP] : [...CLOSED_TRIP, 'DEPARTED'];
    if (blocked.includes(code)) {
      throw new UnprocessableEntityException(
        `The crew of a ${code} trip cannot be changed`,
      );
    }
    const window = tripWindow(trip.tripStops, trip.departureDate);
    if (!window) {
      throw new UnprocessableEntityException(
        'The trip has no schedule yet, so crew cannot be checked',
      );
    }
    if (window.to <= new Date()) {
      throw new UnprocessableEntityException('The trip has already ended');
    }
    return {
      id: trip.id,
      productTypeId: trip.productTypeId,
      serviceLineId: trip.serviceLineId,
      statusCode: code,
      window,
    };
  }

  /** Runs every rule for putting `crewMemberId` on `trip` in `roleId`, then writes the assignment. */
  private async place(
    tx: Tx,
    p: {
      tenantId: bigint;
      trip: TripInfo;
      crewMemberId: bigint;
      roleId: bigint;
      actorId: bigint;
      notes: string | null;
      ignoreTripCrewId?: bigint;
    },
  ): Promise<Row> {
    const { tenantId, trip, crewMemberId, roleId } = p;
    const member = await this.crew.crewOrThrow(tenantId, crewMemberId, tx);
    const who = `Crew member ${crewMemberId}`;
    if (member.status.code !== 'ACTIVE') {
      throw new UnprocessableEntityException(
        `${who} is ${member.status.code} and cannot be assigned`,
      );
    }
    if (!member.crewMemberRoles.some((r) => r.crewRoleId === roleId)) {
      throw new UnprocessableEntityException(
        `${who} is not registered for crew role ${roleId}`,
      );
    }
    const role = await tx.lookupDtl.findUniqueOrThrow({
      where: { id: roleId },
      select: { code: true, productTypeId: true },
    });
    if (
      role.productTypeId !== null &&
      role.productTypeId !== trip.productTypeId
    ) {
      throw new UnprocessableEntityException(
        `Crew role ${role.code} does not apply to this trip's product type`,
      );
    }

    // Not already on this trip.
    const onTrip = await tx.tripCrew.findFirst({
      where: {
        tripId: trip.id,
        crewMemberId,
        dutyStatus: { code: { in: [...ACTIVE_DUTY] } },
        ...(p.ignoreTripCrewId !== undefined && {
          id: { not: p.ignoreTripCrewId },
        }),
      },
      select: { id: true },
    });
    if (onTrip) {
      throw new ConflictException(
        `${who} is already on this trip (assignment ${onTrip.id})`,
      );
    }

    // Room under the crew requirement for the role.
    const requirement = await this.requirement(tx, tenantId, trip, roleId);
    if (requirement) {
      const filled = await tx.tripCrew.count({
        where: {
          tripId: trip.id,
          crewRoleId: roleId,
          dutyStatus: { code: { in: [...ACTIVE_DUTY] } },
          ...(p.ignoreTripCrewId !== undefined && {
            id: { not: p.ignoreTripCrewId },
          }),
        },
      });
      if (filled >= requirement) {
        throw new ConflictException(
          `This trip already has the maximum ${requirement} ${role.code}`,
        );
      }
    }

    if (LICENSE_ROLES.has(role.code)) {
      const licences = await tx.crewDocument.findMany({
        where: { crewMemberId, docType: { code: 'DRIVING_LICENSE' } },
        select: { expiryDate: true },
      });
      const problem = licenseProblem(licences, trip.window.to);
      if (problem) {
        throw new UnprocessableEntityException(`${who} ${problem}`);
      }
    }

    // Approved leave.
    const leaves = await tx.crewLeave.findMany({
      where: {
        crewMemberId,
        status: { code: 'APPROVED' },
        startDate: { lte: new Date(trip.window.to.getTime() + 86_400_000) },
        endDate: { gte: new Date(trip.window.from.getTime() - 86_400_000) },
      },
      select: { id: true, startDate: true, endDate: true },
    });
    const onLeave = leaves.find(
      (l) =>
        l.startDate &&
        l.endDate &&
        overlaps(leaveWindow(l.startDate, l.endDate), trip.window),
    );
    if (onLeave) {
      throw new ConflictException(
        `${who} is on approved leave ${onLeave.id} during this trip`,
      );
    }

    // Other trips and rest.
    const minRest = await this.minRestHours(tx, tenantId);
    const jobs = await crewJobs(
      tx,
      tenantId,
      crewMemberId,
      trip.window,
      Math.ceil(minRest / 24) + 3,
      trip.id,
    );
    for (const job of jobs) {
      const clash = restConflict(job.window, trip.window, minRest);
      if (clash === 'OVERLAP') {
        throw new ConflictException(
          `${who} is already on trip ${job.tripCode} at that time`,
        );
      }
      if (clash === 'REST') {
        throw new ConflictException(
          `${who} would have less than ${minRest} hours of rest next to trip ${job.tripCode}`,
        );
      }
    }

    return tx.tripCrew.create({
      data: {
        tenantId,
        tripId: trip.id,
        crewMemberId,
        assignedBy: p.actorId,
        crewRoleId: roleId,
        dutyStatusId: await this.crew.requireId('DUTY_STATUS', 'ASSIGNED'),
        assignedAt: new Date(),
        notes: p.notes,
      },
      select: SELECT,
    });
  }

  /** `max_count` for the role: the service line's own requirement, else the product type's. Null when none is set. */
  private async requirement(
    tx: Tx,
    tenantId: bigint,
    trip: TripInfo,
    roleId: bigint,
  ): Promise<number | null> {
    const rows = await tx.crewRequirement.findMany({
      where: {
        tenantId,
        productTypeId: trip.productTypeId,
        crewRoleId: roleId,
        offeringId: null,
        OR: [{ serviceLineId: trip.serviceLineId }, { serviceLineId: null }],
      },
      select: { serviceLineId: true, maxCount: true },
    });
    const own = rows.find((r) => r.serviceLineId !== null) ?? rows[0];
    return own ? own.maxCount : null;
  }

  private async minRestHours(tx: Tx, tenantId: bigint): Promise<number> {
    const row = await tx.tenantSetting.findFirst({
      where: {
        tenantId,
        key: 'crew.min_rest_hours',
        scopeType: { code: 'TENANT' },
      },
      select: { value: true },
    });
    const n = Number(row?.value);
    return Number.isFinite(n) && n >= 0
      ? clampRestHours(n)
      : DEFAULT_MIN_REST_HOURS;
  }

  /** Writes the trip change log entry the trip's history page shows. */
  private async record(
    tx: Tx,
    tenantId: bigint,
    tripId: bigint,
    actorId: string | number,
    oldCrewId: bigint | null,
    newCrewId: bigint,
    roleId: bigint,
    reason?: string,
  ): Promise<void> {
    await tx.tripChange.create({
      data: {
        tenantId,
        tripId,
        actorId: BigInt(actorId),
        changeTypeId: await this.lookups.idOf(
          'TRIP_CHANGE_TYPE',
          'CREW_CHANGE',
          'change type',
        ),
        oldValue:
          oldCrewId === null
            ? null
            : `crew_member ${oldCrewId} (role ${roleId})`,
        newValue: `crew_member ${newCrewId} (role ${roleId})${reason ? `: ${reason}` : ''}`,
      },
    });
  }
}
