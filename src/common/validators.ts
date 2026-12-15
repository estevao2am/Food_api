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

// Países do IBAN que podem receber levantamentos em euros (zona SEPA). Um
// IBAN de fora (ex.: Angola, Brasil) só seria recusado pelo Stripe depois de
// a conta da loja já estar criada.
const SEPA_IBAN_COUNTRIES = new Set([
  'AD',
  'AT',
  'BE',
  'BG',
  'CH',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GB',
  'GI',
  'GR',
  'HR',
  'HU',
  'IE',
  'IS',
  'IT',
  'LI',
  'LT',
  'LU',
  'LV',
  'MC',
  'MT',
  'NL',
  'NO',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
  'SM',
  'VA',
]);

/** IBAN (normalizado) de um banco da zona SEPA. */
export const isSepaIban = (iban: string) =>
  SEPA_IBAN_COUNTRIES.has(iban.slice(0, 2));

/**
 * NIF de pessoa singular: começa por 1, 2 ou 3 (residentes) ou 45 (não
 * residentes). Os de empresas (5, 6, 7, 9…) não servem para uma carteira em
 * nome individual.
 */
export const isPersonalNif = (nif: string) => /^(?:[123]|45)\d+$/.test(nif);

/** Sem acentos, em minúsculas e com um só espaço ("São  Tomé" → "sao tome"). */
const plainText = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

// Países e cidades de fora de Portugal que um vendedor pode escrever na
// localidade (ex.: a terra natal em vez da morada de residência). Só nomes sem
// localidade portuguesa com o mesmo nome: "Praia", "Beira", "Mindelo",
// "Salvador", "Belém" ou "França" também existem em Portugal.
const FOREIGN_PLACES = new Set([
  // Países
  'angola',
  'mocambique',
  'brasil',
  'brazil',
  'cabo verde',
  'guine',
  'guine bissau',
  'bissau',
  'sao tome e principe',
  'timor',
  'timor leste',
  'macau',
  'india',
  'nepal',
  'bangladesh',
  'paquistao',
  'pakistan',
  'ucrania',
  'ukraine',
  'venezuela',
  'colombia',
  'estados unidos',
  'eua',
  'usa',
  'reino unido',
  'uk',
  'inglaterra',
  'england',
  'espanha',
  'spain',
  'alemanha',
  'suica',
  'luxemburgo',
  'belgica',
  'holanda',
  'paises baixos',
  // Cidades
  'luanda',
  'benguela',
  'huambo',
  'lobito',
  'lubango',
  'cabinda',
  'malanje',
  'namibe',
  'soyo',
  'uige',
  'kilamba',
  'kilamba kiaxi',
  'cacuaco',
  'cazenga',
  'maputo',
  'matola',
  'nampula',
  'quelimane',
  'dili',
  'sao paulo',
  'rio de janeiro',
  'brasilia',
  'belo horizonte',
  'recife',
  'curitiba',
  'manaus',
  'goiania',
  'campinas',
  'madrid',
  'barcelona',
  'paris',
  'londres',
  'london',
  'genebra',
  'zurique',
  'kiev',
  'kyiv',
  'caracas',
  'bogota',
]);

/**
 * A localidade é claramente de fora de Portugal ("Luanda", "Maputo, Moçambique",
 * "Guiné-Bissau"). Compara cada parte inteira, não pedaços de palavras.
 */
export const isForeignLocality = (city: string) =>
  plainText(city)
    .split(/\s*[,;/()–-]\s*/)
    .some((part) => FOREIGN_PLACES.has(part));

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
