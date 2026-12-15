import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { WalletVerification } from '@prisma/client';

import { MailService } from '../config/mail/MailService';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../stripe/stripe.service';
import type { StoreAccount } from './connect-account';
import { WalletStatusService } from './wallet-status.service';

const CHECKED_AT = new Date('2026-11-20T10:00:00.000Z');
const OWNER = { email: 'loja@example.pt', first_name: 'Ana' };

/** A loja como a Coentros a guardou da última vez. */
const storeRow = (
  overrides: Partial<{
    wallet_status: WalletVerification;
    wallet_missing: string[];
    wallet_checked_at: Date | null;
  }> = {},
) => ({
  id: 'store_1',
  name: 'Padaria Artesanal',
  wallet_status: 'PENDING' as WalletVerification,
  wallet_missing: [] as string[],
  wallet_checked_at: CHECKED_AT,
  ...overrides,
});

/** O estado da conta no Stripe, já traduzido (retrieveStoreAccount). */
const account = (overrides: Partial<StoreAccount> = {}): StoreAccount => ({
  id: 'acct_store',
  transfersEnabled: true,
  payoutsEnabled: true,
  managedByStripe: false,
  missing: [],
  urgent: false,
  problem: null,
  blocked: false,
  closed: false,
  ...overrides,
});

const needsDocuments = account({
  payoutsEnabled: false,
  missing: ['identity_document', 'address_document'],
  urgent: true,
});

/** A conta v2 como o Stripe a devolve (para o caminho que a vai buscar). */
const v2Account = (transfers = 'active', payouts = 'active') => ({
  id: 'acct_store',
  dashboard: 'none',
  closed: false,
  configuration: {
    recipient: {
      capabilities: {
        stripe_balance: {
          stripe_transfers: { status: transfers, status_details: [] },
          payouts: { status: payouts, status_details: [] },
        },
      },
    },
  },
  requirements: { entries: [] },
});

describe('WalletStatusService', () => {
  let service: WalletStatusService;

  const prisma = {
    store: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      groupBy: jest.fn(),
      updateMany: jest.fn(),
    },
    walletAuditLog: { create: jest.fn(), findMany: jest.fn() },
  };
  const stripeClient = {
    v2: { core: { accounts: { retrieve: jest.fn() } } },
  };
  const stripeService = {
    getClient: () => stripeClient,
    parseEventNotification: jest.fn(),
  };
  const mailService = {
    sendWalletUpdate: jest.fn(),
    sendBankAccountChanged: jest.fn(),
  };
  const owner = jest.fn();

  /**
   * O findUnique serve para ler a loja (await) e, nos avisos, para chegar ao
   * dono (`findUnique(...).owner(...)`, a API "fluent" do Prisma).
   */
  const findStore = (row: unknown) =>
    prisma.store.findUnique.mockImplementation(() =>
      Object.assign(Promise.resolve(row), { owner }),
    );

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.store.updateMany.mockResolvedValue({ count: 1 });
    prisma.walletAuditLog.create.mockResolvedValue({});
    prisma.walletAuditLog.findMany.mockResolvedValue([]);
    mailService.sendWalletUpdate.mockResolvedValue(undefined);
    mailService.sendBankAccountChanged.mockResolvedValue(undefined);
    owner.mockResolvedValue(OWNER);
    findStore(storeRow());

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WalletStatusService,
        { provide: PrismaService, useValue: prisma },
        { provide: StripeService, useValue: stripeService },
        { provide: MailService, useValue: mailService },
        {
          provide: ConfigService,
          useValue: { get: () => 'https://coentros.pt' },
        },
      ],
    }).compile();

    service = module.get(WalletStatusService);
  });

  describe('apply', () => {
    it('não escreve nem avisa quando nada mudou', async () => {
      const result = await service.apply(
        storeRow({
          wallet_status: 'ACTION_REQUIRED',
          wallet_missing: ['address_document', 'identity_document'],
        }),
        needsDocuments,
        'stripe',
      );

      expect(result).toEqual({
        status: 'ACTION_REQUIRED',
        missing: ['address_document', 'identity_document'],
        changed: false,
      });
      expect(prisma.store.updateMany).not.toHaveBeenCalled();
      expect(prisma.walletAuditLog.create).not.toHaveBeenCalled();
      expect(mailService.sendWalletUpdate).not.toHaveBeenCalled();
    });

    it('guarda o novo estado, regista-o e pede os documentos ao vendedor', async () => {
      const result = await service.apply(storeRow(), needsDocuments, 'stripe');

      expect(result.changed).toBe(true);
      // Só escreve se ninguém mudou o estado entretanto
      expect(prisma.store.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'store_1',
          wallet_status: 'PENDING',
          wallet_missing: { equals: [] },
        },
        data: {
          wallet_status: 'ACTION_REQUIRED',
          wallet_missing: ['address_document', 'identity_document'],
          wallet_checked_at: expect.any(Date) as Date,
        },
      });
      expect(prisma.walletAuditLog.create).toHaveBeenCalledWith({
        data: {
          store_id: 'store_1',
          actor: 'stripe',
          actor_id: null,
          action: 'status_changed',
          details: {
            from: 'PENDING',
            to: 'ACTION_REQUIRED',
            missing: ['address_document', 'identity_document'],
          },
          ip: null,
        },
      });
      expect(mailService.sendWalletUpdate).toHaveBeenCalledWith({
        to: 'loja@example.pt',
        recipientName: 'Ana',
        storeName: 'Padaria Artesanal',
        kind: 'action_required',
        items: [
          expect.stringMatching(/comprovativo de morada com menos de 6 meses/),
          expect.stringMatching(/documento de identificação/),
        ],
        link: 'https://coentros.pt/dashboard/store-profile/dashboard',
      });
    });

    it('com dois avisos ao mesmo tempo, só quem mudou o estado manda o email', async () => {
      prisma.store.updateMany.mockResolvedValue({ count: 0 });

      const result = await service.apply(storeRow(), needsDocuments, 'stripe');

      expect(result.changed).toBe(false);
      expect(prisma.walletAuditLog.create).not.toHaveBeenCalled();
      expect(mailService.sendWalletUpdate).not.toHaveBeenCalled();
    });

    it('volta a avisar quando o Stripe pede algo novo, mas não quando algo deixa de faltar', async () => {
      await service.apply(
        storeRow({
          wallet_status: 'ACTION_REQUIRED',
          wallet_missing: ['identity_document'],
        }),
        needsDocuments,
        'stripe',
      );
      expect(mailService.sendWalletUpdate).toHaveBeenCalledTimes(1);

      mailService.sendWalletUpdate.mockClear();
      await service.apply(
        storeRow({
          wallet_status: 'ACTION_REQUIRED',
          wallet_missing: ['address_document', 'identity_document'],
        }),
        account({
          payoutsEnabled: false,
          missing: ['address_document'],
          urgent: true,
        }),
        'seller',
      );
      expect(prisma.store.updateMany).toHaveBeenCalledTimes(2);
      expect(mailService.sendWalletUpdate).not.toHaveBeenCalled();
    });

    it('avisa que a carteira ficou ativa', async () => {
      await service.apply(
        storeRow({ wallet_status: 'ACTION_REQUIRED' }),
        account(),
        'stripe',
      );
      expect(mailService.sendWalletUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'verified', items: [] }),
      );
    });

    it('não avisa as lojas que já funcionavam na primeira leitura do estado', async () => {
      await service.apply(
        storeRow({ wallet_checked_at: null }),
        account(),
        'seller',
      );
      expect(prisma.store.updateMany).toHaveBeenCalled();
      expect(mailService.sendWalletUpdate).not.toHaveBeenCalled();
    });

    it('avisa quando o Stripe suspende a conta', async () => {
      await service.apply(
        storeRow({ wallet_status: 'VERIFIED' }),
        account({ transfersEnabled: false, blocked: true }),
        'stripe',
      );
      expect(mailService.sendWalletUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'restricted' }),
      );
    });

    it('regista o fecho da conta', async () => {
      await service.apply(
        storeRow({ wallet_status: 'VERIFIED' }),
        account({ closed: true }),
        'stripe',
      );
      expect(prisma.walletAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'account_closed' }) as object,
      });
      expect(mailService.sendWalletUpdate).not.toHaveBeenCalled();
    });

    it('um email que falha não desfaz nada', async () => {
      mailService.sendWalletUpdate.mockRejectedValue(
        new Error('SMTP em baixo'),
      );

      await expect(
        service.apply(storeRow(), needsDocuments, 'stripe'),
      ).resolves.toMatchObject({ changed: true });
    });

    it('um registo de auditoria que falha não desfaz nada', async () => {
      prisma.walletAuditLog.create.mockRejectedValue(new Error('timeout'));

      await expect(
        service.apply(storeRow(), needsDocuments, 'stripe'),
      ).resolves.toMatchObject({ changed: true });
      expect(mailService.sendWalletUpdate).toHaveBeenCalled();
    });
  });

  describe('troca de IBAN', () => {
    const change = {
      to: 'loja@example.pt',
      recipientName: 'Ana',
      storeId: 'store_1',
      storeName: 'Padaria Artesanal',
      last4: '0154',
    };

    it('avisa o dono com os últimos 4 dígitos e a ligação para a carteira', async () => {
      await service.notifyBankAccountChanged(change);
      expect(mailService.sendBankAccountChanged).toHaveBeenCalledWith({
        to: 'loja@example.pt',
        recipientName: 'Ana',
        storeName: 'Padaria Artesanal',
        last4: '0154',
        changedAt: expect.any(Date) as Date,
        link: 'https://coentros.pt/dashboard/store-profile/dashboard',
      });
    });

    it('um email que falha não desfaz a troca', async () => {
      mailService.sendBankAccountChanged.mockRejectedValue(new Error('SMTP'));
      await expect(
        service.notifyBankAccountChanged(change),
      ).resolves.toBeUndefined();
    });
  });

  describe('webhook das contas', () => {
    const payload = Buffer.from('{}');

    it('recusa pedidos sem assinatura ou com uma assinatura errada', async () => {
      await expect(
        service.handleEventNotification(payload, undefined),
      ).rejects.toBeInstanceOf(BadRequestException);

      stripeService.parseEventNotification.mockImplementation(() => {
        throw new Error('No signatures found matching the expected signature');
      });
      await expect(
        service.handleEventNotification(payload, 't=1,v1=errada'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(stripeClient.v2.core.accounts.retrieve).not.toHaveBeenCalled();
    });

    it('num evento da conta vai buscar o estado atual ao Stripe e guarda-o', async () => {
      stripeService.parseEventNotification.mockReturnValue({
        type: 'v2.core.account[requirements].updated',
        related_object: { id: 'acct_store', type: 'v2.core.account' },
      });
      stripeClient.v2.core.accounts.retrieve.mockResolvedValue(v2Account());

      await expect(
        service.handleEventNotification(payload, 't=1,v1=ok'),
      ).resolves.toEqual({ received: true });

      expect(stripeService.parseEventNotification).toHaveBeenCalledWith(
        payload,
        't=1,v1=ok',
      );
      expect(prisma.store.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { stripe_account_id: 'acct_store' } }),
      );
      expect(stripeClient.v2.core.accounts.retrieve).toHaveBeenCalledWith(
        'acct_store',
        expect.anything(),
      );
      expect(prisma.store.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            wallet_status: 'VERIFIED',
          }) as object,
        }),
      );
    });

    it('ignora os outros eventos e as contas que já não são de nenhuma loja', async () => {
      stripeService.parseEventNotification.mockReturnValue({
        type: 'v1.payment_intent.succeeded',
        related_object: { id: 'pi_1' },
      });
      await expect(
        service.handleEventNotification(payload, 't=1,v1=ok'),
      ).resolves.toEqual({ received: true });
      expect(prisma.store.findUnique).not.toHaveBeenCalled();

      stripeService.parseEventNotification.mockReturnValue({
        type: 'v2.core.account.updated',
        related_object: { id: 'acct_antiga' },
      });
      findStore(null);
      await expect(
        service.handleEventNotification(payload, 't=1,v1=ok'),
      ).resolves.toEqual({ received: true });
      expect(stripeClient.v2.core.accounts.retrieve).not.toHaveBeenCalled();
    });
  });

  describe('administração', () => {
    it('lista as carteiras com quantas há em cada estado', async () => {
      prisma.store.findMany.mockResolvedValue([
        {
          id: 'store_1',
          name: 'Padaria Artesanal',
          stripe_account_id: 'acct_store',
          wallet_status: 'ACTION_REQUIRED',
          wallet_missing: ['identity_document'],
          wallet_checked_at: CHECKED_AT,
          owner: { email: 'loja@example.pt' },
        },
      ]);
      prisma.store.groupBy.mockResolvedValue([
        { wallet_status: 'ACTION_REQUIRED', _count: { _all: 1 } },
        { wallet_status: 'VERIFIED', _count: { _all: 7 } },
      ]);

      const result = await service.adminList('ACTION_REQUIRED', 2);

      expect(prisma.store.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { wallet_status: 'ACTION_REQUIRED' },
          take: 50,
          skip: 50,
        }),
      );
      expect(result.counts).toEqual({
        NOT_STARTED: 0,
        PENDING: 0,
        ACTION_REQUIRED: 1,
        VERIFIED: 7,
        RESTRICTED: 0,
        CLOSED: 0,
      });
      expect(result.accounts).toEqual([
        {
          store_id: 'store_1',
          store_name: 'Padaria Artesanal',
          owner_email: 'loja@example.pt',
          stripe_account_id: 'acct_store',
          status: 'ACTION_REQUIRED',
          missing: ['identity_document'],
          checked_at: CHECKED_AT,
        },
      ]);
    });

    it('mostra uma carteira com o estado atual no Stripe e regista quem a viu', async () => {
      findStore({
        ...storeRow({ wallet_status: 'VERIFIED' }),
        stripe_account_id: 'acct_store',
        owner: { email: 'loja@example.pt' },
      });
      stripeClient.v2.core.accounts.retrieve.mockResolvedValue(
        v2Account('active', 'pending'),
      );

      const result = await service.adminDetail('store_1', 'admin_1');

      expect(result.live).toMatchObject({
        status: 'PENDING',
        transfers_enabled: true,
        payouts_enabled: false,
      });
      // O estado guardado acompanha o que a administração viu
      expect(prisma.store.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ wallet_status: 'PENDING' }) as object,
        }),
      );
      expect(prisma.walletAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actor: 'admin',
          actor_id: 'admin_1',
          action: 'admin_viewed',
        }) as object,
      });
      expect(prisma.walletAuditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { store_id: 'store_1' } }),
      );
    });

    it('responde 404 a uma loja que não existe', async () => {
      findStore(null);
      await expect(
        service.adminDetail('store_x', 'admin_1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.adminSync('store_x', 'admin_1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sincronizar uma loja sem carteira só fica registado', async () => {
      findStore({ stripe_account_id: null });

      await expect(service.adminSync('store_1', 'admin_1')).resolves.toEqual({
        status: 'NOT_STARTED',
        missing: [],
        changed: false,
      });
      expect(prisma.walletAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'admin_synced' }) as object,
      });
      expect(stripeClient.v2.core.accounts.retrieve).not.toHaveBeenCalled();
    });
  });
});
