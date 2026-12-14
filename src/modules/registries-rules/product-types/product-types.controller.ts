import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import { RegistryAccessService } from '../common/registry-access.service.js';
import {
  productTypeListQuerySchema,
  type ProductTypeListQuery,
} from '../dto/registry.dto.js';
import { ProductTypesService } from './product-types.service.js';

@Controller('product-types')
export class ProductTypesController {
  constructor(
    private readonly productTypes: ProductTypesService,
    private readonly access: RegistryAccessService,
  ) {}

  @Get()
  @ResponseMessage('Product types retrieved successfully')
  list(
    @Query({ schema: productTypeListQuerySchema }) query: ProductTypeListQuery,
    @CurrentUser() user: AuthUser,
  ) {
    this.access.requireUser(user);
    return this.productTypes.list(query);
  }
}
