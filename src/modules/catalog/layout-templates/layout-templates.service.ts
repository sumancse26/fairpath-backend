import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { LookupResolver } from '../../customers-integration/common/lookup-resolver.service.js';
import { TenantAccessService } from '../../customers-integration/common/tenant-access.service.js';
import { paginated, parseSort } from '../../registries-rules/common/list.js';
import { RegistryAccessService } from '../../registries-rules/common/registry-access.service.js';
import {
  CATALOG_MANAGE,
  CATALOG_READ,
  CatalogAccessService,
  LAYOUT_PUBLISH,
  idOrNull,
} from '../common/catalog-access.service.js';
import {
  layoutTargetId,
  type CreateLayoutDto,
  type LayoutListQuery,
} from '../dto/catalog.dto.js';
import { analyzeLayout } from './layout-validation.js';

/** A rejected template can be edited and published again. */
const EDITABLE = ['DRAFT', 'REJECTED'];

const SORT_FIELDS = {
  id: 'id',
  name: 'name',
  created_at: 'createdAt',
  total_capacity: 'totalCapacity',
  version: 'version',
};

const SELECT = {
  id: true,
  tenantId: true,
  productTypeId: true,
  offeringId: true,
  name: true,
  totalCapacity: true,
  version: true,
  createdAt: true,
  status: { select: { code: true } },
} satisfies Prisma.LayoutTemplateSelect;

const CELL_SELECT = {
  id: true,
  parentCellId: true,
  partNo: true,
  rowIndex: true,
  colIndex: true,
  label: true,
  level: true,
  groupId: true,
  flagIds: true,
  capacity: true,
  attributes: true,
  cellType: { select: { code: true } },
  unitType: { select: { code: true } },
  position: { select: { code: true } },
  priceTier: { select: { code: true } },
  sellMode: { select: { code: true } },
} satisfies Prisma.LayoutCellSelect;

type Row = Prisma.LayoutTemplateGetPayload<{ select: typeof SELECT }>;
type CellRow = Prisma.LayoutCellGetPayload<{ select: typeof CELL_SELECT }>;

@Injectable()
export class LayoutTemplatesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lookups: LookupResolver,
    private readonly tenantAccess: TenantAccessService,
    private readonly access: RegistryAccessService,
    private readonly catalog: CatalogAccessService,
  ) {}

  async list(
    user: AuthUser | undefined,
    query: LayoutListQuery,
    tenantHeader?: string,
  ) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      CATALOG_READ,
      tenantHeader,
      false,
    );
    const { page, limit } = query;
    const { field, dir } = parseSort(query.sort, SORT_FIELDS, {
      field: 'id',
      dir: 'desc',
    });
    const where: Prisma.LayoutTemplateWhereInput = {
      ...this.catalog.tenantFilter(tenantId),
      ...(query.product_type_id !== undefined && {
        productTypeId: BigInt(query.product_type_id),
      }),
      ...(query.offering_id !== undefined && {
        offeringId: BigInt(query.offering_id),
      }),
      ...(query.status && { status: { code: query.status } }),
    };
    const [rows, total] = await Promise.all([
      this.db.layoutTemplate.findMany({
        where,
        select: SELECT,
        orderBy: [{ [field]: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.layoutTemplate.count({ where }),
    ]);
    return paginated(rows.map(toLayout), total, page, limit);
  }

  /** One template with its cell grid (not in the list response). */
  async get(user: AuthUser | undefined, id: number, tenantHeader?: string) {
    const tenantId = await this.tenantAccess.resolve(
      user,
      CATALOG_READ,
      tenantHeader,
      false,
    );
    const row = await this.db.layoutTemplate.findFirst({
      where: { id: BigInt(id), ...this.catalog.tenantFilter(tenantId) },
      select: SELECT,
    });
    if (!row) {
      throw new NotFoundException(`Layout template ${id} not found`);
    }
    // Cells are read with their own query: selecting the `flag_ids` BigInt[]
    // column nested inside the template query crashes Prisma's result mapper
    // ("e.map is not a function") with the pg adapter.
    const cells = await this.db.layoutCell.findMany({
      where: { layoutId: row.id },
      select: CELL_SELECT,
      orderBy: { id: 'asc' },
    });
    return { ...toLayout(row), cells: await this.cellsOut(cells) };
  }

  /**
   * Creates the template as DRAFT together with its cells, atomically. With
   * an id set it instead replaces the name and the whole cell grid of that
   * existing DRAFT or REJECTED template, which becomes DRAFT.
   */
  async create(
    user: AuthUser | undefined,
    dto: CreateLayoutDto,
    tenantHeader?: string,
  ) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      CATALOG_MANAGE,
      tenantHeader,
      true,
    ))!;
    const actorId = this.access.requireUser(user).id;
    const productTypeId = BigInt(dto.template.product_type_id);
    const offeringId = BigInt(dto.template.offering_id);

    // Same as offerings: the product type must exist and be active, but the
    // tenant is not required to have it pre-enabled.
    await this.catalog.assertProductType(productTypeId, tenantId, {
      requireTenantEnabled: false,
    });
    await this.catalog.assertOffering(offeringId, tenantId, productTypeId);
    const cellValues = await this.resolveCellValues(dto.cells, productTypeId);
    const { totalCapacity } = analyzeLayout(
      dto.cells.map((c) => ({
        row_index: c.row_index,
        col_index: c.col_index,
        cell_type_code: cellValues.get(BigInt(c.cell_type_id))!.code,
        label: c.label,
        capacity: c.capacity,
      })),
    );

    const [draftId, standardTierId, wholeOnlyId] = await Promise.all([
      this.lookups.idOf('LAYOUT_STATUS', 'DRAFT', 'status'),
      this.lookups.idOf('PRICE_TIER', 'STANDARD', 'price_tier'),
      this.lookups.idOf('SELL_MODE', 'WHOLE_ONLY', 'sell_mode'),
    ]);

    const targetId = layoutTargetId(dto);
    const existingId = targetId !== null ? BigInt(targetId) : null;

    const created = await this.db.$transaction(
      async (tx) => {
        let template: Row;
        if (existingId === null) {
          template = await tx.layoutTemplate.create({
            data: {
              tenantId,
              productTypeId,
              offeringId,
              name: dto.template.name,
              totalCapacity,
              statusId: draftId,
            },
            select: SELECT,
          });
        } else {
          await this.catalog.lock(tx, `layout-publish:${existingId}`);
          const current = await tx.layoutTemplate.findFirst({
            where: { id: existingId, tenantId },
            select: SELECT,
          });
          if (!current) {
            throw new NotFoundException(
              `Layout template ${targetId} not found`,
            );
          }
          if (!EDITABLE.includes(current.status.code)) {
            throw new ConflictException(
              `Layout template is ${current.status.code}; only a DRAFT or REJECTED one can be updated`,
            );
          }
          await tx.layoutCell.deleteMany({ where: { layoutId: existingId } });
          template = await tx.layoutTemplate.update({
            where: { id: existingId },
            data: {
              productTypeId,
              offeringId,
              name: dto.template.name,
              totalCapacity,
              statusId: draftId,
            },
            select: SELECT,
          });
        }

        // The grid is flat: every cell is part 1, level 1, with no parent and
        // default price tier and sell mode.
        const cellRows: CellRow[] = [];
        for (const cell of dto.cells) {
          const row = await tx.layoutCell.create({
            data: {
              layoutId: template.id,
              parentCellId: null,
              partNo: 1,
              rowIndex: cell.row_index,
              colIndex: cell.col_index,
              cellTypeId: BigInt(cell.cell_type_id),
              unitTypeId: BigInt(cell.unit_type_id),
              label: cell.label,
              positionId: BigInt(cell.position_id),
              level: 1,
              groupId: '',
              priceTierId: standardTierId,
              flagIds: [],
              sellModeId: wholeOnlyId,
              capacity: cell.capacity,
              attributes: Prisma.JsonNull,
            },
            select: CELL_SELECT,
          });
          cellRows.push(row);
        }

        await this.access.audit(tx, {
          tenantId,
          actorId,
          action: existingId === null ? 'CREATE' : 'UPDATE',
          entity: 'LAYOUT_TEMPLATE',
          entityId: template.id,
          diff: {
            after: { ...toLayout(template), cell_count: cellRows.length },
          } as Prisma.InputJsonValue,
        });
        return { template, cellRows };
      },
      { timeout: 30_000 },
    );

    return {
      ...toLayout(created.template),
      cells: await this.cellsOut(created.cellRows),
    };
  }

  /**
   * Publishes a DRAFT or REJECTED template. With MAKER_CHECKER on the tenant's plan this
   * only raises a LAYOUT_PUBLISH approval request (the template turns
   * PUBLISHED or REJECTED when a checker decides); otherwise it publishes at once.
   */
  async publish(user: AuthUser | undefined, id: number, tenantHeader?: string) {
    const tenantId = (await this.tenantAccess.resolve(
      user,
      LAYOUT_PUBLISH,
      tenantHeader,
      true,
    ))!;
    const actorId = this.access.requireUser(user).id;
    const layoutId = BigInt(id);

    const [draftId, publishedId] = await Promise.all([
      this.lookups.idOf('LAYOUT_STATUS', 'DRAFT', 'status'),
      this.lookups.idOf('LAYOUT_STATUS', 'PUBLISHED', 'status'),
    ]);
    const useApproval = await this.catalog.makerCheckerEnabled(tenantId);
    const [actionTypeId, pendingId] = useApproval
      ? await Promise.all([
          this.lookups.idOf(
            'APPROVAL_ACTION_TYPE',
            'LAYOUT_PUBLISH',
            'action_type',
          ),
          this.lookups.idOf('APPROVAL_STATUS', 'PENDING', 'status'),
        ])
      : [0n, 0n];

    return this.db.$transaction(async (tx) => {
      await this.catalog.lock(tx, `layout-publish:${layoutId}`);
      const layout = await tx.layoutTemplate.findFirst({
        where: { id: layoutId, tenantId },
        select: SELECT,
      });
      if (!layout) {
        throw new NotFoundException(`Layout template ${id} not found`);
      }
      if (!EDITABLE.includes(layout.status.code)) {
        throw new ConflictException(
          `Layout template is ${layout.status.code}; only a DRAFT or REJECTED one can be published`,
        );
      }
      const cellCount = await tx.layoutCell.count({ where: { layoutId } });
      if (cellCount === 0 || layout.totalCapacity < 1) {
        throw new ConflictException('Layout template has no sellable cells');
      }

      if (useApproval) {
        const existing = await tx.approvalRequest.findFirst({
          where: {
            tenantId,
            actionTypeId,
            statusId: pendingId,
            payload: { path: ['layout_id'], equals: Number(layoutId) },
          },
          select: { id: true },
        });
        const request =
          existing ??
          (await tx.approvalRequest.create({
            data: {
              tenantId,
              makerId: BigInt(actorId),
              actionTypeId,
              statusId: pendingId,
              payload: { layout_id: Number(layoutId) },
            },
            select: { id: true },
          }));
        if (!existing) {
          await this.access.audit(tx, {
            tenantId,
            actorId,
            action: 'CREATE',
            entity: 'APPROVAL_REQUEST',
            entityId: request.id,
            diff: {
              action_type: 'LAYOUT_PUBLISH',
              layout_id: Number(layoutId),
            },
          });
        }
        // Waiting for a checker again: approval only publishes a DRAFT.
        const waiting =
          layout.status.code === 'REJECTED'
            ? await tx.layoutTemplate.update({
                where: { id: layoutId },
                data: { statusId: draftId },
                select: SELECT,
              })
            : layout;
        return {
          ...toLayout(waiting),
          approval_request_id: Number(request.id),
          approval_status: 'PENDING',
        };
      }

      const published = await tx.layoutTemplate.update({
        where: { id: layoutId },
        data: { statusId: publishedId },
        select: SELECT,
      });
      await this.access.audit(tx, {
        tenantId,
        actorId,
        action: 'UPDATE',
        entity: 'LAYOUT_TEMPLATE',
        entityId: layoutId,
        diff: { status: { from: layout.status.code, to: 'PUBLISHED' } },
      });
      return toLayout(published);
    });
  }

  /**
   * Checks that each cell's cell type, unit type and position id is an active
   * value of the right group, and either global or of this product type.
   * Returns the lookup row (id, code) for each cell type id.
   */
  private async resolveCellValues(
    cells: CreateLayoutDto['cells'],
    productTypeId: bigint,
  ): Promise<Map<bigint, { code: string; group: string }>> {
    const ids = [
      ...new Set(
        cells.flatMap((c) => [c.cell_type_id, c.unit_type_id, c.position_id]),
      ),
    ].map((id) => BigInt(id));
    const rows = await this.db.lookupDtl.findMany({
      where: {
        id: { in: ids },
        isActive: true,
        OR: [{ productTypeId: null }, { productTypeId }],
        lookupMst: { code: { in: ['CELL_TYPE', 'UNIT_TYPE', 'POSITION'] } },
      },
      select: { id: true, code: true, lookupMst: { select: { code: true } } },
    });
    const found = new Map(
      rows.map((r) => [r.id, { code: r.code, group: r.lookupMst.code }]),
    );

    const check = (id: number, group: string, field: string) => {
      const value = found.get(BigInt(id));
      if (value?.group !== group) {
        throw new BadRequestException(`Invalid ${field}: ${id}`);
      }
    };
    for (const cell of cells) {
      check(cell.cell_type_id, 'CELL_TYPE', 'cell_type_id');
      check(cell.unit_type_id, 'UNIT_TYPE', 'unit_type_id');
      check(cell.position_id, 'POSITION', 'position_id');
    }
    return found;
  }

  private async cellsOut(rows: CellRow[]) {
    const flagCodes = await this.lookups.codesOf(
      rows.flatMap((r) => r.flagIds),
    );
    return rows.map((r) => ({
      id: Number(r.id),
      parent_cell_id: idOrNull(r.parentCellId),
      part_no: r.partNo,
      row_index: r.rowIndex,
      col_index: r.colIndex,
      cell_type_code: r.cellType.code,
      unit_type_code: r.unitType.code,
      label: r.label,
      position_code: r.position.code,
      level: r.level,
      group_id: r.groupId,
      price_tier: r.priceTier.code,
      flags: r.flagIds.map((f) => flagCodes.get(f) ?? String(f)),
      sell_mode: r.sellMode.code,
      capacity: r.capacity,
      attributes: r.attributes ?? {},
    }));
  }
}

function toLayout(r: Row) {
  return {
    id: Number(r.id),
    tenant_id: Number(r.tenantId),
    product_type_id: Number(r.productTypeId),
    offering_id: Number(r.offeringId),
    name: r.name,
    total_capacity: r.totalCapacity,
    status: r.status.code,
    version: r.version,
    created_at: r.createdAt.toISOString(),
  };
}
