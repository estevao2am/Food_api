import { Prisma } from '@prisma/client';

import { maskIban } from '../common/validators';

/** Perfil completo: só para o próprio estafeta e para o back-office. */
export const COURIER_PROFILE_INCLUDE = {
  user: {
    select: {
      id: true,
      first_name: true,
      last_name: true,
      email: true,
      avatar_url: true,
    },
  },
  documents: {
    select: {
      type: true,
      status: true,
      rejection_reason: true,
      updated_at: true,
    },
    orderBy: { created_at: 'asc' },
  },
} satisfies Prisma.CourierInclude;

/** O IBAN completo nunca sai da API. */
export function toCourierProfile<T extends { iban: string | null }>(
  courier: T,
) {
  const { iban, ...rest } = courier;
  return { ...rest, iban_masked: iban ? maskIban(iban) : null };
}

/** O que qualquer utilizador autenticado pode ver de um estafeta. */
export const COURIER_PUBLIC_SELECT = {
  id: true,
  vehicle_type: true,
  status: true,
  approval_status: true,
  created_at: true,
  user: {
    select: {
      id: true,
      first_name: true,
      last_name: true,
      avatar_url: true,
    },
  },
} satisfies Prisma.CourierSelect;

/** Pedido visto pelo estafeta: lojas onde recolher, artigos e morada de entrega. */
export const DELIVERY_INCLUDE = {
  user: {
    select: {
      id: true,
      first_name: true,
      last_name: true,
    },
  },
  order_stores: {
    include: {
      store: {
        select: {
          id: true,
          name: true,
          address: true,
          latitude: true,
          longitude: true,
        },
      },
      items: {
        include: {
          product: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.OrderInclude;
