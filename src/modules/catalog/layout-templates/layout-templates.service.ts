import {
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
import type { CreateLayoutDto, LayoutListQuery } from '../dto/catalog.dto.js';
import { analyzeLayout } from './layout-validation.js';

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
      select: {
        ...SELECT,
        layoutCells: { select: CELL_SELECT, orderBy: { id: 'asc' } },
      },
    });
    if (!row) {
      throw new NotFoundException(`Layout template ${id} not found`);
    }
    return { ...toLayout(row), cells: await this.cellsOut(row.layoutCells) };
  }

  /** Creates the template as DRAFT together with its cells, atomically. */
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

    await this.catalog.assertProductType(productTypeId, tenantId);
    await this.catalog.assertOffering(offeringId, tenantId, productTypeId);
    const { totalCapacity } = analyzeLayout(dto.cells);

    const ids = await this.resolveCellLookups(dto.cells);
    const draftId = await this.lookups.idOf('LAYOUT_STATUS', 'DRAFT', 'status');

    const created = await this.db.$transaction(
      async (tx) => {
        const template = await tx.layoutTemplate.create({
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

        // Parents come before children (see analyzeLayout), so each parent's
        // new id is known by the time a child is written.
        const idByRef = new Map<string, bigint>();
        const cellRows: CellRow[] = [];
        for (const cell of dto.cells) {
          const row = await tx.layoutCell.create({
            data: {
              layoutId: template.id,
              parentCellId: cell.parent_ref
                ? idByRef.get(cell.parent_ref)!
                : null,
              partNo: cell.part_no,
              rowIndex: cell.row_index,
              colIndex: cell.col_index,
              cellTypeId: ids.cellType.get(cell.cell_type_code)!,
              unitTypeId: ids.unitType.get(cell.unit_type_code)!,
              label: cell.label,
              positionId: ids.position.get(cell.position_code)!,
              level: cell.level,
              groupId: cell.group_id,
              priceTierId: ids.priceTier.get(cell.price_tier)!,
              flagIds: [...new Set(cell.flags)].map((f) => ids.flag.get(f)!),
              sellModeId: ids.sellMode.get(cell.sell_mode)!,
              capacity: cell.capacity,
              attributes: (cell.attributes ??
                Prisma.JsonNull) as Prisma.InputJsonValue,
            },
            select: CELL_SELECT,
          });
          if (cell.ref !== undefined) {
            idByRef.set(cell.ref, row.id);
          }
          cellRows.push(row);
        }

        await this.access.audit(tx, {
          tenantId,
          actorId,
          action: 'CREATE',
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
   * Publishes a DRAFT template. With MAKER_CHECKER on the tenant's plan this
   * only raises a LAYOUT_PUBLISH approval request (the template turns
   * PUBLISHED when a checker approves it); otherwise it publishes at once.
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

    const publishedId = await this.lookups.idOf(
      'LAYOUT_STATUS',
      'PUBLISHED',
      'status',
    );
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
      if (layout.status.code !== 'DRAFT') {
        throw new ConflictException(
          `Layout template is ${layout.status.code}; only a DRAFT can be published`,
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
        return {
          ...toLayout(layout),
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
        diff: { status: { from: 'DRAFT', to: 'PUBLISHED' } },
      });
      return toLayout(published);
    });
  }

  /** lookup_dtl ids for every code the cells use, by group. */
  private async resolveCellLookups(cells: CreateLayoutDto['cells']) {
    const codes = (pick: (c: CreateLayoutDto['cells'][number]) => string[]) => [
      ...new Set(cells.flatMap(pick)),
    ];
    const byGroup = async (
      group: string,
      values: string[],
      field: string,
    ): Promise<Map<string, bigint>> => {
      const ids = await this.lookups.idsOf(group, values, field);
      return new Map(values.map((v, i) => [v, ids[i]!]));
    };
    const cellTypes = codes((c) => [c.cell_type_code]);
    const unitTypes = codes((c) => [c.unit_type_code]);
    const positions = codes((c) => [c.position_code]);
    const priceTiers = codes((c) => [c.price_tier]);
    const sellModes = codes((c) => [c.sell_mode]);
    const flags = codes((c) => c.flags);
    const [cellType, unitType, position, priceTier, sellMode, flag] =
      await Promise.all([
        byGroup('CELL_TYPE', cellTypes, 'cell_type_code'),
        byGroup('UNIT_TYPE', unitTypes, 'unit_type_code'),
        byGroup('POSITION', positions, 'position_code'),
        byGroup('PRICE_TIER', priceTiers, 'price_tier'),
        byGroup('SELL_MODE', sellModes, 'sell_mode'),
        byGroup('CELL_FLAG', flags, 'flags'),
      ]);
    return { cellType, unitType, position, priceTier, sellMode, flag };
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
