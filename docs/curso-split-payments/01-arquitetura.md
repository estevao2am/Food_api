# Módulo 1: Arquitetura de um marketplace com Stripe Connect

**Objetivos:** perceber quem é quem num marketplace, porque é preciso o Connect, que conta criar para cada vendedor e que tipo de cobrança usar.

## 1.1 Os três papéis

| Papel | Na Coentros | No Stripe |
|-------|-------------|-----------|
| Plataforma | A Coentros (API + web) | A conta Stripe principal (a "plataforma") |
| Vendedor | Uma loja ou restaurante | Uma **conta conectada** (`acct_…`), uma por loja |
| Cliente | Quem compra | Paga com cartão, MB WAY, etc. Não precisa de conta no Stripe |

Receber dinheiro de clientes para o entregar a terceiros é um serviço de pagamento regulado (na UE, pela PSD2). Com o Connect, quem guarda os fundos e verifica os vendedores é o Stripe, que é a entidade licenciada. A plataforma orquestra: decide quanto vai para quem e quando.

## 1.2 Que conta criar para cada vendedor

### O modelo antigo (v1): Standard, Express e Custom

| Tipo v1 | Painel do vendedor | Quem recolhe os dados (KYC) | Quem responde por perdas |
|---------|--------------------|------------------------------|--------------------------|
| Standard | Painel Stripe completo | Stripe | Vendedor |
| Express | Painel Stripe simplificado | Stripe (onboarding alojado) | Plataforma |
| **Custom** | **Nenhum**: a plataforma faz toda a interface | **Plataforma**, pela API | Plataforma |

### O modelo atual (Accounts v2): configurações em vez de tipos

O Stripe já não aceita contas novas por tipo. Uma conta v2 descreve-se pelo que pode fazer e por quem é responsável:

- `dashboard`: `full`, `express` ou `none`. É o painel a que o vendedor tem acesso.
- `defaults.responsibilities`:
  - `fees_collector`: quem paga as taxas do Stripe;
  - `losses_collector`: quem cobre os saldos negativos (reembolsos e disputas sem saldo).
- `configuration`: o que a conta faz.
  - `merchant`: cobra diretamente aos clientes;
  - `recipient`: recebe transferências da plataforma;
  - `customer`: é cliente da plataforma.

**O equivalente a "Custom":** `dashboard: 'none'` + `fees_collector: 'application'` + `losses_collector: 'application'`. Com isto, o Stripe espera que seja a plataforma a recolher os requisitos (`requirements_collector` passa a `application`). Esse campo não se escolhe: é o resultado das outras opções.

A Coentros usa a configuração **`recipient`** com a capacidade `stripe_balance.stripe_transfers`. A loja recebe transferências da plataforma (o valor das vendas) e levanta-as para o banco. Para pedir esta capacidade, o Stripe exige painel `none` ou `express` e a plataforma responsável pelas taxas e pelas perdas.

```ts
// src/payments/wallet.service.ts (createStoreAccount), resumido
const params: Stripe.V2.Core.AccountCreateParams = {
  contact_email: store.owner.email,
  display_name: store.name,
  dashboard: 'none',                       // white label: sem painel Stripe
  identity: { country: 'PT', entity_type: 'individual', individual, attestations },
  defaults: {
    currency: 'eur',
    locales: ['pt-PT'],
    responsibilities: {
      fees_collector: 'application',       // as taxas do Stripe saem da plataforma
      losses_collector: 'application',     // a plataforma responde por saldos negativos
    },
  },
  configuration: {
    recipient: {
      capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
    },
  },
  metadata: { store_id: store.id },
};
```

> As contas Express antigas continuam a funcionar (`managedByStripe` em `connect-account.ts`). Nelas, é o Stripe que pede os dados, e a API não pode mudar o IBAN.

## 1.3 Os três tipos de cobrança

| | Direct charge | **Destination charge** | Separate charges and transfers |
|---|---|---|---|
| Quem cobra ao cliente | A conta do vendedor | A plataforma | A plataforma |
| Comerciante perante o cliente | O vendedor | A plataforma | A plataforma |
| Como chega ao vendedor | Já é dele | Transferência automática (`transfer_data.destination`) | Transferências feitas pela plataforma (`transfers.create`) |
| Comissão da plataforma | `application_fee_amount` | `application_fee_amount` | Fica com o que não transfere |
| Vários vendedores num pagamento | Não | Não (um destino) | **Sim** |
| Precisa de configuração `merchant` | Sim | Não | Não |
| Usado na Coentros | Não | **Sim** (um pedido = uma loja) | Exercício do projeto final |

**Regra prática:**
- um vendedor por pagamento: destination charge;
- vários vendedores no mesmo carrinho, ou dinheiro retido até a entrega: separate charges and transfers;
- o vendedor é o comerciante e tem o seu próprio painel: direct charge (fora do âmbito deste curso).

## 1.4 Arquitetura da Coentros

```mermaid
flowchart LR
  subgraph Cliente
    B[Browser / App]
  end
  subgraph Coentros
    W["Web (Next.js)"]
    A["API (NestJS)"]
    DB[(PostgreSQL)]
  end
  subgraph Stripe
    P[Conta da plataforma]
    C["Contas das lojas (acct_…)"]
    E1["Destino de eventos v1 (snapshot)"]
    E2["Destino de eventos v2 (thin)"]
  end

  B --> W --> A
  A <--> DB
  A -- "PaymentIntents, refunds" --> P
  A -- "accounts v2, files, payouts" --> C
  P -- "transfer_data.destination" --> C
  E1 -- "POST /payments/webhook" --> A
  E2 -- "POST /payments/webhook/connect" --> A
```

**Princípios que se repetem no curso:**

1. **O Stripe é a fonte de verdade.** A base de dados guarda uma cópia (`wallet_status`, `wallet_missing`) para mostrar, filtrar e saber quando mudou. Num evento, vai-se sempre buscar o estado atual da conta, em vez de confiar no evento.
2. **Tudo é idempotente.** Há chaves de idempotência em cada chamada que cria algo no Stripe. Os webhooks podem chegar duas vezes, e a segunda não muda nada.
3. **Os dados pessoais ficam no Stripe.** A Coentros não guarda o NIF, o IBAN completo nem os documentos (módulo 7).
4. **Valores em cêntimos.** Os arredondamentos fazem-se num só sítio (`platformFee`).

## 1.5 Modelo de dados

```mermaid
erDiagram
  User ||--o{ Store : "é dono de"
  Store ||--o{ WalletAuditLog : "histórico da carteira"
  Store ||--o{ OrderStore : "vende em"
  Order ||--o{ Payment : "pago por"

  Store {
    string stripe_account_id "acct_… (único)"
    enum wallet_status "NOT_STARTED | PENDING | ACTION_REQUIRED | VERIFIED | RESTRICTED | CLOSED"
    string wallet_missing "lista: o que o Stripe pede"
    datetime wallet_checked_at "última vez que o estado mudou"
  }
  WalletAuditLog {
    string actor "seller | stripe | admin"
    string action "wallet_activated, status_changed…"
    json details "só referências, nunca dados pessoais"
    string ip "do aceite dos termos"
  }
  Payment {
    string stripe_payment_intent_id
    int platform_fee "cêntimos"
    int seller_amount "cêntimos"
    enum status "PENDING | SUCCEEDED | REFUNDED…"
  }
```

## Exercícios

1. **Tipos de conta.** Para cada cenário, diga que `dashboard`, `responsibilities` e `configuration` usaria, e porquê.
   - (a) Uma app de explicadores que paga aos explicadores todas as semanas.
   - (b) Um SaaS de faturação em que cada cliente já tem o seu negócio e quer ver o painel Stripe.
   - (c) Um marketplace de artesanato em que um carrinho tem peças de várias lojas.
2. **Tipo de cobrança.** A Coentros quer passar a permitir carrinhos com produtos de duas lojas. Explique porque é que a destination charge deixa de servir e o que muda no modelo de dados (`Payment`, `OrderStore`).
3. **Leitura de código.** Em `createStoreAccount`, porque é que a chave de idempotência inclui o `updated_at` da loja e um *fingerprint* dos dados? O que aconteceria com uma chave só com `store.id`?
4. **Discussão.** Que riscos assume a plataforma ao escolher `losses_collector: 'application'`? Que mecanismos (módulo 5) os reduzem?

## Fontes

- [Accounts v2](https://docs.stripe.com/connect/accounts-v2)
- [Tipos de cobrança no Connect](https://docs.stripe.com/connect/charges)
- [API v2: Accounts](https://docs.stripe.com/api/v2/core/accounts)
