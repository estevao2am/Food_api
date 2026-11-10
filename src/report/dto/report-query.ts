import { IsDateString } from 'class-validator';

// Período do relatório, em datas ISO. O web manda o início e o fim do mês na
// hora local do vendedor; `to` já não entra.
export class ReportQueryDto {
  @IsDateString({ strict: true }, { message: 'Data inicial inválida.' })
  from!: string;

  @IsDateString({ strict: true }, { message: 'Data final inválida.' })
  to!: string;
}
