import { randomInt, timingSafeEqual } from 'node:crypto';

// Código de levantamento, como na Uber Eats e na Glovo: ao fazer um pedido
// para levantar, o cliente recebe 4 algarismos (no pedido, na app). Na loja,
// mostra-o; a loja escreve-o para dar o pedido como levantado. Assim fica
// provado que foi o cliente a levantar (e a loja não marca por engano o
// pedido de outra pessoa). A API nunca envia o código à loja.
//
// 4 algarismos são 10 000 hipóteses: 5 tentativas erradas bloqueiam 15 minutos.

export const MAX_PICKUP_CODE_ATTEMPTS = 5;
export const PICKUP_CODE_LOCK_MS = 15 * 60_000;

/** Um código novo: 4 algarismos ao acaso (0000 a 9999). */
export const newPickupCode = () =>
  randomInt(0, 10_000).toString().padStart(4, '0');

type PickupCodeState = {
  pickup_code: string | null;
  pickup_code_attempts: number;
  pickup_code_locked_until: Date | null;
};

export type PickupCodeCheck =
  | { result: 'ok' }
  | { result: 'missing' }
  | { result: 'locked'; minutesLeft: number }
  /**
   * `attempts` e `lockUntil`: o que gravar no pedido (`lockUntil` null tira
   * um bloqueio que já passou).
   */
  | {
      result: 'wrong';
      attempts: number;
      attemptsLeft: number;
      lockUntil: Date | null;
    };

const sameCode = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** O código que a loja escreveu, comparado com o do pedido. */
export function checkPickupCode(
  order: PickupCodeState,
  code: string | undefined,
  now = new Date(),
): PickupCodeCheck {
  // Pedidos de antes do código: a loja dá-os como levantados como antes
  if (!order.pickup_code) return { result: 'ok' };

  const lockedUntil = order.pickup_code_locked_until;
  if (lockedUntil && lockedUntil > now) {
    return {
      result: 'locked',
      minutesLeft: Math.ceil((lockedUntil.getTime() - now.getTime()) / 60_000),
    };
  }
  if (!code) return { result: 'missing' };
  if (sameCode(code, order.pickup_code)) return { result: 'ok' };

  // Ao bloquear, as tentativas voltam a zero (contam de novo depois)
  const attempts = order.pickup_code_attempts + 1;
  const attemptsLeft = Math.max(0, MAX_PICKUP_CODE_ATTEMPTS - attempts);
  return {
    result: 'wrong',
    attempts: attemptsLeft === 0 ? 0 : attempts,
    attemptsLeft,
    lockUntil:
      attemptsLeft === 0 ? new Date(now.getTime() + PICKUP_CODE_LOCK_MS) : null,
  };
}
