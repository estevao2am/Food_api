/**
 * Dados de demonstração para a app do estafeta (Kiksi). Pode correr-se várias vezes:
 * só cria o que falta e repõe até 4 pedidos prontos para entrega.
 *
 *   npx prisma db seed
 *
 * Contas (password Kiksi123!):
 *   demo@kiksi.pt       estafeta aprovado
 *   pendente@kiksi.pt   estafeta em análise
 *   cliente1..3@kiksi.test, tasca|pizzaria|sushi@kiksi.test (lojas)
 */
import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';
import {
  CourierApprovalStatus,
  CourierDocumentStatus,
  CourierDocumentType,
  OrderStatus,
  PrismaClient,
  VehicleType,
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
      { name: 'Bitoque com ovo', price: 11 },
      { name: 'Salada mista', price: 5 },
      { name: 'Água sem gás 0,5 L', price: 1 },
      { name: 'Pastel de nata', price: 2 },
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
      { name: 'Pizza Margherita', price: 10 },
      { name: 'Pizza Quatro Queijos', price: 12 },
      { name: 'Coca-Cola 0,33 L', price: 2 },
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
      { name: 'Combinado 24 peças', price: 22 },
      { name: 'Gyozas de legumes', price: 6 },
      { name: 'Molho de soja extra', price: 1 },
    ],
  },
] as const;

const CUSTOMERS = [
  { email: 'cliente1@kiksi.test', first_name: 'Marta', last_name: 'Silva' },
  { email: 'cliente2@kiksi.test', first_name: 'Ricardo', last_name: 'Alves' },
  { email: 'cliente3@kiksi.test', first_name: 'Inês', last_name: 'Ferreira' },
] as const;

type StoreName = (typeof STORES)[number]['name'];

/** Modelos de pedidos: lojas + artigos (nome, quantidade) e morada de entrega. */
const ORDER_TEMPLATES: {
  customer: number;
  items: Partial<Record<StoreName, [string, number][]>>;
  address: string;
  latitude: number;
  longitude: number;
  instructions?: string;
}[] = [
  {
    customer: 0,
    items: {
      'Tasca do Largo': [
        ['Bitoque com ovo', 2],
        ['Salada mista', 1],
        ['Água sem gás 0,5 L', 2],
        ['Pastel de nata', 3],
      ],
    },
    address: 'Av. da Liberdade 45, 3.º Esq., Lisboa',
    latitude: 38.7166,
    longitude: -9.1422,
    instructions: 'Tocar à campainha do 3.º Esq. Deixar à porta.',
  },
  {
    customer: 1,
    items: {
      'Sushi do Tejo': [
        ['Combinado 24 peças', 1],
        ['Gyozas de legumes', 1],
        ['Molho de soja extra', 2],
      ],
    },
    address: 'Rua da Prata 210, 1.º Dto., Lisboa',
    latitude: 38.7117,
    longitude: -9.1381,
  },
  {
    customer: 2,
    items: {
      'Pizzaria do Bairro': [
        ['Pizza Margherita', 1],
        ['Pizza Quatro Queijos', 1],
        ['Coca-Cola 0,33 L', 2],
      ],
    },
    address: 'Rua Ferreira Borges 12, 2.º, Lisboa',
    latitude: 38.7167,
    longitude: -9.1643,
    instructions: 'Ligar quando chegar à porta do prédio.',
  },
  {
    // Duas lojas: o estafeta recolhe nas duas antes de entregar
    customer: 0,
    items: {
      'Tasca do Largo': [['Pastel de nata', 6]],
      'Sushi do Tejo': [['Combinado 24 peças', 1]],
    },
    address: 'Rua Augusta 200, 4.º, Lisboa',
    latitude: 38.7105,
    longitude: -9.1377,
  },
];

const FEE_BASE = Number(process.env.DELIVERY_FEE_BASE_CENTS ?? 250);
const FEE_EXTRA_STORE = Number(
  process.env.DELIVERY_FEE_EXTRA_STORE_CENTS ?? 100,
);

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

  // Estafetas de teste (os mesmos que a app mostrava antes de ter backend)
  const demoUser = await upsertUser(
    'demo@kiksi.pt',
    'Rider',
    'Demo',
    passwordHash,
  );
  const demoCourier = await prisma.courier.upsert({
    where: { user_id: demoUser.id },
    update: {},
    create: {
      user_id: demoUser.id,
      phone: '912345678',
      phone_verified_at: new Date(),
      vehicle_type: VehicleType.E_BIKE,
      birth_date: new Date('1995-04-12T00:00:00Z'),
      nif: '123456789',
      address: 'Rua do Ouro 10',
      postal_code: '1100-060',
      city: 'Lisboa',
      iban: 'PT50000201231234567890154',
      iban_holder: 'Rider Demo',
      approval_status: CourierApprovalStatus.APPROVED,
      reviewed_at: new Date(),
    },
  });

  const pendingUser = await upsertUser(
    'pendente@kiksi.pt',
    'Rita',
    'Pendente',
    passwordHash,
  );
  const pendingCourier = await prisma.courier.upsert({
    where: { user_id: pendingUser.id },
    update: {},
    create: {
      user_id: pendingUser.id,
      phone: '913456789',
      phone_verified_at: new Date(),
      vehicle_type: VehicleType.BICYCLE,
      birth_date: new Date('1998-09-30T00:00:00Z'),
      nif: '123456789',
      address: 'Rua de Cedofeita 300',
      postal_code: '4050-180',
      city: 'Porto',
      iban: 'PT50000201231234567890154',
      iban_holder: 'Rita Pendente',
    },
  });

  // Documentos fictícios (não existem no Cloudinary: os URLs do back-office não abrem).
  const seedDocuments = async (
    courierId: string,
    status: CourierDocumentStatus,
  ) => {
    for (const type of [
      CourierDocumentType.SELFIE,
      CourierDocumentType.ID_FRONT,
      CourierDocumentType.ID_BACK,
    ]) {
      await prisma.courierDocument.upsert({
        where: { courier_id_type: { courier_id: courierId, type } },
        update: {},
        create: {
          courier_id: courierId,
          type,
          status,
          public_id: `seed/${type.toLowerCase()}`,
          format: 'jpg',
        },
      });
    }
  };
  await seedDocuments(demoCourier.id, CourierDocumentStatus.APPROVED);
  await seedDocuments(pendingCourier.id, CourierDocumentStatus.RECEIVED);

  const createOrder = async (
    template: (typeof ORDER_TEMPLATES)[number],
    extra: {
      status: OrderStatus;
      courier_id?: string;
      accepted_at?: Date;
      picked_up_at?: Date;
      delivered_at?: Date;
    },
  ) => {
    const stores = Object.entries(template.items) as [
      StoreName,
      [string, number][],
    ][];
    let total = 0;

    const order_stores = stores.map(([storeName, items]) => {
      const lines = items.map(([name, quantity]) => {
        const product = products.get(`${storeName}/${name}`)!;
        return { product_id: product.id, quantity, unit_price: product.price };
      });
      const subtotal = lines.reduce(
        (sum, l) => sum + l.unit_price * l.quantity,
        0,
      );
      total += subtotal;
      return {
        store_id: storeIds.get(storeName)!,
        subtotal,
        items: { create: lines },
      };
    });

    return prisma.order.create({
      data: {
        user_id: customers[template.customer].id,
        total,
        delivery_address: template.address,
        delivery_latitude: template.latitude,
        delivery_longitude: template.longitude,
        delivery_instructions: template.instructions,
        delivery_fee_cents: FEE_BASE + FEE_EXTRA_STORE * (stores.length - 1),
        order_stores: { create: order_stores },
        ...extra,
      },
    });
  };

  // Histórico para o ecrã de ganhos não começar vazio (só na primeira vez)
  const demoDeliveries = await prisma.order.count({
    where: { courier_id: demoCourier.id },
  });
  if (demoDeliveries === 0) {
    for (const [i, hoursAgo] of [3, 1].entries()) {
      const deliveredAt = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
      await createOrder(ORDER_TEMPLATES[i + 1], {
        status: OrderStatus.DELIVERED,
        courier_id: demoCourier.id,
        accepted_at: new Date(deliveredAt.getTime() - 25 * 60 * 1000),
        picked_up_at: new Date(deliveredAt.getTime() - 12 * 60 * 1000),
        delivered_at: deliveredAt,
      });
    }
  }

  // Pedidos prontos para recolha (repõe até OPEN_ORDERS_TARGET)
  const open = await prisma.order.count({
    where: {
      courier_id: null,
      status: OrderStatus.CONFIRMED,
      user_id: { in: customers.map((c) => c.id) },
    },
  });

  for (let i = open; i < OPEN_ORDERS_TARGET; i++) {
    await createOrder(ORDER_TEMPLATES[i % ORDER_TEMPLATES.length], {
      status: OrderStatus.CONFIRMED,
    });
  }

  console.log(
    `Seed concluído: ${Math.max(0, OPEN_ORDERS_TARGET - open)} pedido(s) novo(s) prontos para entrega.`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
