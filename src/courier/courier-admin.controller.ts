import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CourierApprovalStatus, CourierDocumentType } from '@prisma/client';

import { AdminKeyGuard } from '../common/admin-key.guard';
import { CourierService } from './courier.service';
import { ReviewCourierDocumentDto, ReviewCourierDto } from './dto/courier';

/**
 * Back-office: validar candidaturas de estafetas.
 * Requer o cabeçalho `x-admin-key` igual a ADMIN_API_KEY.
 */
@UseGuards(AdminKeyGuard)
@Controller('admin/couriers')
export class CourierAdminController {
  constructor(private readonly courierService: CourierService) {}

  /**
   * Candidaturas (ex.: ?approval_status=PENDING), com URLs temporários dos documentos
   */
  @Get()
  async list(
    @Query('page') page = '1',
    @Query(
      'approval_status',
      new ParseEnumPipe(CourierApprovalStatus, { optional: true }),
    )
    approvalStatus?: CourierApprovalStatus,
  ) {
    return this.courierService.adminListCouriers(Number(page), approvalStatus);
  }

  @Patch(':id/approval')
  async review(@Param('id') id: string, @Body() data: ReviewCourierDto) {
    return this.courierService.adminReviewCourier(id, data);
  }

  @Patch(':id/documents/:type')
  async reviewDocument(
    @Param('id') id: string,
    @Param('type', new ParseEnumPipe(CourierDocumentType))
    type: CourierDocumentType,
    @Body() data: ReviewCourierDocumentDto,
  ) {
    return this.courierService.adminReviewDocument(id, type, data);
  }
}
