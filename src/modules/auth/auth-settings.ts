import type { ConfigService } from '@nestjs/config';
import { parseDurationMs } from '../../common/utils/duration.js';

const DEFAULT_ACCESS_TOKEN_TTL = '15m';
const DEFAULT_REFRESH_TOKEN_TTL = '7d';
/** Hard cap on a session, however often its refresh token rotates. */
const DEFAULT_REFRESH_ABSOLUTE_TTL = '30d';

export interface TokenLifetimes {
  /** `JWT_EXPIRES_IN`: lifetime of one access token. */
  accessTtl: string;
  /** `JWT_REFRESH_EXPIRES_IN`: lifetime of one refresh token. */
  refreshTtl: string;
  /** `JWT_REFRESH_ABSOLUTE_EXPIRES_IN`: longest a login can stay alive. */
  refreshAbsoluteTtl: string;
}

/**
 * The single place token lifetimes are read, so the tokens themselves and the
 * cookies that carry them can never disagree. Invalid values throw at startup.
 */
export function readTokenLifetimes(config: ConfigService): TokenLifetimes {
  const lifetimes: TokenLifetimes = {
    accessTtl: config.get<string>('JWT_EXPIRES_IN') || DEFAULT_ACCESS_TOKEN_TTL,
    refreshTtl:
      config.get<string>('JWT_REFRESH_EXPIRES_IN') || DEFAULT_REFRESH_TOKEN_TTL,
    refreshAbsoluteTtl:
      config.get<string>('JWT_REFRESH_ABSOLUTE_EXPIRES_IN') ||
      DEFAULT_REFRESH_ABSOLUTE_TTL,
  };

  for (const value of Object.values(lifetimes)) {
    parseDurationMs(value);
  }
  if (
    parseDurationMs(lifetimes.refreshAbsoluteTtl) <
    parseDurationMs(lifetimes.refreshTtl)
  ) {
    throw new Error(
      'JWT_REFRESH_ABSOLUTE_EXPIRES_IN must not be shorter than JWT_REFRESH_EXPIRES_IN',
    );
  }
  return lifetimes;
}
