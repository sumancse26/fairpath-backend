import { ConflictException } from '@nestjs/common';

/** TRIP_STATUS lookup codes. */
export const TRIP_STATUS = {
  SCHEDULED: 'SCHEDULED',
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
  BOARDING: 'BOARDING',
  DEPARTED: 'DEPARTED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const;

const FORWARD: Record<string, string[]> = {
  SCHEDULED: ['OPEN'],
  OPEN: ['CLOSED', 'BOARDING'],
  CLOSED: ['OPEN', 'BOARDING'],
  BOARDING: ['DEPARTED'],
  DEPARTED: ['COMPLETED'],
  COMPLETED: [],
  CANCELLED: [],
};

export const TERMINAL_TRIP_STATUSES = new Set(['COMPLETED', 'CANCELLED']);

/** Statuses a trip must still be in for stops or the vehicle to change. */
export const PRE_DEPARTURE_STATUSES = new Set([
  'SCHEDULED',
  'OPEN',
  'CLOSED',
  'BOARDING',
]);

/** Whether the trip may move from one status to another. Any live trip can be cancelled. */
export function canMoveTrip(from: string, to: string): boolean {
  if (from === to) {
    return false;
  }
  if (to === TRIP_STATUS.CANCELLED) {
    return !TERMINAL_TRIP_STATUSES.has(from);
  }
  return (FORWARD[from] ?? []).includes(to);
}

export function assertTripMove(from: string, to: string): void {
  if (!canMoveTrip(from, to)) {
    throw new ConflictException(`A ${from} trip cannot move to ${to}`);
  }
}

/** Outbox event code (EVENT_TYPE) raised when a trip enters a status, if any. */
export function eventForStatus(to: string): string | null {
  switch (to) {
    case 'OPEN':
      return 'TRIP_OPENED';
    case 'CANCELLED':
      return 'TRIP_CANCELLED';
    case 'DEPARTED':
      return 'TRIP_DEPARTED';
    case 'COMPLETED':
      return 'TRIP_COMPLETED';
    default:
      return null;
  }
}
