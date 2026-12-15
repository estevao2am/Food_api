# Curso: Split Payments com Stripe Connect (contas sem painel, o antigo "Custom")

Curso técnico e prático para construir um marketplace que:

- recebe pagamentos em nome de vendedores;
- divide o dinheiro entre o vendedor e a plataforma;
- paga a cada vendedor;
- faz a verificação de identidade (KYC) **dentro da plataforma**, sem o vendedor ver o Stripe.

O exemplo real é a **API da Coentros** (NestJS 11 + Prisma 7 + Stripe Node SDK 23). Tudo o que o curso mostra existe neste repositório e tem testes. Os exercícios partem desse código.

> Versão da API do Stripe usada: a que o SDK `stripe@23` fixa (`2026-09-30.endive`). Accounts v2 é recente e algumas partes podem mudar. Confirme sempre na documentação oficial antes de pôr em produção (links em cada módulo).

## A quem se destina

Programadores backend ou fullstack que já usam TypeScript e APIs REST. Não é preciso experiência anterior com Stripe Connect.

## Antes de começar

1. Uma conta Stripe em **modo de teste**, com o Connect ativo (Dashboard → Connect → Começar).
2. Node 22+, PostgreSQL e o [Stripe CLI](https://docs.stripe.com/stripe-cli) 1.53 ou mais recente.
3. Na pasta da API:

   ```bash
   cp .env.example .env          # preencher STRIPE_SECRET_KEY, os dois whsec_ e ADMIN_EMAILS
   npm install
   npx prisma migrate deploy && npx prisma generate
   npm run start:dev
   ```

4. Os testes do curso correm com `npx jest src/payments src/users`.

## Módulos

| # | Módulo | O que se constrói |
|---|--------|-------------------|
| 1 | [Arquitetura de um marketplace com Connect](./01-arquitetura.md) | Papéis, tipos de conta (v1 → Accounts v2), tipos de cobrança e modelo de dados |
| 2 | [Onboarding do vendedor](./02-onboarding.md) | Formulário próprio, criação da conta v2 com `dashboard: 'none'`, IBAN, termos, documento de identificação e comprovativo de morada |
| 3 | [Sistema de KYC](./03-kyc.md) | Leitura dos requisitos, máquina de estados da carteira, avisos ao vendedor e auditoria |
| 4 | [Integração Connect e webhooks](./04-integracao-connect.md) | Os dois destinos de eventos (snapshot e thin), idempotência e reconciliação |
| 5 | [Split payments](./05-split-payments.md) | Destination charges, comissões, reembolsos, disputas, cobranças e transferências separadas, levantamentos |
| 6 | [White label](./06-white-label.md) | O que o vendedor vê e o que o Stripe continua a mostrar, alternativas (componentes embutidos, onboarding alojado) |
| 7 | [Segurança e RGPD](./07-seguranca-rgpd.md) | Minimização de dados, documentos, ameaças e controlos |
| 8 | [Projeto final e entregáveis](./08-projeto-final.md) | Painel de administração, carrinho com vários vendedores e checklist de produção |

Cada módulo acaba com **exercícios**. O módulo 8 junta tudo num projeto final.

## Do curso para o código

| Conceito | Onde está |
|----------|-----------|
| Criar e atualizar a conta da loja (Accounts v2) | [`src/payments/wallet.service.ts`](../../src/payments/wallet.service.ts) (`createStoreAccount`, `activateWallet`) |
| Ler requisitos e capacidades, estado da carteira | [`src/payments/connect-account.ts`](../../src/payments/connect-account.ts) (`retrieveStoreAccount`, `walletStatus`) |
| Validar documentos antes de os enviar | [`src/payments/document-check.ts`](../../src/payments/document-check.ts) |
| Envio dos documentos (identidade e morada) | `WalletService.uploadDocument` |
| Webhook das contas (eventos thin v2), avisos e auditoria | [`src/payments/wallet-status.service.ts`](../../src/payments/wallet-status.service.ts) |
| Webhook dos pagamentos (eventos snapshot v1) | [`src/payments/payments.service.ts`](../../src/payments/payments.service.ts) (`handleWebhook`) |
| Destination charge e reembolso | `PaymentsService.ensureIntent` e `PaymentsService.refund` |
| Comissão da plataforma | [`src/payments/platform-fee.ts`](../../src/payments/platform-fee.ts) |
| Levantamentos | `WalletService.createPayout` |
| Administração das carteiras | [`src/payments/admin-wallets.controller.ts`](../../src/payments/admin-wallets.controller.ts), [`src/users/admin.guard.ts`](../../src/users/admin.guard.ts) |
| Modelo de dados | [`prisma/schema.prisma`](../../prisma/schema.prisma) (`Store.wallet_*`, `WalletAuditLog`, `Payment`) |
| Formulários do vendedor (web) | `mister-fix-next/src/components/app/WalletForms.tsx` |

## Convenções

- Os valores andam sempre em **cêntimos**, como inteiros (`2899` = 28,99 €). Nunca se usam decimais para dinheiro.
- "Custom" é o nome antigo (v1). No Accounts v2 já não há tipos de conta: o mesmo resultado consegue-se com `dashboard: 'none'` e com a plataforma responsável pelas taxas e pelas perdas. O módulo 1 explica a correspondência.
- O Stripe é a **fonte de verdade** sobre o estado de uma conta. A plataforma guarda uma cópia, para mostrar e para saber quando mudou.

## Avisos (leia antes de começar)

- **A validação da plataforma não substitui a verificação do Stripe.** A Coentros só confirma que um ficheiro é legível e do tipo certo. Quem confirma a identidade é o Stripe.
- **Não há vendedores anónimos para o Stripe.** Mesmo em white label, o vendedor aceita o Acordo de Conta Conectada do Stripe e os dados dele chegam ao Stripe. O que se esconde é a interface, não a relação.
- **O aceite dos termos tem de ser real.** A plataforma regista data, IP e browser em nome do vendedor. Isso só vale se o vendedor viu e aceitou os termos no formulário.
- **Comprovativos de morada com menos de 6 meses.** É uma regra do Stripe, e os mais antigos são recusados.
- **Accounts v2 pode estar parcialmente em pré-visualização.** Fixe a versão da API e acompanhe o changelog do Stripe.
