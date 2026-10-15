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
