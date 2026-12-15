import Stripe from 'stripe';

import {
  type WalletRequirement,
  retrieveStoreAccount,
  walletStatus,
} from './connect-account';

type Entry = {
  description: string;
  deadline?: 'currently_due' | 'past_due' | 'eventually_due';
  from?: 'user' | 'stripe';
  errors?: string[];
};

/** Conta v2 da loja, como o retrieve com include a devolve. */
const v2Account = ({
  transfers = 'active',
  payouts = 'active',
  resolution,
  entries = [],
  closed = false,
}: {
  transfers?: string;
  payouts?: string;
  /** Porque é que o Stripe suspendeu (status_details[].resolution). */
  resolution?: string;
  entries?: Entry[];
  closed?: boolean;
} = {}) => {
  const capability = (status: string) => ({
    status,
    status_details: resolution ? [{ code: 'x', resolution }] : [],
  });
  return {
    id: 'acct_store',
    dashboard: 'none',
    closed,
    configuration: {
      recipient: {
        capabilities: {
          stripe_balance: {
            stripe_transfers: capability(transfers),
            payouts: capability(payouts),
          },
        },
      },
    },
    requirements: {
      entries: entries.map((entry) => ({
        awaiting_action_from: entry.from ?? 'user',
        description: entry.description,
        minimum_deadline: { status: entry.deadline ?? 'currently_due' },
        errors: (entry.errors ?? []).map((code) => ({ code })),
      })),
    },
  };
};

const stripeWith = (account: ReturnType<typeof v2Account>) =>
  ({
    v2: {
      core: { accounts: { retrieve: jest.fn().mockResolvedValue(account) } },
    },
  }) as unknown as Stripe;

const read = (options: Parameters<typeof v2Account>[0]) =>
  retrieveStoreAccount(stripeWith(v2Account(options)), 'acct_store');

describe('retrieveStoreAccount', () => {
  it('pede ao Stripe os campos que o v2 não devolve sem include', async () => {
    const retrieve = jest.fn().mockResolvedValue(v2Account());
    await retrieveStoreAccount(
      { v2: { core: { accounts: { retrieve } } } } as unknown as Stripe,
      'acct_store',
    );
    expect(retrieve).toHaveBeenCalledWith('acct_store', {
      include: ['configuration.recipient', 'requirements'],
    });
  });

  it('separa o comprovativo de morada do documento de identificação', async () => {
    const account = await read({
      transfers: 'restricted',
      resolution: 'provide_info',
      entries: [
        {
          description:
            'identity.individual.documents.secondary_verification.front_back.front',
        },
        {
          description:
            'identity.individual.documents.primary_verification.front_back.front',
        },
        { description: 'identity.individual.date_of_birth' },
        { description: 'identity.attestations.terms_of_service.account' },
        // Isto é com o Stripe, não com o vendedor
        { description: 'identity.individual.address', from: 'stripe' },
      ],
    });

    expect(account.missing).toEqual([
      'address_document',
      'identity_document',
      'personal_details',
      'terms',
    ]);
    expect(account.urgent).toBe(true);
    // Suspensa até o vendedor enviar o que falta: não é uma suspensão "dura"
    expect(account.blocked).toBe(false);
  });

  it('só é urgente o que já faz falta (não o que é pedido a partir de um certo volume)', async () => {
    const account = await read({
      entries: [
        {
          description:
            'identity.individual.documents.secondary_verification.front_back.front',
          deadline: 'eventually_due',
        },
      ],
    });
    expect(account.missing).toEqual(['address_document']);
    expect(account.urgent).toBe(false);
  });

  it('marca como suspensa a conta que só o suporte do Stripe resolve', async () => {
    expect(
      (await read({ payouts: 'restricted', resolution: 'contact_stripe' }))
        .blocked,
    ).toBe(true);
    expect(
      (await read({ transfers: 'rejected', resolution: 'no_resolution' }))
        .blocked,
    ).toBe(true);
    // Sem status_details (contas antigas, respostas parciais): não se assume suspensão
    expect((await read({ payouts: 'restricted' })).blocked).toBe(false);
  });

  it('traduz os erros do documento para o vendedor', async () => {
    const account = await read({
      entries: [
        {
          description:
            'identity.individual.documents.primary_verification.front_back.front',
          errors: ['verification_document_expired'],
        },
      ],
    });
    expect(account.problem).toMatch(/documento enviado não foi aceite/);
  });
});

describe('walletStatus', () => {
  const base = {
    transfersEnabled: true,
    payoutsEnabled: true,
    missing: [] as WalletRequirement[],
    urgent: false,
    blocked: false,
    closed: false,
  };

  it('VERIFIED quando recebe e levanta, mesmo com algo pedido para mais tarde', () => {
    expect(walletStatus(base)).toBe('VERIFIED');
    expect(walletStatus({ ...base, missing: ['address_document'] })).toBe(
      'VERIFIED',
    );
  });

  it('ACTION_REQUIRED quando o Stripe precisa de dados já', () => {
    expect(
      walletStatus({
        ...base,
        payoutsEnabled: false,
        missing: ['identity_document'],
        urgent: true,
      }),
    ).toBe('ACTION_REQUIRED');
  });

  it('PENDING enquanto o Stripe verifica o que recebeu', () => {
    expect(walletStatus({ ...base, payoutsEnabled: false })).toBe('PENDING');
  });

  it('RESTRICTED e CLOSED quando o vendedor não pode resolver', () => {
    expect(
      walletStatus({ ...base, transfersEnabled: false, blocked: true }),
    ).toBe('RESTRICTED');
    expect(walletStatus({ ...base, closed: true, blocked: true })).toBe(
      'CLOSED',
    );
  });
});
