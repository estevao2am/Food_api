import Stripe from 'stripe';

/**
 * Contas Stripe das lojas: criadas com Accounts v2 (o Stripe recusa criar
 * contas novas em v1), com a configuração "recipient". Recebem o valor das
 * vendas por transferência (destination charges) e levantam para o banco. Os
 * endpoints v1 (link de ativação, saldo, levantamentos, conta bancária, painel
 * Express) aceitam o mesmo id acct_…
 */

/** A loja pode receber vendas online: recebe transferências e levanta-as. */
export const acceptsOnlinePayments = (account: {
  transfersEnabled: boolean;
  payoutsEnabled: boolean;
}) => account.transfersEnabled && account.payoutsEnabled;

export async function retrieveStoreAccount(stripe: Stripe, accountId: string) {
  // Sem `include`, o v2 devolve estes campos a null
  const account = await stripe.v2.core.accounts.retrieve(accountId, {
    include: ['configuration.recipient', 'requirements'],
  });
  const balance =
    account.configuration?.recipient?.capabilities?.stripe_balance;

  return {
    id: account.id,
    // Pode receber o dinheiro das vendas
    transfersEnabled: balance?.stripe_transfers?.status === 'active',
    // Pode levantar para o banco
    payoutsEnabled: balance?.payouts?.status === 'active',
    // Dados que a loja ainda tem de dar ao Stripe
    requirementsDue: (account.requirements?.entries ?? []).filter(
      (entry) => entry.awaiting_action_from === 'user',
    ).length,
  };
}
