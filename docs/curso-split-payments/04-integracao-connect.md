# Módulo 4: Integração Connect e webhooks

**Objetivos:**
- receber do Stripe as mudanças nas contas e nos pagamentos de forma fiável e segura;
- recuperar quando um evento se perde.

## 4.1 Dois destinos de eventos

| | Pagamentos | Contas das lojas |
|---|---|---|
| Eventos | `payment_intent.succeeded`, `payment_intent.canceled`, `charge.refunded`, `refund.failed` | `v2.core.account*` |
| Estilo | **Snapshot** (v1): o evento traz o objeto | **Thin** (v2): o evento traz só o id do objeto |
| Âmbito ("Events from") | A sua conta | **A sua conta**. Os eventos v2 das contas conectadas são da plataforma, não de "Contas ligadas" |
| Rota na API | `POST /payments/webhook` | `POST /payments/webhook/connect` |
| Segredo | `STRIPE_WEBHOOK_SECRET` | `STRIPE_CONNECT_WEBHOOK_SECRET` |
| Verificação | `stripe.webhooks.constructEvent` | `stripe.parseEventNotification` |

Os eventos das contas que a Coentros trata:

```ts
// src/payments/wallet-status.service.ts
const ACCOUNT_EVENTS = new Set([
  'v2.core.account.updated',
  'v2.core.account.closed',
  'v2.core.account[requirements].updated',
  'v2.core.account[future_requirements].updated',
  'v2.core.account[identity].updated',
  'v2.core.account[configuration.recipient].updated',
  'v2.core.account[configuration.recipient].capability_status_updated',
]);
```

### Configurar no Stripe

1. Dashboard → Workbench → **Webhooks** → Criar destino.
2. Eventos de: **A sua conta**. Estilo do payload: **Thin**.
3. Escolha os eventos da lista acima.
4. URL: `https://<api>/payments/webhook/connect`.
5. Copie o segredo (`whsec_…`) para `STRIPE_CONNECT_WEBHOOK_SECRET`.

Sem este segredo, a API arranca na mesma, mas avisa no log. O estado da carteira passa a atualizar-se só quando o vendedor a abre.

### Em local

```bash
stripe listen --all-thin --forward-to localhost:3001/payments/webhook/connect
# o comando mostra o whsec_ a usar em STRIPE_CONNECT_WEBHOOK_SECRET
```

> As versões antigas do Stripe CLI não encaminhavam eventos thin. Use a 1.53 ou mais recente (`stripe --version`). Os eventos thin que não são de contas recebem `200` e são ignorados.

## 4.2 O corpo tem de chegar intacto

A assinatura é calculada sobre os bytes exatos do pedido. Se o corpo for transformado em JSON antes da verificação, ela falha. Em NestJS:

```ts
// src/main.ts
const app = await NestFactory.create(AppModule, { rawBody: true });
```

```ts
// src/payments/payments.controller.ts
@Post('webhook/connect')
@HttpCode(HttpStatus.OK)
connectWebhook(@Req() req: RawBodyRequest<Request>, @Headers('stripe-signature') signature?: string) {
  return this.walletStatusService.handleEventNotification(req.rawBody, signature);
}
```

## 4.3 Tratar um evento thin

```mermaid
sequenceDiagram
  autonumber
  participant S as Stripe
  participant A as API
  participant DB as PostgreSQL
  participant M as Email

  S->>A: POST /payments/webhook/connect (thin: type + related_object.id)
  A->>A: parseEventNotification (assinatura com whsec_)
  alt Assinatura inválida
    A-->>S: 400
  else Evento de conta
    A->>DB: Loja com stripe_account_id = related_object.id
    A->>S: v2.core.accounts.retrieve (estado atual)
    A->>A: walletStatus
    A->>DB: updateMany condicional (só se mudou)
    opt Mudou
      A->>DB: wallet_audit_logs (status_changed)
      A->>M: Aviso ao vendedor (se aplicável)
    end
    A-->>S: 200 received
  end
```

```ts
// src/payments/wallet-status.service.ts (handleEventNotification), resumido
if (!payload || !signature) throw new BadRequestException('Assinatura do webhook inválida');
let notification;
try {
  notification = this.stripeService.parseEventNotification(payload, signature);
} catch {
  throw new BadRequestException('Assinatura do webhook inválida');
}
if (ACCOUNT_EVENTS.has(notification.type) && notification.related_object?.id) {
  await this.sync(notification.related_object.id, 'stripe'); // se falhar: 500 e o Stripe volta a tentar
}
return { received: true };
```

**Porquê ir buscar a conta em vez de confiar no evento?**
- Os eventos podem chegar fora de ordem, e o estado atual é o único que conta.
- O mesmo código serve o webhook, o vendedor e a administração.
- Um evento repetido não muda nada, porque a gravação é condicional (módulo 3).

> Em alternativa ao `retrieve`, o SDK oferece `notification.fetchRelatedObject()`, que vai buscar o objeto atual, e `fetchEvent()`, que traz o evento completo com as mudanças. A Coentros usa o `retrieve` porque precisa do `include`.

## 4.4 O webhook dos pagamentos (v1)

```ts
// src/payments/payments.service.ts (handleWebhook), resumido
event = this.stripeService.constructWebhookEvent(rawBody, signature);
switch (event.type) {
  case 'payment_intent.succeeded': await this.onIntentSucceeded(event.data.object); break;
  case 'payment_intent.canceled':  await this.onIntentCanceled(event.data.object); break;
  case 'charge.refunded':          await this.onChargeRefunded(event.data.object); break;
  case 'refund.failed':            this.logger.error('Reembolso falhou: tratar à mão'); break;
}
```

Cada handler procura o `Payment` pelo `stripe_payment_intent_id` e só avança se o estado ainda o permitir. Um `payment_intent.succeeded` repetido não paga o pedido duas vezes.

## 4.5 Quando um evento se perde

Os webhooks falham: deploys, timeouts, segredo trocado. Há três redes de segurança:

1. **O Stripe volta a tentar** durante dias quando a resposta não é 2xx. Por isso, um erro interno deve dar 500 e não 200.
2. **Acertos periódicos.** `PaymentsService.reconcile()` corre de tempos a tempos: cancela PaymentIntents de pedidos que já não estão por pagar e reembolsa pedidos cancelados depois de pagos.
3. **Sincronização à mão.** `POST /admin/wallets/:storeId/sync` vai buscar o estado ao Stripe. Ao abrir a carteira, o vendedor também atualiza o estado.

## 4.6 Testar

- **Testes unitários**: `wallet-status.service.spec.ts` simula o `parseEventNotification` e o `retrieve`. Cobre a assinatura inválida, um evento de conta, eventos ignorados e uma conta sem loja.
- **Em modo de teste no Stripe**, use os valores de teste do Connect para provocar estados:
  - os ficheiros de teste `file_identity_document_success` e `file_identity_document_failure`;
  - os números de identificação e as moradas que forçam uma falha de verificação.

  Os valores exatos estão na página de testes do Connect.
- **Ponta a ponta**:
  1. com o `stripe listen` a correr, ative uma carteira de teste;
  2. envie um documento de falha;
  3. confirme que `wallet_status` passa a `ACTION_REQUIRED` e que chega o email (em local, com o MailHog/Mailpit na porta SMTP 1025).

## Exercícios

1. **Ordem dos eventos.** Escreva um teste em que chegam dois eventos (`[requirements].updated` e depois `account.updated`), mas o `retrieve` do primeiro já devolve o estado final. Confirme que só há um email.
2. **Acerto das carteiras.** Acrescente ao `WalletStatusService` um acerto periódico: de hora a hora, sincroniza as lojas em `PENDING` ou `ACTION_REQUIRED` com `wallet_checked_at` há mais de 6 horas. Limite a 50 lojas por volta e respeite os limites de pedidos do Stripe.
3. **Observabilidade.** Guarde o id do evento (`notification.id`) no registo de auditoria quando o ator é `stripe`. Que vantagem traz para depurar?
4. **Segurança.** O que aconteceria se a rota `webhook/connect` estivesse atrás do `AuthGuard`? E se se respondesse 200 com uma assinatura inválida?

## Fontes

- [Destinos de eventos (thin e snapshot)](https://docs.stripe.com/event-destinations)
- [Webhooks no Connect (Accounts v2)](https://docs.stripe.com/connect/webhooks)
- [Tipos de eventos v2](https://docs.stripe.com/api/v2/core/events/event-types)
- [Testar o Connect](https://docs.stripe.com/connect/testing)
