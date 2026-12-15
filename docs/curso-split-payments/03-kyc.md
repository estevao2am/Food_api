# Módulo 3: Sistema de KYC

**Objetivos:**
- ler o que o Stripe pede a cada conta;
- transformá-lo num estado simples para o vendedor e para a administração;
- avisar o vendedor só quando é preciso;
- deixar rasto de tudo.

## 3.1 Como o Stripe verifica um vendedor

O KYC (*Know Your Customer*) é feito pelo Stripe, por fases:

1. **Ao criar a conta**, com os dados escritos (nome, data de nascimento, morada, NIF). Na maioria dos casos isto chega para começar a receber.
2. **Documento de identificação**, quando a verificação automática falha (ex.: o nome não bate com o NIF).
3. **Mais dados ao atingir volumes**: a partir de certos montantes recebidos, o Stripe pode pedir o documento ou o comprovativo de morada, mesmo a quem já foi verificado.
4. **Revisões pontuais**, por risco ou por obrigação legal.

Quando um pedido fica por cumprir até ao prazo, o Stripe **suspende as transferências e os levantamentos** dessa conta. O dinheiro não se perde, mas fica parado até o vendedor enviar o que falta.

Os clientes que compram não passam por KYC. O pagamento com cartão já tem as suas próprias verificações (3-D Secure).

## 3.2 Ler os requisitos (Accounts v2)

Num `retrieve` com `include: ['configuration.recipient', 'requirements']`, a conta traz:

```jsonc
{
  "requirements": {
    "entries": [
      {
        "awaiting_action_from": "user",          // "user" = o vendedor, "stripe" = está com o Stripe
        "description": "identity.individual.documents.secondary_verification.front_back.front",
        "minimum_deadline": { "status": "currently_due" }, // currently_due | past_due | eventually_due
        "errors": [{ "code": "verification_document_expired", "description": "…" }]
      }
    ]
  },
  "configuration": {
    "recipient": {
      "capabilities": {
        "stripe_balance": {
          "stripe_transfers": { "status": "restricted", "status_details": [{ "code": "requirements_past_due", "resolution": "provide_info" }] },
          "payouts":          { "status": "active", "status_details": [] }
        }
      }
    }
  }
}
```

| Campo | Significado |
|-------|-------------|
| `awaiting_action_from` | Quem tem de agir. Só os `user` se mostram ao vendedor |
| `description` | O caminho do campo em falta: é por aqui que se sabe o que pedir |
| `minimum_deadline.status` | `currently_due` / `past_due`: já faz falta. `eventually_due`: só a partir de um certo volume |
| `errors[].code` | Porque é que algo foi recusado (documento ilegível, expirado, dados que não batem…) |
| capacidade `status` | `active`, `pending`, `restricted`, `rejected` ou `unsupported` |
| `status_details[].resolution` | `provide_info` (o vendedor resolve), `contact_stripe` ou `no_resolution` (só o suporte do Stripe) |

## 3.3 Do caminho do campo ao que o vendedor vê

```ts
// src/payments/connect-account.ts
const requirementOf = (description: string): WalletRequirement => {
  // O comprovativo de morada é o documento "secundário" da pessoa
  if (/secondary_verification|proof_of_address/.test(description)) return 'address_document';
  if (/documents|verification/.test(description)) return 'identity_document';
  if (/bank_account|external_account|outbound_destination|payout/.test(description)) return 'bank_account';
  if (description.includes('terms_of_service')) return 'terms';
  if (description.startsWith('identity.individual')) return 'personal_details';
  return 'other';
};
```

A ordem importa: `secondary_verification` também contém `verification`, por isso o comprovativo de morada tem de ser testado primeiro. Há um teste para isto em `connect-account.spec.ts`.

Os erros do Stripe vêm em inglês. Ao vendedor mostra-se só o essencial (`problemOf`):

| Códigos | Mensagem |
|---------|----------|
| `verification_document_*` | "O documento enviado não foi aceite. Envie outra foto, nítida, a cores e com o documento inteiro." |
| outros `verification_*` | "Não foi possível confirmar a sua identidade com os dados indicados…" |
| qualquer outro | "Há dados que não foram aceites. Verifique-os e envie outra vez." |

## 3.4 A máquina de estados da carteira

O Stripe tem dezenas de combinações. O vendedor e a administração precisam de seis estados:

```mermaid
stateDiagram-v2
  [*] --> NOT_STARTED
  NOT_STARTED --> PENDING: ativa a carteira
  PENDING --> VERIFIED: Stripe confirma (transfers + payouts ativos)
  PENDING --> ACTION_REQUIRED: Stripe pede dados já
  ACTION_REQUIRED --> PENDING: vendedor envia, Stripe está a ver
  ACTION_REQUIRED --> VERIFIED: aceite
  VERIFIED --> ACTION_REQUIRED: novo pedido (volume, revisão, documento expirado)
  VERIFIED --> RESTRICTED: suspensa (contact_stripe / no_resolution)
  PENDING --> RESTRICTED
  RESTRICTED --> VERIFIED: suporte do Stripe resolve
  VERIFIED --> CLOSED
  RESTRICTED --> CLOSED
  CLOSED --> [*]
```

```ts
// src/payments/connect-account.ts
export function walletStatus(account): WalletVerification {
  if (account.closed) return 'CLOSED';
  if (account.missing.length > 0 && account.urgent) return 'ACTION_REQUIRED';
  if (account.blocked) return 'RESTRICTED';
  if (acceptsOnlinePayments(account)) return 'VERIFIED';
  return 'PENDING';
}
```

**Decisões de desenho:**
- `ACTION_REQUIRED` ganha a `RESTRICTED`: se o vendedor pode resolver, diz-se o que fazer, em vez de mandar contactar o suporte.
- Algo pedido só "a partir de um certo volume" (`eventually_due`) não tira a carteira de `VERIFIED` e não incomoda o vendedor.
- "Suspensa" (`blocked`) só quando o motivo não é `provide_info`. Sem `status_details`, não se assume suspensão.

## 3.5 Quando pedir documentos ao vendedor

Na web, a carteira pede um documento quando:
- **ainda não foi enviado** (`documents_sent`): pede-se logo depois de ativar, mesmo antes de o Stripe o pedir;
- **ou** o Stripe o voltou a pedir, ou recusou o que foi enviado (está em `missing` e é urgente, ou há um `problem`).

Em ambos os casos, a conta não pode ser uma Express antiga: aí é o Stripe que pede os documentos.

```ts
// mister-fix-next: store-profile/dashboard/page.tsx
const canSendDocuments = !!account?.connected && !account.managed_by_stripe;
const requested = !!account?.urgent || !!account?.problem;
const identityRequested = requested && missing.includes('identity_document');
const addressRequested = requested && missing.includes('address_document');
const needsDocument = canSendDocuments && (identityRequested || !sent?.identity);
const needsAddress = canSendDocuments && (addressRequested || !sent?.address);
// Um de cada vez: primeiro a identificação, depois o comprovativo de morada
const documentStep = needsDocument ? 'document' : needsAddress ? 'address' : null;
```

O texto muda conforme o caso:
- **pedido pelo Stripe:** "Sem isso, deixa de poder receber e levantar";
- **por precaução:** "Assim, os pagamentos não param quando o processador de pagamentos os pedir".

## 3.6 Guardar o estado sem condições de corrida

O estado chega de três lados:
- o webhook do Stripe;
- o vendedor a abrir a carteira;
- a administração.

Dois podem chegar ao mesmo tempo. A gravação é **condicional**: só escreve quem viu o estado anterior, e só quem escreveu manda o email.

```ts
// src/payments/wallet-status.service.ts (apply), resumido
if (status === store.wallet_status && sameList(missing, store.wallet_missing)) {
  return { status, missing, changed: false };       // nada mudou: não escreve nem avisa
}
const { count } = await this.prismaService.store.updateMany({
  where: { id: store.id, wallet_status: store.wallet_status, wallet_missing: { equals: store.wallet_missing } },
  data: { wallet_status: status, wallet_missing: missing, wallet_checked_at: new Date() },
});
if (count === 0) return { status, missing, changed: false }; // outro pedido chegou primeiro
await this.record({ ..., action: status === 'CLOSED' ? 'account_closed' : 'status_changed' });
await this.notify(store, status, missing);
```

## 3.7 Avisos ao vendedor

| Email | Quando |
|-------|--------|
| `action_required` | A carteira passa a `ACTION_REQUIRED`, ou o Stripe pede algo **novo** (lista o que falta em português) |
| `verified` | Passa a `VERIFIED`, mas não na primeira leitura de lojas que já funcionavam (`wallet_checked_at` nulo) |
| `restricted` | Passa a `RESTRICTED` |

Um email que falha fica no log e não desfaz o novo estado, porque a carteira mostra o mesmo aviso. Quando algo deixa de faltar, não se manda email.

## 3.8 Auditoria

Cada ação na carteira fica em `wallet_audit_logs`. Lá ficam **referências**, nunca dados pessoais:

| Ação | Quem | `details` |
|------|------|-----------|
| `wallet_activated` | vendedor | `stripe_account_id`, `iban_last4`, `terms_accepted`, `user_agent` (+ `ip`) |
| `bank_account_changed` | vendedor | `iban_last4` |
| `identity_document_sent` / `address_document_sent` | vendedor | ids dos ficheiros no Stripe (`file_…`) e tipo (`png`, `pdf`) |
| `payout_requested` | vendedor | `payout_id`, `amount_cents`, `method`, `request_id` |
| `status_changed` / `account_closed` | stripe, vendedor ou admin | `from`, `to`, `missing` |
| `admin_viewed` / `admin_synced` | admin | — |

Um registo que falha não impede a ação: fica um erro no log.

## Exercícios

1. **Mapeamento.** Escreva testes para `requirementOf` com estes caminhos e corrija o que falhar:
   - `identity.individual.relationship.title`;
   - `configuration.recipient.default_outbound_destination`;
   - `identity.individual.documents.passport.files`.
2. **Novo estado.** O Stripe pediu algo que só será obrigatório daqui a 30 dias (`eventually_due` com prazo). Acrescente um aviso "a pedir em breve" à carteira, sem mudar o estado `VERIFIED`. Onde guardaria o prazo?
3. **Avisos.** Hoje não há email quando o vendedor envia um documento e o Stripe o recusa logo a seguir (o estado continua `ACTION_REQUIRED` e a lista não muda). Proponha uma regra baseada em `problem` e implemente-a com testes.
4. **Concorrência.** Explique, passo a passo, o que acontece quando dois webhooks do mesmo evento chegam ao mesmo tempo. Que teste em `wallet-status.service.spec.ts` cobre isto?
5. **Retenção.** Durante quanto tempo guardaria os registos de auditoria? Justifique com o módulo 7.

## Fontes

- [Verificação de contas conectadas](https://docs.stripe.com/connect/identity-verification)
- [Requisitos e capacidades em Accounts v2](https://docs.stripe.com/connect/accounts-v2)
- [Testar a verificação no Connect](https://docs.stripe.com/connect/testing)
