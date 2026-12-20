import { describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service.js';
import { SupplierConnectionsController } from './connections/supplier-connections.controller.js';
import { ExternalMappingsController } from './mappings/external-mappings.controller.js';
import { SupplierIntegrationModule } from './supplier-integration.module.js';

describe('SupplierIntegrationModule', () => {
  it('resolves every provider and controller', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        SupplierIntegrationModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue({})
      .compile();
    expect(moduleRef.get(SupplierConnectionsController)).toBeDefined();
    expect(moduleRef.get(ExternalMappingsController)).toBeDefined();
  });
});
