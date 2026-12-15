# Módulo 5: Split payments

**Objetivos:**
- dividir cada pagamento entre a loja e a plataforma;
- tratar reembolsos e disputas;
- pagar várias lojas a partir de um só pagamento;
- deixar cada loja levantar o seu saldo.

## 5.1 Destination charge: como a Coentros cobra

Um pedido é de uma só loja. A Coentros cria **um PaymentIntent na plataforma**, com a loja como destino e a parte da plataforma em `application_fee_amount`:

```ts
// src/payments/payments.service.ts (ensureIntent), resumido
const commission = platformFee(orderStore.subtotal, feePercent); // % sobre os produtos
const applicationFee = deliveryFee + commission;                  // a plataforma fica com a comissão e os portes

const intent = await this.stripe.paymentIntents.create(
  {
    amount: order.total,
    currency: 'eur',
    application_fee_amount: applicationFee,
    transfer_data: { destination: store.stripe_account_id },
    automatic_payment_methods: { enabled: true }, // cartão, MB WAY… ligam-se no Dashboard
    metadata: { order_id: order.id, store_id: storeId, platform_fee_percent: String(feePercent) },
  },
  { idempotencyKey: `order-${order.id}-${attempt}` },
);
```

```ts
// src/payments/platform-fee.ts
export const platformFee = (subtotal: number, percent: number) =>
  Math.round((subtotal * percent) / 100); // em cêntimos, arredondado num só sítio
```

### Um exemplo com números

Produtos 25,00 €, portes 3,99 €, comissão 5 %:

| | Cêntimos |
|---|---|
| Total pago pelo cliente (`amount`) | 2899 |
| Comissão (5 % de 2500) | 125 |
| Portes | 399 |
| `application_fee_amount` | **524** |
| Transferido para a loja (2899 − 524) | **2375** |
| Taxa do Stripe | Sai da plataforma (`fees_collector: 'application'`), dos 524 |

```mermaid
flowchart LR
  C["Cliente paga 28,99 €"] --> P["Plataforma (PaymentIntent)"]
  P -- "transfer_data.destination: 23,75 €" --> L["Conta da loja"]
  P -- "application_fee: 5,24 €" --> F["Saldo da plataforma"]
  F -- "taxa do Stripe" --> S[Stripe]
  L -- "levantamento (payout)" --> B["Banco da loja"]
```

> **Atenção às margens.** A taxa do Stripe incide sobre os 28,99 €, mas sai dos 5,24 € da plataforma. Em pedidos pequenos, a comissão pode não chegar para a taxa. Defina uma comissão mínima (exercício 1).

### Reutilizar um pagamento em aberto

Se o cliente voltar ao checkout, reutiliza-se o PaymentIntent pendente, mas só se o destino e a comissão ainda forem os mesmos. Se a loja trocou de conta ou a comissão mudou, o antigo é cancelado e cria-se outro. A chave de idempotência inclui o número da tentativa: dois pedidos simultâneos dão o mesmo intent.

## 5.2 Reembolsos

Numa destination charge, o dinheiro já foi transferido para a loja. Para o devolver ao cliente sem a plataforma pagar do seu bolso:

```ts
// src/payments/payments.service.ts (refund)
const refundParams: Stripe.RefundCreateParams = {
  payment_intent: payment.stripe_payment_intent_id,
  metadata: { order_id: payment.order_id },
};
if (intent.transfer_data?.destination) {
  refundParams.reverse_transfer = true;                                   // a loja devolve a sua parte
  refundParams.refund_application_fee = intent.application_fee_amount !== null; // a plataforma devolve a comissão
}
await this.stripe.refunds.create(refundParams, { idempotencyKey: `refund-${payment.id}` });
```

| Opção | Efeito |
|-------|--------|
| `reverse_transfer: true` | Tira à loja a parte proporcional do que lhe foi transferido |
| `refund_application_fee: true` | A plataforma devolve a parte proporcional da comissão |
| Nenhuma | O reembolso sai todo do saldo da plataforma |

- **A taxa do Stripe não é devolvida** num reembolso. É um custo da plataforma.
- `charge_already_refunded` quer dizer que o pagamento já foi reembolsado no Dashboard. Trata-se como sucesso.

## 5.3 Disputas (chargebacks)

Numa destination charge, a plataforma é o comerciante. Uma disputa debita o **saldo da plataforma** (valor + taxa de disputa). Com `losses_collector: 'application'`, um saldo negativo da loja também é da plataforma.

Como recuperar da loja:
1. ouvir `charge.dispute.created`;
2. reverter a transferência à loja com `stripe.transfers.createReversal(transferId, { amount })`. O id da transferência está em `charge.transfer`;
3. se a disputa for ganha, transferir de novo.

O exercício 3 pede que implemente isto.

## 5.4 Separate charges and transfers: vários vendedores num pagamento

Quando um carrinho tem produtos de várias lojas, o pagamento é um só, mas o dinheiro vai para várias contas. A plataforma cobra e depois **transfere** a cada loja:

```ts
// 1) Cobrar, agrupando as transferências futuras
const intent = await stripe.paymentIntents.create(
  {
    amount: order.total,
    currency: 'eur',
    transfer_group: `order_${order.id}`,
    automatic_payment_methods: { enabled: true },
    metadata: { order_id: order.id },
  },
  { idempotencyKey: `order-${order.id}` },
);

// 2) Em payment_intent.succeeded: uma transferência por loja
for (const part of order.order_stores) {
  await stripe.transfers.create(
    {
      amount: part.subtotal - platformFee(part.subtotal, feePercent),
      currency: 'eur',
      destination: part.store.stripe_account_id,
      transfer_group: `order_${order.id}`,
      // Liga a transferência ao pagamento: não precisa de saldo disponível na plataforma
      // e o dinheiro fica disponível para a loja quando o do pagamento ficar
      source_transaction: intent.latest_charge as string,
      metadata: { order_id: order.id, store_id: part.store_id },
    },
    { idempotencyKey: `transfer-${order.id}-${part.store_id}` },
  );
}
```

```mermaid
sequenceDiagram
  autonumber
  actor C as Cliente
  participant A as API
  participant S as Stripe
  participant L1 as Loja A
  participant L2 as Loja B

  C->>A: Checkout (produtos da loja A e da loja B)
  A->>S: PaymentIntent (transfer_group order_123)
  C->>S: Paga 45,00 €
  S-->>A: payment_intent.succeeded
  A->>S: transfers.create (Loja A, source_transaction)
  S->>L1: 19,00 €
  A->>S: transfers.create (Loja B, source_transaction)
  S->>L2: 23,75 €
  Note over A,S: A plataforma fica com o resto (comissões e portes)
```

| Regra | Porquê |
|-------|--------|
| Uma chave de idempotência por loja e pedido | Um webhook repetido não transfere duas vezes |
| `source_transaction` | A soma das transferências não pode passar o valor do pagamento, e o Stripe confirma isto |
| Transferir **depois** do `succeeded` (ou só na entrega) | O dinheiro pode ficar na plataforma até o pedido ser entregue |
| Reembolso = reembolso na plataforma + `transfers.createReversal` em cada loja | Não há `reverse_transfer` automático neste modelo |

## 5.5 Saldos e levantamentos

A carteira mostra três valores:

| Na carteira | No Stripe | O que é |
|-------------|-----------|---------|
| A receber | (na Coentros) | Vendas de pedidos ainda em curso |
| Em liquidação | `balance.pending` | Já transferido, ainda não libertado pelo Stripe (nas contas novas, cerca de 7 dias) |
| Pode levantar | `balance.available` (e `instant_available`) | Pronto para ir para o banco |

Os levantamentos são manuais (módulo 2) e feitos pela loja:

```ts
// src/payments/wallet.service.ts (createPayout), resumido
await this.prismaService.$transaction(async (tx) => {
  // Um levantamento de cada vez por loja: dois pedidos em paralelo não gastam o mesmo saldo
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${store.id}))`;
  const wallet = await this.loadWallet(accountId);
  // Já feito? (a resposta perdeu-se na rede e a app repetiu)
  const repeated = wallet.payouts.find((p) => p.metadata?.request_id === data.request_id);
  if (repeated) return this.toWithdrawal(repeated);
  if (data.amount_cents > (instant ? wallet.instant : wallet.available)) throw insufficient();
  return this.stripe.payouts.create(
    { amount: data.amount_cents, currency: 'eur', method, destination, metadata: { request_id: data.request_id } },
    { stripeAccount: accountId, idempotencyKey: `store-payout-${accountId}-${data.request_id}` },
  );
});
```

- O `request_id` (um UUID gerado pela app) torna o levantamento idempotente de ponta a ponta.
- Os **levantamentos instantâneos** só se ligam (`INSTANT_PAYOUTS_ENABLED=true`) depois de o Stripe aumentar o limite diário da plataforma. Têm taxa e um mínimo, e precisam de uma conta bancária que os aceite.
- Uma carteira com requisitos em atraso deixa de poder levantar: `payouts` passa a `restricted` (módulo 3).

## Exercícios

1. **Comissão mínima.** Acrescente `PLATFORM_FEE_MIN_CENTS` e garanta que `application_fee_amount` nunca fica abaixo dele nem acima do total. Testes primeiro.
2. **Reembolso parcial.** Hoje, um reembolso parcial não muda o pedido. Implemente a devolução de um produto: valor parcial, `reverse_transfer` e `refund_application_fee` proporcionais. Confirme no Dashboard de teste quanto saiu da loja e quanto saiu da plataforma.
3. **Disputas.** Trate `charge.dispute.created` (reverter a transferência à loja e registar na auditoria) e `charge.dispute.closed` (transferir de novo se for ganha). Pense na idempotência.
4. **Carrinho com várias lojas.** Implemente a secção 5.4 numa branch: modelo (`Transfer` com `store_id`, `stripe_transfer_id`, `amount`), webhook, reembolso com reversões. É a base do projeto final.
5. **Dinheiro retido até à entrega.** Com separate charges and transfers, mova as transferências do `payment_intent.succeeded` para o momento em que o pedido passa a "entregue". Que riscos aparecem (prazo para transferir, saldo da plataforma, reembolsos antes da entrega)?

## Fontes

- [Destination charges](https://docs.stripe.com/connect/destination-charges)
- [Separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers)
- [Disputas no Connect](https://docs.stripe.com/connect/disputes)
- [Payouts para contas conectadas](https://docs.stripe.com/connect/payouts-connected-accounts)
- [Instant Payouts](https://docs.stripe.com/connect/instant-payouts)
