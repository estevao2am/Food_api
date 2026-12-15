// Restaurantes: lojas da categoria "Restaurante". Têm ementa por secções,
// pratos com ficha (alergénios, dieta, dose), pedidos só para levantar e
// reservas de mesa.

// Como a categoria pode estar gravada: a web grava "restaurante", a app
// mobile "Restaurante" e os dados de demonstração "Restaurantes"
const RESTAURANT_CATEGORIES = new Set(['restaurante', 'restaurantes']);

export const isRestaurantCategory = (category: string | null | undefined) =>
  !!category && RESTAURANT_CATEGORIES.has(category.trim().toLowerCase());

// Limites do perfil do restaurante
export const MAX_CUISINE_LENGTH = 40;
export const MIN_PREP_MINUTES = 5;
export const MAX_PREP_MINUTES = 180;
export const MAX_PARTY_SIZE = 50;

// Limites da ementa
export const MAX_MENU_SECTIONS = 20;
export const MAX_MENU_SECTION_NAME = 40;

// ---------- A casa ----------
// Os mesmos ids estão no web (src/lib/restaurant.ts), com os nomes.

/** Serviços da casa (o que se vê à porta ou se pergunta ao telefone). */
export const AMENITIES = [
  'terrace',
  'wifi',
  'accessible',
  'parking',
  'air_conditioning',
  'baby_chair',
  'kids_menu',
  'pets',
  'tv_sports',
  'live_music',
  'private_room',
] as const;

/** Formas de pagamento aceites no restaurante (ao balcão ou à mesa). */
export const PAYMENT_OPTIONS = [
  'cash',
  'multibanco',
  'mbway',
  'credit_card',
  'meal_card',
] as const;

export const MAX_STORY_LENGTH = 1500;
export const MAX_CHEF_NAME = 60;
export const MAX_DIRECTIONS = 300;
export const MAX_SEATS = 1000;
export const MIN_FOUNDED_YEAR = 1850;
export const MAX_GALLERY_PHOTOS = 12;
/** Fotos por envio (o resto vai noutro envio, até ao máximo). */
export const MAX_GALLERY_UPLOAD = 6;
export const MAX_SET_MENU_INCLUDES = 200;
export const MAX_SET_MENU_WHEN = 80;
/** Menu do dia até 100 € (em cêntimos). */
export const MAX_SET_MENU_PRICE = 10_000;
export const MAX_CATERING_NOTES = 400;
/** A frase do destaque do prato do dia no início da app. */
export const MAX_DAILY_DISH_TAGLINE = 80;
/** Pratos do dia que o início mostra, no máximo. */
export const MAX_DAILY_DISHES_HOME = 24;
export const MAX_WEBSITE_LENGTH = 200;

/** Telefone: 9 a 15 algarismos, com "+" no início se for internacional. */
export const PHONE_RE = /^\+?[0-9]{9,15}$/;
/** Nome no Instagram, sem o "@". */
export const INSTAGRAM_RE = /^[A-Za-z0-9._]{1,30}$/;
