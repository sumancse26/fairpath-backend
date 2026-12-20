import { ConflictException, Injectable } from '@nestjs/common';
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
  dateOut,
  toDate,
} from '../common/crew-access.service.js';
import { encryptField } from '../common/field-crypto.js';
import type { CreateDocumentDto, DocumentListQuery } from '../dto/crew.dto.js';

const SELECT = {
  id: true,
  tenantId: true,
  crewMemberId: true,
  docTypeId: true,
  numberEncrypted: true,
  issueDate: true,
  expiryDate: true,
  issuingAuthority: true,
  isVerified: true,
  verificationMetadata: true,
} satisfies Prisma.CrewDocumentSelect;

type Row = Prisma.CrewDocumentGetPayload<{ select: typeof SELECT }>;

export function toDocument(row: Row) {
  return {
    id: Number(row.id),
    tenant_id: Number(row.tenantId),
    crew_member_id: Number(row.crewMemberId),
    doc_type_id: Number(row.docTypeId),
    number_encrypted: row.numberEncrypted,
    issue_date: dateOut(row.issueDate),
    expiry_date: dateOut(row.expiryDate),
    issuing_authority: row.issuingAuthority,
    is_verified: row.isVerified,
    verification_metadata: row.verificationMetadata ?? {},
  };
}

@Injectable()
export class CrewDocumentsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly lookups: LookupResolver,
    private readonly crew: CrewAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    crewId: number,
    query: DocumentListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      CREW_READ,
      tenantHeader,
      false,
    );
    const member = await this.db.crewMember.findFirst({
      where: {
        id: BigInt(crewId),
        ...(tenantId !== undefined && { tenantId }),
      },
      select: { id: true },
    });
    if (!member) {
      await this.crew.crewOrThrow(tenantId ?? 0n, crewId);
    }
    const { page, limit } = query;
    const where: Prisma.CrewDocumentWhereInput = {
      crewMemberId: BigInt(crewId),
      ...(query.doc_type_id !== undefined && {
        docTypeId: BigInt(query.doc_type_id),
      }),
      ...(query.is_verified !== undefined && { isVerified: query.is_verified }),
    };
    const [rows, total] = await Promise.all([
      this.db.crewDocument.findMany({
        where,
        select: SELECT,
        orderBy: [{ expiryDate: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.crewDocument.count({ where }),
    ]);
    return paginated(rows.map(toDocument), total, page, limit);
  }

  /**
   * Records a statutory document. The number is encrypted before it is stored,
   * and the same document (type, issue and expiry date) is not recorded twice.
   * When it is marked verified, who verified it and when is stamped on it.
   */
  async create(
    user: AuthUser | undefined,
    crewId: number,
    dto: CreateDocumentDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CREW_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actor = this.access.requireUser(user);
    const member = await this.crew.crewOrThrow(tenantId, crewId);
    this.crew.assertNotTerminated(member.status);
    const docTypeId = await this.lookups.assertId(
      'CREW_DOC_TYPE',
      BigInt(dto.doc_type_id),
      'doc_type_id',
    );

    const metadata: Prisma.InputJsonObject = {
      ...(dto.verification_metadata as Prisma.InputJsonObject | undefined),
      ...(dto.is_verified && {
        verified_by: Number(actor.id),
        verified_at: new Date().toISOString(),
      }),
    };

    const row = await this.db.$transaction(async (tx) => {
      await this.crew.lock(tx, `crew-doc:${member.id}:${docTypeId}`);
      const issue = dto.issue_date ? toDate(dto.issue_date) : null;
      const expiry = toDate(dto.expiry_date);
      const dup = await tx.crewDocument.findFirst({
        where: {
          crewMemberId: member.id,
          docTypeId,
          issueDate: issue,
          expiryDate: expiry,
        },
        select: { id: true },
      });
      if (dup) {
        throw new ConflictException(
          `Document ${dup.id} with the same type and dates already exists`,
        );
      }
      const created = await tx.crewDocument.create({
        data: {
          tenantId,
          crewMemberId: member.id,
          docTypeId,
          numberEncrypted: dto.document_number
            ? encryptField(dto.document_number, this.crew.encryptionKey())
            : null,
          issueDate: issue,
          expiryDate: expiry,
          issuingAuthority: dto.issuing_authority ?? '',
          isVerified: dto.is_verified,
          verificationMetadata: metadata,
        },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId: actor.id,
        action: 'CREATE',
        entity: 'CREW_DOCUMENT',
        entityId: created.id,
        // The number stays out of the audit trail; the encrypted value is enough.
        diff: { after: toDocument(created) } as Prisma.InputJsonValue,
      });
      return created;
    });
    return toDocument(row);
  }
}
