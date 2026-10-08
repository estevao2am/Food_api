/** Validações e normalizações partilhadas (dados de estafetas, contactos, pagamentos). */

export const onlyDigits = (value: string) => value.replace(/\D/g, '');

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** NIF português: 9 dígitos + dígito de controlo (módulo 11). */
export function isValidNif(value: string): boolean {
  const nif = onlyDigits(value);
  if (nif.length !== 9 || !/^[1235689]/.test(nif)) return false;
  const sum = nif
    .slice(0, 8)
    .split('')
    .reduce((acc, d, i) => acc + Number(d) * (9 - i), 0);
  const check = 11 - (sum % 11);
  return (check >= 10 ? 0 : check) === Number(nif[8]);
}

export const normalizeIban = (value: string) =>
  value.replace(/\s/g, '').toUpperCase();

/** IBAN de qualquer país, verificado pelos dígitos de controlo (módulo 97). */
export function isValidIban(value: string): boolean {
  const iban = normalizeIban(value);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, (c) =>
    String(c.charCodeAt(0) - 55),
  );
  let remainder = 0;
  for (const ch of numeric) remainder = (remainder * 10 + Number(ch)) % 97;
  return remainder === 1;
}

/** "PT50 •••• 0154": suficiente para o estafeta reconhecer a conta. */
export function maskIban(value: string): string {
  const iban = normalizeIban(value);
  return `${iban.slice(0, 4)} •••• ${iban.slice(-4)}`;
}

/** Idade completa em anos numa data de referência. */
export function ageOn(birthDate: Date, reference = new Date()): number {
  let age = reference.getUTCFullYear() - birthDate.getUTCFullYear();
  const hadBirthday =
    reference.getUTCMonth() > birthDate.getUTCMonth() ||
    (reference.getUTCMonth() === birthDate.getUTCMonth() &&
      reference.getUTCDate() >= birthDate.getUTCDate());
  if (!hadBirthday) age--;
  return age;
}
