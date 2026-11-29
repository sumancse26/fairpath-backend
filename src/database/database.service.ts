import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
export class DatabaseService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(DatabaseService.name);

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString && process.env.NODE_ENV === 'production') {
      throw new Error('DATABASE_URL must be set in production');
    }
    if (!connectionString) {
      console.warn('DATABASE_URL is not set. Database queries will fail.');
    }
    const adapter = new PrismaPg({
      connectionString: connectionString || '',
      // Bounded pool: keeps many app instances under Postgres max_connections
      // and fails fast, not hanging, when the database is saturated.
      max: Number(process.env.DB_POOL_MAX) || 20,
      idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS) || 30_000,
      connectionTimeoutMillis:
        Number(process.env.DB_CONNECT_TIMEOUT_MS) || 5_000,
      statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 30_000,
    });
    super({ adapter });
  }

  async onModuleInit() {
    try {
      if (process.env.DATABASE_URL) {
        await this.$connect();
        this.logger.log('Connected to database successfully.');
      }
    } catch (err) {
      this.logger.error('Failed to connect to database in onModuleInit:', err);
      // Crash on boot in production so the orchestrator restarts the instance
      // instead of routing traffic to one that cannot serve it.
      if (process.env.NODE_ENV === 'production') {
        throw err;
      }
    }
  }

  async onModuleDestroy() {
    try {
      await this.$disconnect();
    } catch (err) {
      this.logger.error('Failed to disconnect from database:', err);
    }
  }
}
