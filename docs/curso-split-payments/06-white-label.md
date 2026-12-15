# Módulo 6: White label

**Objetivos:**
- perceber o que significa o vendedor "não ver o Stripe";
- saber o que o Stripe continua a mostrar, mesmo assim;
- conhecer as alternativas quando construir tudo à mão não compensa.

## 6.1 O que o vendedor vê na Coentros

| Momento | O vendedor vê | O Stripe |
|---------|---------------|----------|
| Ativar a carteira | Formulário Coentros (dados, IBAN, termos) | Recebe os dados pela API |
| Enviar documentos | Modal Coentros (câmara ou PDF) | Recebe os ficheiros pela API |
| Estado da verificação | "Carteira em verificação", "Confirme a sua morada"… | Requisitos e capacidades, traduzidos pela API |
| Avisos | Emails Coentros (`MailService.sendWalletUpdate`) | Em regra não contacta o vendedor: a plataforma é que recolhe os requisitos |
| Saldo e levantamentos | Carteira Coentros | Saldo e payouts da conta da loja |
| Painel Stripe | **Não existe** (`dashboard: 'none'`) | — |

A interface é toda da plataforma. A responsabilidade também: se a plataforma não avisar o vendedor de que falta um documento, ninguém avisa.

## 6.2 O que não se esconde

- **Os termos do Stripe.** O vendedor aceita o Acordo de Conta Conectada do Stripe, e o formulário tem de o mostrar e ligar. White label não é anonimato.
- **O extrato do cliente.** Numa destination charge, o comerciante é a plataforma: o cliente vê o descritor da plataforma no extrato do cartão. Pode juntar-se um sufixo por pedido (`statement_descriptor_suffix`), dentro dos limites de caracteres do Stripe.
- **As páginas alojadas pelo Stripe**, se as usar (recibos enviados pelo Stripe, 3-D Secure). Configure o nome, o ícone e a cor da plataforma em Definições → Branding.
- **Pedidos legais e de suporte do Stripe.** Numa suspensão sem solução do lado do vendedor (`contact_stripe`), o caminho passa pelo suporte do Stripe, através da plataforma.

## 6.3 Três formas de fazer o onboarding

| | API própria (Coentros) | Componentes embutidos do Connect | Onboarding alojado (Account Links) |
|---|---|---|---|
| O vendedor sai da plataforma | Não | Não | **Sim** (página do Stripe) |
| Aspeto | 100 % próprio | Próprio dentro de limites (cores, fontes, raios) | Do Stripe, com o branding da plataforma |
| Quem acompanha requisitos novos | **A plataforma** (código, traduções, testes) | O componente | O Stripe |
| Documentos | A plataforma recebe e envia | O componente | O Stripe |
| Trabalho | Alto | Médio | Baixo |
| Quando usar | Experiência única, controlo total, equipa para manter | Quer white label sem manter os formulários | MVP, poucos vendedores |

**Componentes embutidos.** O backend cria uma *Account Session* para a conta da loja. O frontend mostra os componentes (onboarding, banner de avisos, saldos, levantamentos) com `@stripe/connect-js` / `@stripe/react-connect-js`:

```ts
// Esboço: confirme na documentação o suporte para contas v2 e os componentes disponíveis
const session = await stripe.accountSessions.create({
  account: store.stripe_account_id,
  components: {
    account_onboarding: { enabled: true },
    notification_banner: { enabled: true }, // avisa de requisitos novos, sem código próprio
    payouts: { enabled: true },
  },
});
return { client_secret: session.client_secret };
```

Uma estratégia mista também funciona:
- formulário próprio para o caso comum (o que a Coentros faz);
- o componente `notification_banner` para tudo o que o mapeamento (`requirementOf`) não cobre ou cai em `other`.

## 6.4 White label para várias marcas

Se a plataforma for oferecida a outras marcas (cada uma com o seu marketplace):

```mermaid
flowchart TB
  subgraph Plataforma
    API["API única"]
    T[(tenants)]
  end
  M1["marca-a.pt"] --> API
  M2["marca-b.pt"] --> API
  API --> T
  API -- "uma conta Stripe de plataforma" --> S[Stripe]
  S --> C1["Lojas da marca A (metadata.tenant_id = a)"]
  S --> C2["Lojas da marca B (metadata.tenant_id = b)"]
```

| Por marca | Onde |
|-----------|------|
| Domínio, logótipo, cores | Tabela `tenants`, resolvida pelo `Host` do pedido |
| Comissão | `tenants.fee_percent`, em vez de `PLATFORM_FEE_PERCENT` |
| Remetente e textos dos emails | `tenants.mail_from`, modelos por marca |
| Descritor no extrato | `statement_descriptor_suffix` por marca |
| Contas Stripe | `metadata.tenant_id` em cada conta e PaymentIntent, e filtros na administração |

A conta de plataforma e a responsabilidade perante o Stripe continuam a ser uma só. Se cada marca tiver de ser o comerciante, cada uma precisa da sua própria conta de plataforma.

## Exercícios

1. **Inventário.** Percorra a web da Coentros e liste todos os sítios onde aparece (ou devia aparecer) o nome do Stripe: termos, avisos de privacidade, mensagens de erro. Algum falta?
2. **Banner de avisos.** Implemente um endpoint `POST /payments/connect/account-session` com `notification_banner` e mostre-o na carteira só quando `missing` tem `other`.
3. **Descritor.** Acrescente `statement_descriptor_suffix` com o nome curto da loja aos PaymentIntents. Que limites de caracteres e de conteúdo tem?
4. **Multimarca.** Desenhe a migração Prisma para `tenants` e diga que consultas da administração (`adminList`) teriam de mudar.

## Fontes

- [Componentes embutidos do Connect](https://docs.stripe.com/connect/embedded-components)
- [Branding no Connect](https://docs.stripe.com/connect/customize-branding)
- [Descritores no extrato](https://docs.stripe.com/connect/statement-descriptors)
- [Tipos de acordo de serviço](https://docs.stripe.com/connect/service-agreement-types)
