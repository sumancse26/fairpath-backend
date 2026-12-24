import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { ResponseMessage } from '../../../common/decorators/response-message.decorator.js';
import type { AuthUser } from '../../auth/types/auth.types.js';
import {
  accessIdParamSchema,
  accessUserQuerySchema,
  setFeaturesSchema,
  type AccessUserQuerySchema,
  type SetFeaturesSchema,
} from '../dto/feature-access.dto.js';
import { FeatureAccessService } from './feature-access.service.js';

@Controller('feature-access')
export class FeatureAccessController {
  constructor(private readonly featureAccess: FeatureAccessService) {}

  @Get('features')
  @ResponseMessage('Features retrieved successfully')
  listFeatures(@CurrentUser() user: AuthUser) {
    return this.featureAccess.listFeatures(user);
  }

  @Get('roles')
  @ResponseMessage('Roles retrieved successfully')
  listRoles(@CurrentUser() user: AuthUser) {
    return this.featureAccess.listRoles(user);
  }

  @Put('roles/:id')
  @ResponseMessage('Role access saved')
  setRoleFeatures(
    @Param('id', { schema: accessIdParamSchema }) id: number,
    @Body({ schema: setFeaturesSchema }) payload: SetFeaturesSchema,
    @CurrentUser() user: AuthUser,
  ) {
    return this.featureAccess.setRoleFeatures(id, payload, user);
  }

  @Get('users')
  @ResponseMessage('Staff users retrieved successfully')
  listUsers(
    @Query({ schema: accessUserQuerySchema }) query: AccessUserQuerySchema,
    @CurrentUser() user: AuthUser,
  ) {
    return this.featureAccess.listUsers(query, user);
  }

  @Get('users/:id')
  @ResponseMessage('User access retrieved successfully')
  getUserFeatures(
    @Param('id', { schema: accessIdParamSchema }) id: number,
    @CurrentUser() user: AuthUser,
  ) {
    return this.featureAccess.getUserFeatures(id, user);
  }

  @Put('users/:id')
  @ResponseMessage('User access saved')
  setUserFeatures(
    @Param('id', { schema: accessIdParamSchema }) id: number,
    @Body({ schema: setFeaturesSchema }) payload: SetFeaturesSchema,
    @CurrentUser() user: AuthUser,
  ) {
    return this.featureAccess.setUserFeatures(id, payload, user);
  }
}
