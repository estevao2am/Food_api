/**
 * Dados de demonstração. Pode correr-se várias vezes:
 * só cria o que falta e repõe até 4 pedidos novos (PENDING, à espera que a
 * loja os aceite). Os preços estão em cêntimos.
 *
 *   npx prisma db seed
 *
 * Contas (password Kiksi123!):
 *   cliente1..3@kiksi.test, tasca|pizzaria|sushi@kiksi.test (lojas),
 *   hamburguer|padaria|mercado@kiksi.test (as lojas que a web e a app mostram)
 */
import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';
import {
  DeliveryMode,
  OrderStatus,
  PaymentMethod,
  PrismaClient,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { Pool } from 'pg';

const prisma = new PrismaClient({
  adapter: new PrismaPg(
    new Pool({ connectionString: process.env.DATABASE_URL }),
  ),
});

const PASSWORD = 'Kiksi123!';
const OPEN_ORDERS_TARGET = 4;

const photo = (id: string) => `https://images.unsplash.com/${id}`;

const STORES = [
  {
    owner: {
      email: 'tasca@kiksi.test',
      first_name: 'Tasca',
      last_name: 'do Largo',
    },
    name: 'Tasca do Largo',
    description: 'Petiscos e pratos do dia à portuguesa',
    category: 'Restaurantes',
    origin_country: 'Portugal',
    profile_image: photo('photo-1414235077428-338989a2e8c0'),
    cover_image: photo('photo-1555396273-367ea4eb4db5'),
    address: 'Rua da Madalena 120, Lisboa',
    latitude: 38.7123,
    longitude: -9.1355,
    products: [
      { name: 'Bitoque com ovo', price: 1100 },
      { name: 'Salada mista', price: 500 },
      { name: 'Água sem gás 0,5 L', price: 100 },
      { name: 'Pastel de nata', price: 200 },
    ],
  },
  {
    owner: {
      email: 'pizzaria@kiksi.test',
      first_name: 'Pizzaria',
      last_name: 'do Bairro',
    },
    name: 'Pizzaria do Bairro',
    description: 'Pizzas no forno a lenha, feitas na hora',
    category: 'Restaurantes',
    origin_country: 'Portugal',
    profile_image: photo('photo-1513104890138-7c749659a591'),
    cover_image: photo('photo-1574071318508-1cdbab80d002'),
    address: 'Rua de São Bento 55, Lisboa',
    latitude: 38.7146,
    longitude: -9.1538,
    products: [
      { name: 'Pizza Margherita', price: 1000 },
      { name: 'Pizza Quatro Queijos', price: 1200 },
      { name: 'Coca-Cola 0,33 L', price: 200 },
    ],
  },
  {
    owner: {
      email: 'sushi@kiksi.test',
      first_name: 'Sushi',
      last_name: 'do Tejo',
    },
    name: 'Sushi do Tejo',
    description: 'Sushi fresco e cozinha japonesa',
    category: 'Restaurantes',
    origin_country: 'Portugal',
    profile_image: photo('photo-1579871494447-9811cf80d66c'),
    cover_image: photo('photo-1553621042-f6e147245754'),
    address: 'Rua dos Fanqueiros 78, Lisboa',
    latitude: 38.7098,
    longitude: -9.1368,
    products: [
      { name: 'Combinado 24 peças', price: 2200 },
      { name: 'Gyozas de legumes', price: 600 },
      { name: 'Molho de soja extra', price: 100 },
    ],
  },
  // ---- As lojas de exemplo da web e da app (mesmos dados e fotos) ----
  {
    owner: {
      email: 'hamburguer@kiksi.test',
      first_name: 'Hambúrguer',
      last_name: 'do Chef',
    },
    name: 'Hambúrguer do Chef',
    description: 'Sabor premium artesanal com blends exclusivos',
    category: 'Alimentação',
    origin_country: 'Angola',
    profile_image: photo('photo-1550547660-d9450f859349'),
    cover_image: photo('photo-1565299624946-b28f40a0ae38'),
    address: 'Rua da Liberdade, 120, Lisboa',
    latitude: 38.7203,
    longitude: -9.1456,
    products: [
      { name: 'Classic Burger', price: 1000, description: 'Pão brioche, carne grelhada, queijo e molho da casa.', image: photo('photo-1550547660-d9450f859349') },
      { name: 'Artisanal Veggie', price: 890, description: 'Hambúrguer vegetariano de grão e legumes assados.', image: photo('photo-1568901346375-23c9450c58cd') },
      { name: 'Chicken Bowl', price: 950, description: 'Frango grelhado, arroz, legumes e molho de iogurte.', image: photo('photo-1504674900247-0877df9cc836') },
      { name: 'Batata Rústica', price: 450, description: 'Batata com casca, alecrim e flor de sal.', image: photo('photo-1573080496219-bb080dd4f877') },
    ],
  },
  {
    owner: {
      email: 'padaria@kiksi.test',
      first_name: 'Padaria',
      last_name: 'Artesanal',
    },
    name: 'Padaria Artesanal',
    description: 'Pão fresco diário, doces tradicionais e bolos',
    category: 'Alimentação',
    origin_country: 'Cabo Verde',
    profile_image: photo('photo-1509440159596-0249088772ff'),
    cover_image: photo('photo-1483695028939-5bb13f8648b0'),
    address: 'Av. Almirante Reis, 45, Lisboa',
    latitude: 38.7246,
    longitude: -9.1346,
    products: [
      { name: 'Pão de Milho', price: 320, description: 'Broa de milho cozida em forno a lenha.', image: photo('photo-1509440159596-0249088772ff') },
      { name: 'Bolo de Fubá', price: 600, description: 'Bolo caseiro de fubá, fofo e pouco doce.', image: photo('photo-1621303837174-89787a7d4729') },
      { name: 'Broa Tradicional', price: 480, description: 'Receita tradicional com farinha de milho e centeio.', image: photo('photo-1549931319-a545dcf3bc73') },
    ],
  },
  {
    owner: {
      email: 'mercado@kiksi.test',
      first_name: 'Mercado',
      last_name: 'Local',
    },
    name: 'Mercado Local',
    description: 'Produtos frescos direto da sua terra natal',
    category: 'Mercearia',
    origin_country: 'Brasil',
    profile_image: photo('photo-1504674900247-0877df9cc836'),
    cover_image: photo('photo-1542838132-92c53300491e'),
    address: 'Praça do Comércio, 8, Lisboa',
    latitude: 38.7077,
    longitude: -9.1365,
    products: [
      { name: 'Cesta de Frutas', price: 1200, description: 'Seleção de fruta da época.', image: photo('photo-1610832958506-aa56368176cf') },
      { name: 'Feijoada Pronta', price: 990, description: 'Feijoada completa, pronta a aquecer.', image: photo('photo-1544025162-d76694265947') },
      { name: 'Farofa Artesanal', price: 350, description: 'Farofa torrada com manteiga e bacon.', image: photo('photo-1596797038530-2c107229654b') },
      { name: 'Doce de Leite', price: 520, description: 'Doce de leite cremoso, feito em tacho.', image: photo('photo-1587049352846-4a222e784d38') },
    ],
  },
] as const;

const CUSTOMERS = [
  { email: 'cliente1@kiksi.test', first_name: 'Marta', last_name: 'Silva' },
  { email: 'cliente2@kiksi.test', first_name: 'Ricardo', last_name: 'Alves' },
  { email: 'cliente3@kiksi.test', first_name: 'Inês', last_name: 'Ferreira' },
] as const;

type StoreName = (typeof STORES)[number]['name'];

/**
 * Modelos de pedidos: loja + artigos (nome, quantidade) e entrega.
 * Uma loja por pedido, como no checkout. Sem morada = levantamento na loja.
 */
const ORDER_TEMPLATES: {
  customer: number;
  store: StoreName;
  items: [string, number][];
  address?: string;
  latitude?: number;
  longitude?: number;
  instructions?: string;
}[] = [
  {
    customer: 0,
    store: 'Tasca do Largo',
    items: [
      ['Bitoque com ovo', 2],
      ['Salada mista', 1],
      ['Água sem gás 0,5 L', 2],
      ['Pastel de nata', 3],
    ],
    address: 'Av. da Liberdade 45, 3.º Esq., Lisboa',
    latitude: 38.7166,
    longitude: -9.1422,
    instructions: 'Tocar à campainha do 3.º Esq. Deixar à porta.',
  },
  {
    customer: 1,
    store: 'Sushi do Tejo',
    items: [
      ['Combinado 24 peças', 1],
      ['Gyozas de legumes', 1],
      ['Molho de soja extra', 2],
    ],
    address: 'Rua da Prata 210, 1.º Dto., Lisboa',
    latitude: 38.7117,
    longitude: -9.1381,
  },
  {
    customer: 2,
    store: 'Pizzaria do Bairro',
    items: [
      ['Pizza Margherita', 1],
      ['Pizza Quatro Queijos', 1],
      ['Coca-Cola 0,33 L', 2],
    ],
    address: 'Rua Ferreira Borges 12, 2.º, Lisboa',
    latitude: 38.7167,
    longitude: -9.1643,
    instructions: 'Ligar quando chegar à porta do prédio.',
  },
  {
    // Levantamento na loja, paga ao levantar
    customer: 0,
    store: 'Tasca do Largo',
    items: [['Pastel de nata', 6]],
    instructions: 'Para levar, numa caixa.',
  },
];

async function upsertUser(
  email: string,
  first_name: string,
  last_name: string,
  passwordHash: string,
) {
  return prisma.user.upsert({
    where: { email },
    update: {},
    create: { email, first_name, last_name, password: passwordHash },
  });
}

async function main() {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);

  const category = await prisma.category.upsert({
    where: { name: 'Restaurantes' },
    update: {},
    create: { name: 'Restaurantes' },
  });

  // Lojas e produtos
  const products = new Map<
    string,
    { id: string; price: number; store_id: string }
  >();
  const storeIds = new Map<StoreName, string>();

  for (const s of STORES) {
    const owner = await upsertUser(
      s.owner.email,
      s.owner.first_name,
      s.owner.last_name,
      passwordHash,
    );

    const store = await prisma.store.upsert({
      where: { owner_id: owner.id },
      update: {
        address: s.address,
        latitude: s.latitude,
        longitude: s.longitude,
        description: s.description,
        profile_image: s.profile_image,
        cover_image: s.cover_image,
      },
      create: {
        name: s.name,
        description: s.description,
        address: s.address,
        latitude: s.latitude,
        longitude: s.longitude,
        category: s.category,
        origin_country: s.origin_country,
        profile_image: s.profile_image,
        cover_image: s.cover_image,
        owner_id: owner.id,
      },
    });
    storeIds.set(s.name, store.id);

    for (const p of s.products) {
      const product =
        (await prisma.product.findFirst({
          where: { store_id: store.id, name: p.name },
        })) ??
        (await prisma.product.create({
          data: {
            name: p.name,
            description: 'description' in p ? p.description : p.name,
            image_url: 'image' in p ? p.image : null,
            price: p.price,
            stock: 1000,
            store_id: store.id,
            category_id: category.id,
          },
        }));
      products.set(`${s.name}/${p.name}`, product);
    }
  }

  const customers: { id: string }[] = [];
  for (const c of CUSTOMERS) {
    customers.push(
      await upsertUser(c.email, c.first_name, c.last_name, passwordHash),
    );
  }

  // Pedido que acabou de chegar à loja (pago online, ou a pagar no levantamento)
  const createOrder = async (template: (typeof ORDER_TEMPLATES)[number]) => {
    const lines = template.items.map(([name, quantity]) => {
      const product = products.get(`${template.store}/${name}`)!;
      return { product_id: product.id, quantity, unit_price: product.price };
    });
    const total = lines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0);
    const shipping = template.address !== undefined;

    return prisma.order.create({
      data: {
        user_id: customers[template.customer].id,
        total,
        status: OrderStatus.PENDING,
        delivery_mode: shipping ? DeliveryMode.SHIPPING : DeliveryMode.PICKUP,
        payment_method: shipping
          ? PaymentMethod.ONLINE
          : PaymentMethod.AT_STORE,
        paid_at: shipping ? new Date() : null,
        delivery_address: template.address,
        delivery_latitude: template.latitude,
        delivery_longitude: template.longitude,
        delivery_instructions: template.instructions,
        status_history: { create: { status: OrderStatus.PENDING } },
        order_stores: {
          create: {
            store_id: storeIds.get(template.store)!,
            subtotal: total,
            items: { create: lines },
          },
        },
      },
    });
  };

  // Pedidos novos (repõe até OPEN_ORDERS_TARGET)
  const open = await prisma.order.count({
    where: {
      status: OrderStatus.PENDING,
      user_id: { in: customers.map((c) => c.id) },
    },
  });

  for (let i = open; i < OPEN_ORDERS_TARGET; i++) {
    await createOrder(ORDER_TEMPLATES[i % ORDER_TEMPLATES.length]);
  }

  console.log(
    `Seed concluído: ${Math.max(0, OPEN_ORDERS_TARGET - open)} pedido(s) novo(s) à espera da loja.`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
