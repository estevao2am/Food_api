# Módulo 8: Projeto final e entregáveis

Este módulo junta tudo:
- o painel de administração das carteiras;
- um carrinho com várias lojas;
- a checklist para pôr em produção.

## 8.1 Painel de administração (API pronta)

A API já tem os endpoints. Só a administração entra: emails em `ADMIN_EMAILS`, verificados na base de dados a cada pedido.

| Método | Rota | Para quê |
|--------|------|----------|
| `GET` | `/admin/wallets?status=ACTION_REQUIRED&page=1` | Lista (50 por página) e quantas carteiras há em cada estado |
| `GET` | `/admin/wallets/:storeId` | Detalhe: estado atual no Stripe e histórico. Fica registado como `admin_viewed` |
| `POST` | `/admin/wallets/:storeId/sync` | Ir buscar o estado ao Stripe agora (ex.: um webhook perdido) |

```bash
# Com ADMIN_EMAILS="admin@exemplo.pt" no .env e um token dessa conta
curl -H "Authorization: Bearer $TOKEN" "http://localhost:3001/admin/wallets?status=ACTION_REQUIRED"
```

```jsonc
{
  "counts": { "NOT_STARTED": 12, "PENDING": 3, "ACTION_REQUIRED": 2, "VERIFIED": 40, "RESTRICTED": 0, "CLOSED": 1 },
  "page": 1,
  "page_size": 50,
  "accounts": [
    {
      "store_id": "6f1c…",
      "store_name": "Padaria Artesanal",
      "owner_email": "loja@exemplo.pt",
      "stripe_account_id": "acct_…",
      "status": "ACTION_REQUIRED",
      "missing": ["address_document"],
      "checked_at": "2026-12-06T10:00:00.000Z"
    }
  ]
}
```

```jsonc
// GET /admin/wallets/:storeId
{
  "store_id": "6f1c…",
  "store_name": "Padaria Artesanal",
  "owner_email": "loja@exemplo.pt",
  "stripe_account_id": "acct_…",
  "live": {
    "status": "ACTION_REQUIRED",
    "transfers_enabled": true,
    "payouts_enabled": false,
    "missing": ["address_document"],
    "urgent": true,
    "problem": null,
    "blocked": false,
    "closed": false,
    "managed_by_stripe": false
  },
  "history": [
    { "actor": "stripe", "action": "status_changed", "details": { "from": "VERIFIED", "to": "ACTION_REQUIRED", "missing": ["address_document"] }, "created_at": "…" },
    { "actor": "seller", "action": "wallet_activated", "details": { "iban_last4": "1234", "terms_accepted": true }, "created_at": "…" }
  ]
}
```

### Entregável 1: a interface do painel (web)

Construa em `mister-fix-next` uma página `/dashboard/admin/wallets`:

1. **Contadores por estado** no topo. Ao clicar, filtra a lista (`?status=`).
2. **Lista** com loja, dono, estado (com cor), o que falta (em português, com o mesmo texto da carteira) e a última mudança. Paginação.
3. **Detalhe** (modal ou página):
   - o estado atual no Stripe;
   - a linha do tempo do histórico (ator, ação, quando);
   - o botão "Sincronizar com o Stripe".
4. **Sem dados pessoais** além do email do dono. Nada de NIF, IBAN ou documentos.
5. **Acesso:** a API responde 403 a quem não é administrador. A página mostra "Sem acesso" e o menu só mostra a entrada a quem tem acesso. Para isso, acrescente um `GET /users/me/admin`, ou devolva `is_admin` no perfil.

**Critérios de aceitação:**
- um não-administrador nunca vê dados (o teste é na API);
- sincronizar atualiza a linha sem recarregar a página;
- a lista aguenta 1000 lojas sem ficar lenta (paginação na API).

## 8.2 Entregável 2: carrinho com várias lojas

Hoje, um pedido é de uma só loja (destination charge). O projeto final é permitir **um pagamento com produtos de várias lojas**, com separate charges and transfers (módulo 5.4).

### Requisitos

1. **Modelo:** tabela `Transfer` (`order_store_id`, `store_id`, `stripe_transfer_id`, `amount`, `status`, `reversed_amount`).
2. **Pagamento:** um PaymentIntent sem `transfer_data`, com `transfer_group = order_<id>`.
3. **Divisão:** em `payment_intent.succeeded`, uma transferência por loja:
   - `source_transaction` = `latest_charge`;
   - valor = subtotal da loja − comissão;
   - os portes ficam na plataforma (ou com a loja que envia: decida e justifique).
4. **Idempotência:** chave `transfer-<order>-<store>`. Um webhook repetido não cria transferências novas (teste).
5. **Reembolso total:** reembolso na plataforma + `transfers.createReversal` em cada transferência.
6. **Reembolso de uma só loja:** reembolso parcial do valor dessa loja + reversão só da transferência dela.
7. **Lojas sem carteira ativa:** o checkout recusa o carrinho (`storeAcceptsOnlinePayments` em todas as lojas).
8. **Carteira:** "A receber" e "Em liquidação" continuam certos para cada loja.
9. **Auditoria:** cada transferência e cada reversão ficam registadas.

### Diagrama a entregar

Um diagrama de sequência (Mermaid) do pagamento ao levantamento, com os casos de reembolso.

### Critérios de avaliação

| Critério | Peso |
|----------|------|
| Correção do dinheiro: a soma das transferências + a parte da plataforma = o total pago, em todos os casos de teste | 30 % |
| Idempotência e concorrência (webhooks repetidos, dois reembolsos em paralelo) | 20 % |
| Testes (unitários + um fluxo ponta a ponta em modo de teste) | 20 % |
| Segurança e RGPD (nada de dados pessoais novos guardados, logs limpos) | 15 % |
| Clareza (código, diagrama, README da funcionalidade) | 15 % |

## 8.3 Entregável 3: checklist de produção

Antes de ligar as chaves *live*:

**Stripe**
- [ ] Connect ativo em modo live, com o perfil da plataforma completo (atividade, site, apoio ao cliente).
- [ ] Branding (nome, ícone, cor) e descritor no extrato configurados.
- [ ] Dois destinos de eventos em live:
  - pagamentos (snapshot, a sua conta);
  - contas (thin, a sua conta, `v2.core.account*`).

  Os dois segredos `whsec_` estão no gestor de segredos.
- [ ] Chave restrita com as permissões mínimas.
- [ ] Métodos de pagamento ligados (cartão, MB WAY…) e testados.
- [ ] Limite de Instant Payouts pedido ao Stripe, se for para usar (`INSTANT_PAYOUTS_ENABLED`).

**API**
- [ ] `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `ADMIN_EMAILS`, `FRONTEND_URL` e `PLATFORM_FEE_PERCENT` definidos.
- [ ] `npx prisma migrate deploy` corrido (inclui `wallet_kyc`).
- [ ] Logs sem dados pessoais e alertas para erros de webhook e `refund.failed`.
- [ ] Limites de pedidos nos endpoints de carteira, documentos e levantamentos.

**Produto e legal**
- [ ] O formulário da carteira mostra e liga os termos do Stripe. O aceite é explícito.
- [ ] O aviso de privacidade fala do Stripe, do KYC e dos prazos de conservação.
- [ ] Os emails da carteira foram revistos (`action_required`, `verified`, `restricted`).
- [ ] Há um processo para carteiras `RESTRICTED`: quem contacta o Stripe e quem fala com o vendedor.

**Ensaio final em modo de teste**
- [ ] Ativar uma carteira → `PENDING` → `VERIFIED` (com email).
- [ ] Forçar um documento recusado → `ACTION_REQUIRED` (com email) → enviar outro → `VERIFIED`.
- [ ] Pedido pago → loja recebe 2375 de 2899 (exemplo do módulo 5) → reembolso → loja e plataforma devolvem a sua parte.
- [ ] Levantamento normal e levantamento repetido com o mesmo `request_id` (um só payout).
- [ ] Desligar o webhook, mudar o estado no Stripe e sincronizar pela administração.

## 8.4 Exercícios de revisão

1. Explique a diferença entre `application_fee_amount` numa destination charge e o "resto que não se transfere" em separate charges and transfers. Quando é que cada um aparece no relatório de taxas do Stripe?
2. Uma loja com 300 € em liquidação passa a `ACTION_REQUIRED` com `past_due`. O que acontece às vendas novas, ao saldo e aos levantamentos? O que vê o vendedor na Coentros?
3. Porque é que o webhook das contas responde 500 (e não 200) quando o `retrieve` ao Stripe falha?
4. Desenhe o que mudaria para aceitar vendedores fora de Portugal (país, moeda, NIF ou outro número fiscal, documentos aceites).

## Fontes

- [Checklist de lançamento do Connect](https://docs.stripe.com/connect/go-live-checklist)
- [Separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers)
- [Destinos de eventos](https://docs.stripe.com/event-destinations)
