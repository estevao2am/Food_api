import {
  Controller,
  Get,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';

import { ReportQueryDto } from './dto/report-query';
import { ReportService } from './report.service';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';

// Relatórios da loja (só o dono)
@UseGuards(AuthGuard)
@Controller('report')
export class ReportController {
  constructor(private readonly reportService: ReportService) {}

  /** Relatório de vendas num período (?from=…&to=…, datas ISO). */
  @Get('sales')
  async getSalesReport(
    @CurrentUser() user: { sub: string },
    @Query() query: ReportQueryDto,
  ) {
    return this.reportService.getSalesReport(user.sub, query);
  }

  /** O mesmo relatório em PDF, descarregado como ficheiro. */
  @Get('sales/pdf')
  async getSalesReportPdf(
    @CurrentUser() user: { sub: string },
    @Query() query: ReportQueryDto,
  ) {
    const { filename, content } = await this.reportService.getSalesReportPdf(
      user.sub,
      query,
    );
    return new StreamableFile(content, {
      type: 'application/pdf',
      disposition: `attachment; filename="${filename}"`,
    });
  }
}
