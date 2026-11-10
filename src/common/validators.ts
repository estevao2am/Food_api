/** Validações e normalizações partilhadas. */

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * Telemóvel em formato internacional (+351912345678), como o MB WAY espera.
 * Aceita "912 345 678", "00351 912345678" e números de outros países com +.
 * Devolve null se não for válido.
 */
export const normalizePhone = (phone: string) => {
  const compact = phone.replace(/[\s-]/g, '').replace(/^00/, '+');

  // Telemóvel português sem indicativo (como as apps o pedem)
  if (/^9\d{8}$/.test(compact)) {
    return `+351${compact}`;
  }

  if (compact.startsWith('+351')) {
    return /^\+3519\d{8}$/.test(compact) ? compact : null;
  }

  return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
};

/** IBAN sem espaços e em maiúsculas ("pt50 0002…" → "PT500002…"). */
export const normalizeIban = (iban: string) =>
  iban.replace(/\s+/g, '').toUpperCase();

/** IBAN já normalizado, com o dígito de controlo certo (mod 97). */
export const isValidIban = (iban: string) => {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) {
    return false;
  }
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(
    /[A-Z]/g,
    (letter) => String(letter.charCodeAt(0) - 55),
  );
  let rest = 0;
  for (const digit of digits) {
    rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
};

/** NIF português: 9 dígitos com o dígito de controlo certo. */
export const isValidNif = (nif: string) => {
  if (!/^\d{9}$/.test(nif)) {
    return false;
  }
  const sum = [...nif.slice(0, 8)].reduce(
    (total, digit, index) => total + Number(digit) * (9 - index),
    0,
  );
  const check = sum % 11 < 2 ? 0 : 11 - (sum % 11);
  return check === Number(nif[8]);
};
