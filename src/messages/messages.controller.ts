import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import {
  ConversationQueryDto,
  OrderMessageDto,
  SendMessageDto,
  SideQueryDto,
} from './dto/messages';
import { MessagesService } from './messages.service';
import { AuthGuard } from '../users/auth.guard';
import { CurrentUser } from '../users/decorator/current-user.decorator';

// Mensagens entre clientes e lojas (ver MessagesService).
// ?as=customer|store diz de que lado da conversa está quem pede.
@UseGuards(AuthGuard)
@Controller('messages')
export class MessagesController {
  constructor(private readonly messagesService: MessagesService) {}

  @Get('conversations')
  async listConversations(
    @CurrentUser() user: { sub: string },
    @Query() query: SideQueryDto,
  ) {
    return this.messagesService.listConversations(user.sub, query.as);
  }

  /** Por ler, como cliente e como loja: { customer, store }. */
  @Get('unread')
  async unread(@CurrentUser() user: { sub: string }) {
    return this.messagesService.unreadCounts(user.sub);
  }

  @Get('conversations/:id')
  async getConversation(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ConversationQueryDto,
  ) {
    return this.messagesService.getConversation(
      user.sub,
      id,
      query.as,
      query.before,
    );
  }

  @Post('conversations/:id')
  async send(
    @CurrentUser() user: { sub: string },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: SideQueryDto,
    @Body() data: SendMessageDto,
  ) {
    return this.messagesService.send(user.sub, id, query.as, data);
  }

  /** Abre a conversa de um pedido (e, com texto, envia a primeira mensagem). */
  @Post('orders/:orderId')
  @HttpCode(HttpStatus.OK)
  async openForOrder(
    @CurrentUser() user: { sub: string },
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Query() query: SideQueryDto,
    @Body() data: OrderMessageDto,
  ) {
    return this.messagesService.openForOrder(
      user.sub,
      orderId,
      query.as,
      data.text,
    );
  }
}
