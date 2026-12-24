import { ConflictException, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { crewJobs } from '../common/crew-jobs.js';
import { leaveWindow } from '../common/crew-rules.js';
import { CrewLeavesService } from './crew-leaves.service.js';

vi.mock('../common/crew-jobs.js', () => ({ crewJobs: vi.fn() }));

const user: any = { id: '10', isSuperAdmin: false, tenantId: '1' };
const leave = {
  id: 5n,
  tenantId: 1n,
  crewMemberId: 3n,
  leaveTypeId: 1n,
  startDate: new Date('2027-01-10'),
  endDate: new Date('2027-01-11'),
  statusId: 100n,
};

describe('CrewLeavesService.decide', () => {
  let tx: any;
  let tenantAccess: any;
  let service: CrewLeavesService;

  beforeEach(() => {
    tx = {
      crewLeave: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    };
    const db: any = {
      crewLeave: { findFirst: vi.fn().mockResolvedValue(leave) },
      $transaction: vi.fn((fn: any) => fn(tx)),
    };
    tenantAccess = { resolve: vi.fn().mockResolvedValue(1n) };
    const access: any = { requireUser: () => user, audit: vi.fn() };
    const crew: any = {
      lock: vi.fn(),
      crewOrThrow: vi.fn().mockResolvedValue({ status: {} }),
      assertNotTerminated: vi.fn(),
      requireId: vi.fn(async (_group: string, code: string) =>
        code === 'PENDING' ? 100n : 102n,
      ),
    };
    service = new CrewLeavesService(db, tenantAccess, access, {} as any, crew);
  });

  it('asks for the approval permission, not crew.manage', async () => {
    tenantAccess.resolve.mockRejectedValue(new ForbiddenException());

    await expect(service.decide(user, 3, 5, 'REJECTED')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tenantAccess.resolve).toHaveBeenCalledWith(
      user,
      'crew.leave.approve',
      undefined,
      false,
    );
    expect(tx.crewLeave.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to approve over an unfinished trip', async () => {
    const window = leaveWindow(leave.startDate, leave.endDate);
    const job = { tripCode: 'T1', window, dutyCode: 'ASSIGNED' };
    vi.mocked(crewJobs).mockResolvedValue([job] as any);

    await expect(service.decide(user, 3, 5, 'APPROVED')).rejects.toThrow('T1');
    expect(tx.crewLeave.updateMany).not.toHaveBeenCalled();

    vi.mocked(crewJobs).mockResolvedValue([
      { ...job, dutyCode: 'COMPLETED' },
    ] as any);
    await service.decide(user, 3, 5, 'APPROVED');
    expect(tx.crewLeave.updateMany).toHaveBeenCalled();
  });

  it('changes a leave only while it is pending', async () => {
    expect(await service.decide(user, 3, 5, 'REJECTED')).toMatchObject({
      id: 5,
      status_id: 102,
    });
    expect(tx.crewLeave.updateMany).toHaveBeenCalledWith({
      where: { id: 5n, statusId: 100n },
      data: { statusId: 102n },
    });

    tx.crewLeave.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.decide(user, 3, 5, 'REJECTED')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
