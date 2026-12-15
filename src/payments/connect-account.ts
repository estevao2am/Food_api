import type { WalletVerification } from '@prisma/client';
import Stripe from 'stripe';

import { ActivateWalletDto } from './dto/connect';

/**
 * Contas Stripe das lojas: criadas com Accounts v2 (o Stripe recusa criar
 * contas novas em v1), com a configuração "recipient". Recebem o valor das
 * vendas por transferência (destination charges) e levantam para o banco. Os
 * endpoints v1 (saldo, levantamentos, conta bancária) aceitam o mesmo id acct_…
 *
 * As contas novas não têm painel Stripe (`dashboard: 'none'`): como no Vinted,
 * o vendedor só preenche os dados na Coentros e é a plataforma que os envia ao
 * Stripe. As contas Express antigas continuam a funcionar, mas nelas o Stripe
 * é que pede os dados (a API não pode mudar o IBAN).
 */

/** O que o vendedor ainda tem de dar, agrupado como a carteira o mostra. */
export type WalletRequirement =
  | 'personal_details'
  | 'bank_account'
  | 'identity_document'
  // Comprovativo de morada (fatura da luz, água, gás ou do banco, com menos de 6 meses)
  | 'address_document'
  | 'terms'
  | 'other';

/** Consentimento dos termos: o Stripe guarda quando, de onde e em que browser. */
export type TermsConsent = { ip: string; userAgent?: string };

/** A loja pode receber vendas online: recebe transferências e levanta-as. */
export const acceptsOnlinePayments = (account: {
  transfersEnabled: boolean;
  payoutsEnabled: boolean;
}) => account.transfersEnabled && account.payoutsEnabled;

// A descrição é o caminho do campo (ex.: "identity.individual.date_of_birth")
const requirementOf = (description: string): WalletRequirement => {
  // O comprovativo de morada é o documento "secundário" da pessoa
  if (/secondary_verification|proof_of_address/.test(description))
    return 'address_document';
  if (/documents|verification/.test(description)) return 'identity_document';
  if (
    /bank_account|external_account|outbound_destination|payout/.test(
      description,
    )
  )
    return 'bank_account';
  if (description.includes('terms_of_service')) return 'terms';
  if (description.startsWith('identity.individual')) return 'personal_details';
  return 'other';
};

// Os erros do Stripe vêm em inglês: só se mostra o essencial ao vendedor
const problemOf = (codes: string[]) => {
  if (codes.some((code) => code.startsWith('verification_document'))) {
    return 'O documento enviado não foi aceite. Envie outra foto, nítida, a cores e com o documento inteiro.';
  }
  if (codes.some((code) => code.startsWith('verification_'))) {
    return 'Não foi possível confirmar a sua identidade com os dados indicados. Envie uma foto do documento de identificação.';
  }
  if (codes.length > 0) {
    return 'Há dados que não foram aceites. Verifique-os e envie outra vez.';
  }
  return null;
};

export async function retrieveStoreAccount(stripe: Stripe, accountId: string) {
  // Sem `include`, o v2 devolve estes campos a null
  const account = await stripe.v2.core.accounts.retrieve(accountId, {
    include: ['configuration.recipient', 'requirements'],
  });
  const balance =
    account.configuration?.recipient?.capabilities?.stripe_balance;
  const entries = (account.requirements?.entries ?? []).filter(
    (entry) => entry.awaiting_action_from === 'user',
  );
  // Suspensa pelo Stripe sem nada que o vendedor possa enviar (ex.: fraude,
  // termos): só o suporte resolve
  const blocked = [balance?.stripe_transfers, balance?.payouts].some(
    (capability) =>
      (capability?.status === 'restricted' ||
        capability?.status === 'rejected') &&
      (capability.status_details ?? []).some(
        (detail) => detail.resolution !== 'provide_info',
      ),
  );

  return {
    id: account.id,
    // Pode receber o dinheiro das vendas
    transfersEnabled: balance?.stripe_transfers?.status === 'active',
    // Pode levantar para o banco
    payoutsEnabled: balance?.payouts?.status === 'active',
    // Conta Express antiga: os dados só se mudam nas páginas do Stripe
    managedByStripe:
      account.dashboard === 'express' || account.dashboard === 'full',
    // Dados que a loja ainda tem de dar
    missing: [
      ...new Set(entries.map((entry) => requirementOf(entry.description))),
    ],
    // Já faz falta (e não só a partir de um certo volume de vendas)
    urgent: entries.some(
      (entry) => entry.minimum_deadline.status !== 'eventually_due',
    ),
    problem: problemOf(
      entries.flatMap((entry) => entry.errors.map((error) => error.code)),
    ),
    blocked,
    closed: account.closed === true,
  };
}

export type StoreAccount = Awaited<ReturnType<typeof retrieveStoreAccount>>;

/**
 * O estado da carteira, a partir do que o Stripe diz da conta:
 * - fechada ou suspensa sem solução do lado do vendedor: CLOSED / RESTRICTED;
 * - o Stripe pede dados já (não só "a partir de um certo volume"): ACTION_REQUIRED;
 * - recebe e levanta: VERIFIED (mesmo que algo venha a ser pedido mais tarde);
 * - o resto: PENDING (o Stripe ainda está a verificar o que recebeu).
 */
export function walletStatus(
  account: Pick<
    StoreAccount,
    | 'transfersEnabled'
    | 'payoutsEnabled'
    | 'missing'
    | 'urgent'
    | 'blocked'
    | 'closed'
  >,
): WalletVerification {
  if (account.closed) return 'CLOSED';
  if (account.missing.length > 0 && account.urgent) return 'ACTION_REQUIRED';
  if (account.blocked) return 'RESTRICTED';
  if (acceptsOnlinePayments(account)) return 'VERIFIED';
  return 'PENDING';
}

/** Os dados do vendedor no formato do Stripe (pessoa singular em Portugal). */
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

/** Aceitação dos termos do Stripe, registada pela plataforma em nome do vendedor. */
export const termsAttestation = (consent: TermsConsent) => ({
  terms_of_service: {
    account: {
      date: new Date().toISOString(),
      ip: consent.ip,
      user_agent: consent.userAgent,
    },
  },
});
