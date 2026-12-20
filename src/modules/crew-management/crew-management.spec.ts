import { describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service.js';
import {
  clampRestHours,
  isExpired,
  leaveDays,
  leaveWindow,
  licenseProblem,
  overlaps,
  restConflict,
  tripWindow,
} from './common/crew-rules.js';
import {
  decryptField,
  deriveKey,
  encryptField,
} from './common/field-crypto.js';
import {
  assignCrewSchema,
  createCrewSchema,
  createDocumentSchema,
  createLeaveSchema,
  replaceCrewSchema,
} from './dto/crew.dto.js';
import { CrewManagementModule } from './crew-management.module.js';
import { CrewMembersController } from './members/crew-members.controller.js';
import { CrewDocumentsController } from './documents/crew-documents.controller.js';
import { CrewLeavesController } from './leaves/crew-leaves.controller.js';
import { TripCrewController } from './roster/trip-crew.controller.js';

const at = (s: string) => new Date(s);
const win = (from: string, to: string) => ({ from: at(from), to: at(to) });

describe('crew rules', () => {
  it('builds a trip window from stop times, or the departure day', () => {
    const w = tripWindow(
      [
        { scheduledArr: null, scheduledDep: at('2026-11-09T16:00:00Z') },
        { scheduledArr: at('2026-11-09T22:00:00Z'), scheduledDep: null },
      ],
      null,
    );
    expect(w).toEqual(win('2026-11-09T16:00:00Z', '2026-11-09T22:00:00Z'));
    const day = tripWindow([], at('2026-11-09T00:00:00Z'));
    expect(day).toEqual(win('2026-11-08T18:00:00Z', '2026-11-09T18:00:00Z'));
    expect(tripWindow([], null)).toBeNull();
  });

  it('treats a leave as whole days in UTC+6', () => {
    const w = leaveWindow(
      at('2026-11-15T00:00:00Z'),
      at('2026-11-15T00:00:00Z'),
    );
    expect(w).toEqual(win('2026-11-14T18:00:00Z', '2026-11-15T18:00:00Z'));
    expect(
      leaveDays(at('2026-11-15T00:00:00Z'), at('2026-11-20T00:00:00Z')),
    ).toBe(6);
  });

  it('detects overlap, short rest and enough rest', () => {
    const existing = win('2026-11-09T08:00:00Z', '2026-11-09T14:00:00Z');
    expect(
      overlaps(existing, win('2026-11-09T13:00:00Z', '2026-11-09T20:00:00Z')),
    ).toBe(true);
    expect(
      overlaps(existing, win('2026-11-09T14:00:00Z', '2026-11-09T20:00:00Z')),
    ).toBe(false);
    expect(
      restConflict(
        existing,
        win('2026-11-09T13:00:00Z', '2026-11-09T20:00:00Z'),
        8,
      ),
    ).toBe('OVERLAP');
    expect(
      restConflict(
        existing,
        win('2026-11-09T18:00:00Z', '2026-11-09T23:00:00Z'),
        8,
      ),
    ).toBe('REST');
    expect(
      restConflict(
        existing,
        win('2026-11-09T22:00:00Z', '2026-11-10T03:00:00Z'),
        8,
      ),
    ).toBeNull();
    // Candidate before the existing job.
    expect(
      restConflict(
        existing,
        win('2026-11-09T00:00:00Z', '2026-11-09T04:00:00Z'),
        8,
      ),
    ).toBe('REST');
    expect(
      restConflict(
        existing,
        win('2026-11-08T00:00:00Z', '2026-11-08T04:00:00Z'),
        8,
      ),
    ).toBeNull();
  });

  it('clamps the rest setting', () => {
    expect(clampRestHours(-3)).toBe(0);
    expect(clampRestHours(500)).toBe(48);
    expect(clampRestHours(10)).toBe(10);
  });

  it('checks the licence against the end of the trip', () => {
    const end = at('2026-11-09T12:00:00Z');
    expect(licenseProblem([], end)).toMatch(/no driving licence/);
    expect(licenseProblem([{ expiryDate: null }], end)).toMatch(/expiry/);
    expect(
      licenseProblem([{ expiryDate: at('2026-11-09T00:00:00Z') }], end),
    ).toBeNull();
    expect(
      licenseProblem([{ expiryDate: at('2026-11-08T00:00:00Z') }], end),
    ).toMatch(/2026-11-08/);
    // The newest of several licences counts.
    expect(
      licenseProblem(
        [
          { expiryDate: at('2020-01-01T00:00:00Z') },
          { expiryDate: at('2030-01-01T00:00:00Z') },
        ],
        end,
      ),
    ).toBeNull();
  });

  it('counts the expiry day as valid', () => {
    const expiry = at('2026-11-09T00:00:00Z');
    expect(isExpired(expiry, at('2026-11-09T17:00:00Z'))).toBe(false);
    expect(isExpired(expiry, at('2026-11-09T18:00:00Z'))).toBe(true);
  });
});

describe('field encryption', () => {
  const key = deriveKey(undefined, 'x'.repeat(40));
  it('round-trips and never repeats a ciphertext', () => {
    const a = encryptField('DL-123456', key);
    const b = encryptField('DL-123456', key);
    expect(a).toMatch(/^enc:v1:/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('DL-123456');
    expect(decryptField(a, key)).toBe('DL-123456');
  });
  it('rejects a tampered value or another key', () => {
    const a = encryptField('secret', key);
    expect(() => decryptField(a.slice(0, -2) + 'AA', key)).toThrow();
    expect(() =>
      decryptField(a, deriveKey('y'.repeat(40), 'x'.repeat(40))),
    ).toThrow();
  });
  it('needs a long enough secret', () => {
    expect(() => deriveKey(undefined, 'short')).toThrow();
  });
});

describe('crew DTOs', () => {
  const base = {
    first_name: 'Khabir',
    last_name: 'Hossain',
    phone: '+8801722334455',
    employment_type_id: 1,
    status_id: 2,
  };
  it('accepts a crew member and defaults the optional parts', () => {
    const r = createCrewSchema.safeParse({ ...base, id: 301, tenant_id: 1 });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ attributes: {}, roles: [] });
    expect(r.data).not.toHaveProperty('id');
  });
  it('rejects a bad phone, duplicate roles and two primaries', () => {
    expect(
      createCrewSchema.safeParse({ ...base, phone: '01722334455' }).success,
    ).toBe(false);
    expect(
      createCrewSchema.safeParse({
        ...base,
        roles: [{ crew_role_id: 4 }, { crew_role_id: 4 }],
      }).success,
    ).toBe(false);
    expect(
      createCrewSchema.safeParse({
        ...base,
        roles: [
          { crew_role_id: 4, is_primary: true },
          { crew_role_id: 5, is_primary: true },
        ],
      }).success,
    ).toBe(false);
  });
  it('checks document dates', () => {
    const doc = { doc_type_id: 1, expiry_date: '2028-01-14' };
    expect(createDocumentSchema.safeParse(doc).success).toBe(true);
    expect(
      createDocumentSchema.safeParse({ ...doc, issue_date: '2029-01-01' })
        .success,
    ).toBe(false);
    expect(
      createDocumentSchema.safeParse({ ...doc, expiry_date: '14/01/2028' })
        .success,
    ).toBe(false);
  });
  it('checks leave dates', () => {
    const leave = {
      leave_type_id: 1,
      start_date: '2026-11-15',
      end_date: '2026-11-20',
    };
    expect(createLeaveSchema.safeParse(leave).success).toBe(true);
    expect(
      createLeaveSchema.safeParse({ ...leave, end_date: '2026-11-14' }).success,
    ).toBe(false);
    expect(
      createLeaveSchema.safeParse({ ...leave, end_date: '2026-02-30' }).success,
    ).toBe(false);
  });
  it('checks roster bodies', () => {
    expect(
      assignCrewSchema.safeParse({ crew_member_id: 301, crew_role_id: 4 })
        .success,
    ).toBe(true);
    expect(
      assignCrewSchema.safeParse({ crew_member_id: 0, crew_role_id: 4 })
        .success,
    ).toBe(false);
    expect(
      replaceCrewSchema.safeParse({ new_crew_member_id: 308, reason: 'Sick' })
        .success,
    ).toBe(true);
    expect(replaceCrewSchema.safeParse({}).success).toBe(false);
  });
});

describe('CrewManagementModule', () => {
  it('resolves every provider and controller', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        CrewManagementModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue({})
      .compile();
    for (const c of [
      CrewMembersController,
      CrewDocumentsController,
      CrewLeavesController,
      TripCrewController,
    ]) {
      expect(moduleRef.get(c)).toBeDefined();
    }
  });
});
