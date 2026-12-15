# Módulo 7: Segurança e RGPD

**Objetivos:**
- tratar dados de identidade e dinheiro de terceiros com o mínimo de risco;
- cumprir o RGPD;
- conhecer as ameaças típicas de um marketplace.

> Este módulo é técnico, não é aconselhamento jurídico. O aviso de privacidade, as bases legais e os prazos de conservação devem ser validados por quem trata da proteção de dados na empresa (DPO ou jurista).

## 7.1 Minimização: o que fica onde

| Dado | Na Coentros | No Stripe |
|------|-------------|-----------|
| Nome, email do vendedor | Sim (conta do utilizador) | Sim |
| Data de nascimento, morada, NIF | **Não**: passa pela API e vai para o Stripe | Sim |
| IBAN | **Só os últimos 4 dígitos** (na auditoria) | Sim |
| Documento de identificação, comprovativo de morada | **Não**: em memória, só durante o pedido | Sim (ficheiros `file_…`) |
| Estado da verificação | Sim (`wallet_status`, `wallet_missing`) | Sim (fonte de verdade) |
| IP e browser do aceite dos termos | Sim (auditoria) | Sim (`attestations`) |
| Dados do cartão do cliente | **Nunca** (Payment Element / PaymentIntents) | Sim |

O que não se guarda não se perde numa fuga, não se tem de proteger e não entra em pedidos de acesso.

## 7.2 Documentos

- **Só em memória:** `multer.memoryStorage()`, até 10 MB, tipos `image/jpeg`, `image/png` e `application/pdf`. Nada vai para disco nem para o Cloudinary.
- **Validados pelos bytes**, não pelo nome nem pelo tipo que o browser declara (`document-check.ts`).
- **Nunca nos logs:** nem o conteúdo, nem o nome original do ficheiro. A auditoria guarda o id `file_…` e o tipo (`png`/`pdf`).
- **Enviados em nome da conta da loja** (`stripeAccount`), que é de quem é o documento.

## 7.3 Bases legais e transparência (RGPD)

| Tratamento | Base legal provável (art. 6.º RGPD) |
|------------|-------------------------------------|
| Dados para criar a carteira e pagar ao vendedor | Execução do contrato, alínea b) |
| Verificação de identidade (KYC, prevenção do branqueamento de capitais) | Obrigação legal, alínea c), cumprida pelo Stripe como entidade regulada |
| Registo de auditoria (quem fez o quê) | Interesse legítimo (segurança, prova), alínea f) |
| Avisos por email sobre a carteira | Execução do contrato |

- **Informação (art. 13.º):** o aviso de privacidade tem de dizer ao vendedor:
  - que os dados vão para o Stripe e para que servem;
  - onde está a política de privacidade do Stripe;
  - quanto tempo guarda a plataforma o que guarda.
- **Papéis:** confirme no acordo de tratamento de dados (DPA) e nos termos do Connect em que qualidade o Stripe trata cada dado (responsável ou subcontratante). Na verificação de identidade, o Stripe atua normalmente como responsável, por obrigação legal própria.
- **Transferências internacionais:** o Stripe tem entidades na UE e mecanismos para transferências. Refira-os no aviso de privacidade.

## 7.4 Direitos do titular

| Direito | Na plataforma | Limites |
|---------|---------------|---------|
| Acesso | Exportar a conta, as lojas, as encomendas e os registos de auditoria do vendedor | — |
| Retificação | Formulário da carteira (os dados vão de novo para o Stripe) | — |
| Apagamento | Apagar a conta e as lojas. Hoje, `wallet_audit_logs` apaga-se em cascata com a loja | Obrigações legais (faturação, prevenção do branqueamento) podem impor conservação, no Stripe e na plataforma |
| Portabilidade | Exportação em JSON | — |

**Discussão:** apagar a auditoria com a loja (`onDelete: Cascade`) é bom para a minimização, mas perde-se a prova de quando e de onde o vendedor aceitou os termos. O exercício 3 pede uma alternativa (pseudonimizar e guardar durante um prazo).

## 7.5 Controlos de segurança na Coentros

| Controlo | Onde |
|----------|------|
| Assinatura dos webhooks sobre o corpo original | `rawBody: true`, `constructWebhookEvent`, `parseEventNotification` |
| Segredos separados por destino de eventos | `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET` |
| Idempotência em tudo o que cria dinheiro ou contas | `idempotencyKey` em PaymentIntents, refunds, payouts e contas |
| Um levantamento de cada vez por loja | `pg_advisory_xact_lock` em `createPayout` |
| Gravação condicional do estado | `updateMany` com o estado anterior em `apply` |
| Administração por lista de emails, verificada a cada pedido | `AdminGuard` + `ADMIN_EMAILS` (vazio = ninguém) |
| Acesso da administração registado | `admin_viewed`, `admin_synced` |
| A administração não vê dados pessoais | `adminDetail` mostra estado, requisitos e histórico. O NIF, o IBAN e os documentos ficam no Stripe |
| Validação de entrada | DTOs com `class-validator`, NIF, IBAN, idade, ficheiros |
| Erros sem detalhes internos | `errorBody(code, message)` com mensagens para o utilizador |

**Também a ter em produção:**
- **chave restrita** do Stripe (só os recursos que a API usa), rodada periodicamente;
- segredos num gestor de segredos, não no repositório;
- HTTPS em todo o lado;
- limites de pedidos nos endpoints de carteira e de documentos;
- alertas para `refund.failed` e para picos de `ACTION_REQUIRED`.

## 7.6 Ameaças típicas de um marketplace

| Ameaça | Exemplo | Mitigações |
|--------|---------|------------|
| Tomada de conta e troca do IBAN | Alguém entra na conta do vendedor, muda o IBAN e levanta o saldo | Pedir de novo a palavra-passe ou um código antes de mudar o IBAN, **email ao vendedor quando o IBAN muda**, adiar levantamentos durante 24–72 h depois da mudança |
| Vendedor fraudulento | Cria a loja, vende, recebe e desaparece | KYC do Stripe, saldo em liquidação, dinheiro retido até à entrega (módulo 5), `losses_collector` e reversões |
| Webhook forjado | `POST` falso a dizer "pagamento recebido" | Assinatura obrigatória e ir buscar o estado ao Stripe |
| Repetição de pedidos | A app repete um levantamento depois de um timeout | `request_id` + chave de idempotência + verificação nos payouts existentes |
| Upload malicioso | Ficheiro que se diz PDF mas é outra coisa | Verificação pelos bytes, tamanho máximo, nunca servir o ficheiro de volta |
| Escalada para administração | Utilizador normal chama `/admin/wallets` | `AdminGuard` com a base de dados como fonte (sem *claims* no JWT) |
| Fuga de dados pessoais nos logs | NIF ou IBAN num `logger.error(dto)` | Nunca registar DTOs inteiros, só ids e códigos |

## Exercícios

1. **Aviso de mudança de IBAN.** Implemente o email "A conta bancária da sua carteira foi alterada" em `updateBankAccount`, com os últimos 4 dígitos novos, a data e a ligação para a carteira. Escreva os testes.
2. **Levantamentos depois de mudar o IBAN.** Recuse levantamentos nas 48 h seguintes a `bank_account_changed` (código `payout_hold_after_bank_change`). Onde vai buscar a data?
3. **Conservação da auditoria.** Substitua o `onDelete: Cascade` de `wallet_audit_logs` por pseudonimização (`store_id` → hash, `ip` → nulo) e um trabalho que apaga os registos com mais de N anos. Escreva a migração.
4. **Revisão de logs.** Procure na API todos os `logger.*` que possam registar dados pessoais e corrija-os.
5. **Chave restrita.** Liste as permissões mínimas de uma chave restrita para a API da Coentros (PaymentIntents, Refunds, Accounts v2, Files, Payouts, Balance, Balance Settings, External Accounts…).

## Fontes

- [Segurança no Stripe](https://docs.stripe.com/security)
- [Chaves de API restritas](https://docs.stripe.com/keys#limit-access)
- [Privacidade e RGPD no Stripe](https://stripe.com/legal/privacy-center)
- [Regulamento (UE) 2016/679 (RGPD)](https://eur-lex.europa.eu/eli/reg/2016/679/oj)
