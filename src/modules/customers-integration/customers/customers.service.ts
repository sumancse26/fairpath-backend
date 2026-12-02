import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import type { CustomerPrincipal } from '../customer-auth/customer-auth.constants.js';
import { LookupResolver } from '../common/lookup-resolver.service.js';
import type {
  CreateSavedTravelerDto,
  PageQuery,
  UpdateProfileDto,
} from '../dto/customer.dto.js';

export const MAX_SAVED_TRAVELERS = 50;

const SAVED_TRAVELER_SELECT = {
  id: true,
  tenantId: true,
  profileId: true,
  name: true,
  dateOfBirth: true,
  gender: { select: { code: true } },
  nationality: { select: { code: true } },
  travelerType: { select: { code: true } },
} as const;

type SavedTravelerRow = {
  id: bigint;
  tenantId: bigint;
  profileId: bigint;
  name: string;
  dateOfBirth: Date | null;
  gender: { code: string };
  nationality: { code: string };
  travelerType: { code: string };
};

/** Everything here is scoped to the profile in the token: one customer, one tenant. */
@Injectable()
export class CustomersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
  ) {}

  async getProfile(customer: CustomerPrincipal) {
    const profile = await this.db.customerProfile.findFirst({
      where: { id: customer.profileId, tenantId: customer.tenantId },
    });
    if (!profile) {
      throw new NotFoundException('Customer profile not found');
    }
    return this.toProfile(profile);
  }

  async updateProfile(customer: CustomerPrincipal, dto: UpdateProfileDto) {
    await this.getProfile(customer);
    const profile = await this.db.customerProfile.update({
      where: { id: customer.profileId },
      data: {
        ...(dto.display_name !== undefined && { displayName: dto.display_name }),
        ...(dto.consent_marketing !== undefined && {
          consentMarketing: dto.consent_marketing,
        }),
        ...(dto.consent_data_share !== undefined && {
          consentDataShare: dto.consent_data_share,
        }),
      },
    });
    return this.toProfile(profile);
  }

  async listSavedTravelers(customer: CustomerPrincipal, query: PageQuery) {
    const { page, limit } = query;
    const where = {
      profileId: customer.profileId,
      tenantId: customer.tenantId,
    };
    const [total, rows] = await Promise.all([
      this.db.savedTraveler.count({ where }),
      this.db.savedTraveler.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: this.parseSort(query.sort),
        select: SAVED_TRAVELER_SELECT,
      }),
    ]);

    return {
      data: rows.map((row) => this.toSavedTraveler(row)),
      meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
    };
  }

  async createSavedTraveler(
    customer: CustomerPrincipal,
    dto: CreateSavedTravelerDto,
  ) {
    // Saved travelers are a convenience list; an unbounded one is a storage abuse vector.
    const saved = await this.db.savedTraveler.count({
      where: { profileId: customer.profileId, tenantId: customer.tenantId },
    });
    if (saved >= MAX_SAVED_TRAVELERS) {
      throw new UnprocessableEntityException(
        `You can save at most ${MAX_SAVED_TRAVELERS} travelers`,
      );
    }

    const [genderId, nationalityId, travelerTypeId] = await Promise.all([
      this.lookups.idOf('GENDER', dto.gender, 'gender'),
      this.lookups.idOf('COUNTRY', dto.nationality, 'nationality'),
      this.lookups.idOf('TRAVELER_TYPE', dto.traveler_type, 'traveler_type'),
    ]);

    const row = await this.db.savedTraveler.create({
      data: {
        tenantId: customer.tenantId,
        profileId: customer.profileId,
        name: dto.name,
        genderId,
        nationalityId,
        travelerTypeId,
        dateOfBirth: dto.date_of_birth
          ? new Date(`${dto.date_of_birth}T00:00:00Z`)
          : null,
      },
      select: SAVED_TRAVELER_SELECT,
    });
    return this.toSavedTraveler(row);
  }

  private toProfile(profile: {
    id: bigint;
    tenantId: bigint;
    identityId: bigint;
    displayName: string;
    consentMarketing: boolean;
    consentDataShare: boolean;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: Number(profile.id),
      tenant_id: Number(profile.tenantId),
      identity_id: Number(profile.identityId),
      display_name: profile.displayName,
      consent_marketing: profile.consentMarketing,
      consent_data_share: profile.consentDataShare,
      created_at: profile.createdAt.toISOString(),
      updated_at: profile.updatedAt.toISOString(),
    };
  }

  private toSavedTraveler(row: SavedTravelerRow) {
    return {
      id: Number(row.id),
      tenant_id: Number(row.tenantId),
      profile_id: Number(row.profileId),
      name: row.name,
      gender: row.gender.code,
      date_of_birth: row.dateOfBirth?.toISOString().slice(0, 10) ?? null,
      nationality: row.nationality.code,
      traveler_type: row.travelerType.code,
    };
  }

  private parseSort(sort?: string) {
    const [field, dir] = sort?.split(':') ?? [];
    const direction = dir?.toLowerCase() === 'asc' ? 'asc' : 'desc';
    return field?.toLowerCase() === 'name'
      ? ({ name: direction } as const)
      : ({ id: direction } as const);
  }
}
