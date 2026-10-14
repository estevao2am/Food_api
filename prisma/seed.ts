/**
 * Dados de demonstração. Pode correr-se várias vezes:
 * só cria o que falta e repõe até 4 pedidos novos (PENDING, à espera que a
 * loja os aceite). Os preços estão em cêntimos.
 *
 *   npx prisma db seed
 *
 * Contas (password Kiksi123!):
 *   cliente1..3@kiksi.test, tasca|pizzaria|sushi@kiksi.test (lojas)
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

const STORES = [
  {
    owner: {
      email: 'tasca@kiksi.test',
      first_name: 'Tasca',
      last_name: 'do Largo',
    },
    name: 'Tasca do Largo',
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
    address: 'Rua dos Fanqueiros 78, Lisboa',
    latitude: 38.7098,
    longitude: -9.1368,
    products: [
      { name: 'Combinado 24 peças', price: 2200 },
      { name: 'Gyozas de legumes', price: 600 },
      { name: 'Molho de soja extra', price: 100 },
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
      },
      create: {
        name: s.name,
        address: s.address,
        latitude: s.latitude,
        longitude: s.longitude,
        category: 'Restaurantes',
        origin_country: 'Portugal',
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
            description: p.name,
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
