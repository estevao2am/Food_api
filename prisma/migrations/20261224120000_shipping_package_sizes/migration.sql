-- Portes por tamanho da encomenda e rota (ver src/order/shipping.ts).

-- Tamanho da caixa de envio de cada produto (os que já existem ficam pequenos)
CREATE TYPE "PackageSize" AS ENUM ('SMALL', 'MEDIUM', 'LARGE');
ALTER TABLE "products" ADD COLUMN "package_size" "PackageSize" NOT NULL DEFAULT 'SMALL';

-- O envio de cada pedido: transportadora, tamanho que decidiu os portes e nº de seguimento
ALTER TABLE "orders" ADD COLUMN "shipping_carrier" TEXT;
ALTER TABLE "orders" ADD COLUMN "package_size" "PackageSize";
ALTER TABLE "orders" ADD COLUMN "tracking_number" VARCHAR(40);
