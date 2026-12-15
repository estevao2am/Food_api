# Módulo 2: Onboarding do vendedor

**Objetivos:**
- recolher na plataforma os dados que o Stripe pede a um vendedor em Portugal;
- criar a conta v2;
- configurar o IBAN e os levantamentos;
- enviar o documento de identificação e o comprovativo de morada.

Tudo isto sem o vendedor sair da plataforma.

## 2.1 O que se pede, e quando

| Dado | Quando | Como chega ao Stripe |
|------|--------|----------------------|
| Nome e apelido | Ao ativar a carteira | `identity.individual.given_name` / `surname` |
| Data de nascimento | Ao ativar | `identity.individual.date_of_birth` `{day, month, year}` |
| Morada (PT) | Ao ativar | `identity.individual.address` |
| NIF | Ao ativar | `identity.individual.id_numbers: [{ type: 'pt_nif', value }]` |
| Email | Ao ativar (o da conta Coentros) | `identity.individual.email`, `contact_email` |
| IBAN | Ao ativar e quando muda | Conta bancária externa (v1 `accounts.createExternalAccount`) |
| Aceite dos termos do Stripe | Ao ativar | `identity.attestations.terms_of_service.account` `{date, ip, user_agent}` |
| Confirmação de que vive em Portugal | Ao ativar | Não vai para o Stripe: é uma condição da conta portuguesa |
| Documento de identificação (CC, passaporte…) | **Logo a seguir à ativação** (e de novo se o Stripe o recusar) | Ficheiro → `documents.primary_verification` |
| Comprovativo de morada (< 6 meses) | **Logo a seguir à ativação** (e de novo se o Stripe o recusar) | Ficheiro → `documents.secondary_verification` |

**Decisão da Coentros: pedir os documentos logo, sem esperar que o Stripe os peça.** O Stripe tenta primeiro verificar a identidade com os dados escritos. Os documentos podem ser pedidos mais tarde: quando essa verificação falha, quando o vendedor chega a certos volumes ou numa revisão (módulo 3). Nessa altura, os pagamentos param até o vendedor os enviar. Pedi-los logo dá um pouco mais de trabalho na ativação, mas evita essa paragem.

- A ordem é ativar, depois o documento de identificação, depois o comprovativo de morada. São três modais seguidos na carteira.
- A API diz o que já foi enviado em `documents_sent` (no `GET /payments/connect/account`). Esta informação vem do registo de auditoria.
- A alternativa é pedir só o que o Stripe pede, com menos fricção mas com risco de paragens. Está no exercício 6.

## 2.2 Validar antes de enviar

O formulário valida na API (DTO + regras) o que se sabe validar localmente. Assim o vendedor recebe o erro logo, em português, e não dias depois por email.

```ts
// src/payments/dto/connect.ts (resumido)
@Matches(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/, { message: 'IBAN inválido.' }) iban!: string;
@IsDateString({ strict: true }) date_of_birth!: string;
@Matches(/^\d{9}$/, { message: 'O NIF tem 9 dígitos.' }) nif!: string;
@Matches(/^\d{4}-\d{3}$/, { message: 'Código postal inválido (ex.: 1100-053).' }) postal_code!: string;
accept_terms!: boolean; // tem de ser true
```

E no serviço (antes de qualquer chamada ao Stripe):

| Verificação | Código | Porquê |
|-------------|--------|--------|
| IBAN pelo módulo 97 | `invalid_iban` | Erro de escrita |
| IBAN de um país da zona SEPA | `iban_country_unsupported` | Um IBAN angolano ou brasileiro não recebe levantamentos em euros. O Stripe só o recusava depois de a conta estar criada |
| NIF pelo dígito de controlo | `invalid_nif` | Erro de escrita |
| NIF pessoal (1, 2, 3 ou 45) | `nif_not_personal` | A carteira é em nome individual. Os NIF de empresa começam por 5, 6, 7, 9… |
| Localidade que não é claramente estrangeira (Luanda, Maputo, São Paulo…) | `address_outside_portugal` | A conta é portuguesa: o Stripe só verifica quem vive em Portugal |
| Pelo menos 18 anos | `seller_under_age` | Exigência do Stripe |
| Nome e apelido só com letras, e a confirmação "Vivo em Portugal" | validação do DTO | Têm de ser iguais aos do documento |

> A lista de localidades estrangeiras (`isForeignLocality`) só tem nomes que não existem em Portugal. "Praia", "Mindelo", "Belém" e "Salvador" são também localidades portuguesas e ficam de fora. É um filtro para erros óbvios, como escrever a terra natal. Não é uma prova de residência: essa prova é o comprovativo de morada. A web repete as mesmas regras (`src/lib/wallet-validation.ts`) para avisar enquanto o vendedor escreve.

```ts
// src/payments/wallet.service.ts (activateWallet)
if (!isValidNif(data.nif)) {
  throw new BadRequestException(errorBody('invalid_nif', 'O NIF não é válido. Confirme os 9 dígitos.'));
}
if (ageOn(data.date_of_birth, new Date()) < MIN_SELLER_AGE) {
  throw new BadRequestException(errorBody('seller_under_age', 'É preciso ter pelo menos 18 anos para receber pagamentos.'));
}
```

## 2.3 Criar a conta (ou atualizá-la)

```mermaid
sequenceDiagram
  autonumber
  actor V as Vendedor
  participant W as Web
  participant A as API
  participant S as Stripe

  V->>W: Preenche nome, nascimento, morada, NIF, IBAN e aceita os termos
  W->>A: POST /payments/connect/activate
  A->>A: Valida DTO, NIF, IBAN, idade
  alt A loja ainda não tem conta
    A->>S: v2.core.accounts.create (dashboard none, recipient, attestations)
    S-->>A: acct_…
    A->>S: balanceSettings.update (levantamentos manuais)
  else Já tem conta reutilizável
    A->>S: v2.core.accounts.update (identity)
  end
  A->>S: accounts.createExternalAccount (IBAN)
  A->>A: Regista wallet_activated (IP, browser, últimos 4 do IBAN)
  A->>S: v2.core.accounts.retrieve (include requirements)
  A-->>W: Estado da carteira (o que falta, se é urgente)
```

### Os dados no formato do Stripe

```ts
// src/payments/connect-account.ts
export function individualIdentity(data: ActivateWalletDto, email: string) {
  const [year, month, day] = data.date_of_birth.split('-').map(Number);
  return {
    given_name: data.given_name,
    surname: data.surname,
    email,
    date_of_birth: { day, month, year },
    id_numbers: [{ type: 'pt_nif' as const, value: data.nif }],
    address: {
      line1: data.address_line1,
      line2: data.address_line2 || undefined,
      postal_code: data.postal_code,
      city: data.city,
      country: 'PT',
    },
  };
}
```

### O aceite dos termos

Com `dashboard: 'none'`, o vendedor nunca vê uma página do Stripe. Por isso, é a plataforma que declara que ele aceitou o **Acordo de Conta Conectada do Stripe**, com data, IP e browser:

```ts
export const termsAttestation = (consent: TermsConsent) => ({
  terms_of_service: {
    account: { date: new Date().toISOString(), ip: consent.ip, user_agent: consent.userAgent },
  },
});
```

> **Obrigação da plataforma:** o formulário tem de mostrar e ligar os termos do Stripe, e só se envia o aceite depois de o vendedor marcar a caixa. A Coentros guarda o mesmo IP e o mesmo browser no registo de auditoria (`wallet_activated`).

### Idempotência

Dois cliques seguidos com os mesmos dados não podem criar duas contas:

```ts
const fingerprint = createHash('sha256')
  .update(JSON.stringify({ ...params, identity: { ...params.identity, attestations: undefined } }))
  .digest('hex').slice(0, 16);
const account = await this.stripe.v2.core.accounts.create(params, {
  idempotencyKey: `connect-account-v2-${store.id}-${store.updated_at.getTime()}-${fingerprint}`,
});
```

- Os mesmos dados dão a mesma chave e, portanto, a mesma conta.
- Dados corrigidos dão uma chave nova e, portanto, um pedido novo.
- O aceite (com a data) fica fora do *fingerprint*: se lá estivesse, a data mudava a cada clique.

## 2.4 IBAN e levantamentos manuais

Os endpoints v1 aceitam o id `acct_…` de uma conta v2. A Coentros:

1. troca a conta bancária com `accounts.createExternalAccount` (`default_for_currency: true`) e apaga a anterior;
2. põe os levantamentos em **manual** (`balanceSettings.update({ payments: { payouts: { schedule: { interval: 'manual' } } } })`). O saldo fica no Stripe até a loja pedir o levantamento na carteira (módulo 5).

## 2.5 Documentos: identidade e morada

### Que documentos aceita o Stripe

- **Identidade:** Cartão de Cidadão (frente e verso), passaporte ou autorização de residência.
- **Morada:** documento em nome do vendedor, com a morada indicada, emitido **há menos de 6 meses**: fatura de luz, água, gás, internet ou telemóvel, ou um extrato bancário.
- **Ficheiro:** JPG ou PNG (foto) ou PDF (digitalização); a cores; até 8000 × 8000 px e 10 MB; PDF sem palavra-passe.

A lista exata por país está na documentação do Stripe ("Required verification information").

### Verificar o ficheiro antes de o enviar

O browser pode mentir sobre o tipo do ficheiro. O `document-check.ts` olha para os **primeiros bytes**:
- assinatura JPEG `FF D8 FF`, assinatura PNG ou `%PDF-`;
- dimensões do PNG (IHDR) e do JPEG (marcador SOF);
- `/Encrypt` nos PDF.

Recusa com uma mensagem clara o que o Stripe ia recusar dias depois:

| Código | Quando |
|--------|--------|
| `invalid_document_file` | Não é JPG, PNG nem PDF |
| `document_unreadable` | Menos de 2 KB (vazio ou cortado) |
| `document_encrypted` | PDF com palavra-passe |
| `document_too_large` | Mais de 8000 px de lado |
| `document_low_resolution` | Menos de 400 px no lado menor |

> Isto é um filtro de qualidade, não uma verificação de identidade. Uma foto nítida de um documento falso passa aqui. Quem a apanha é o Stripe.

### Enviar para o Stripe

```ts
// src/payments/wallet.service.ts (uploadDocument), resumido
const DOCUMENT_SLOT = { identity: 'primary_verification', address: 'secondary_verification' } as const;

const upload = (file: Express.Multer.File) =>
  this.stripe.files.create(
    {
      purpose: 'identity_document',
      file: { data: file.buffer, name: file.originalname, type: 'application/octet-stream' },
    },
    { stripeAccount: accountId }, // o ficheiro fica na conta da loja, que é de quem é o documento
  );

const [frontFile, backFile] = await Promise.all([upload(front), back ? upload(back) : undefined]);

await this.stripe.v2.core.accounts.update(accountId, {
  identity: {
    individual: {
      documents: {
        [DOCUMENT_SLOT[document]]: {
          type: 'front_back',
          front_back: { front: frontFile.id, back: backFile?.id },
        },
      },
    },
  },
});
```

Endpoints (multipart, campos `front` e `back` opcional, até 10 MB, ficheiros só em memória):

| Método | Rota | Documento |
|--------|------|-----------|
| `POST` | `/payments/connect/identity-document` | Identificação → `primary_verification` |
| `POST` | `/payments/connect/address-document` | Comprovativo de morada → `secondary_verification` |

Na web, o mesmo componente (`SellerDocumentModal`, com `kind="identity"` ou `kind="address"`) serve os dois:
- na identidade, abre logo a câmara do telemóvel;
- no comprovativo, deixa escolher o PDF da fatura.

## 2.6 Endpoints do onboarding

| Método | Rota | Para quê |
|--------|------|----------|
| `GET` | `/payments/connect/account` | Estado da carteira (o que falta, se é urgente, problema) |
| `POST` | `/payments/connect/activate` | Criar ou completar a conta |
| `PUT` | `/payments/connect/bank-account` | Mudar o IBAN |
| `POST` | `/payments/connect/identity-document` | Documento de identificação |
| `POST` | `/payments/connect/address-document` | Comprovativo de morada |

## Exercícios

1. **Teste.** Em `wallet.service.spec.ts`, acrescente um teste: um vendedor com 17 anos recebe `seller_under_age` e não se chama o Stripe.
2. **Validação.** Acrescente a `document-check.ts` a recusa de imagens em tons de cinzento (PNG com *color type* 0 ou 4 no IHDR). O Stripe pede documentos a cores. Escreva os testes primeiro.
3. **UX.** O comprovativo de morada tem de ter menos de 6 meses. Proponha (e implemente na web) uma forma de o lembrar ao vendedor antes de ele escolher o ficheiro, sem pedir a data da fatura.
4. **Idempotência.** Simule dois `POST /payments/connect/activate` em paralelo com os mesmos dados. Que proteções existem (chave de idempotência, `callStripe`)? Escreva o teste.
5. **Pessoa coletiva.** A Coentros só aceita vendedores em nome individual (`entity_type: 'individual'`). Liste o que mudaria para aceitar uma sociedade (`company`): dados da empresa, representantes, beneficiários efetivos, documentos.

6. **Documentos só quando pedidos.** Ponha atrás de uma variável de ambiente a escolha entre pedir os documentos logo e pedi-los só quando o Stripe os pede. Que métricas usaria para decidir (desistências na ativação, carteiras paradas por falta de documentos)?

## Fontes

- [Accounts v2: criar contas e configurações](https://docs.stripe.com/connect/accounts-v2)
- [Informação de verificação exigida](https://docs.stripe.com/connect/required-verification-information)
- [Upload de ficheiros](https://docs.stripe.com/file-upload)
- [Aceite dos termos do serviço](https://docs.stripe.com/connect/service-agreement-types)
