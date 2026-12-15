/**
 * Dados de base (sem dados de demonstração). Pode correr-se várias vezes:
 * só cria o que falta.
 *
 *   npx prisma db seed
 *
 * As categorias de produtos vêm das migrações; aqui fica a dos pratos dos
 * restaurantes ("Restaurantes"), que a web escolhe para os pratos. As contas,
 * lojas e pedidos são os que as pessoas criam na app.
 */
import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';

const prisma = new PrismaClient({
  adapter: new PrismaPg(
    new Pool({ connectionString: process.env.DATABASE_URL }),
  ),
});

const CATEGORIES = ['Restaurantes', 'Bebidas'];

async function main() {
  for (const name of CATEGORIES) {
    await prisma.category.upsert({
      where: { name },
      update: {},
      create: { name },
    });
  }
  console.log(`Seed concluído: categorias ${CATEGORIES.join(', ')}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
