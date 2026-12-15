-- Código de levantamento (4 algarismos) e as tentativas erradas da loja
ALTER TABLE "orders" ADD COLUMN     "pickup_code" VARCHAR(4),
ADD COLUMN     "pickup_code_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pickup_code_locked_until" TIMESTAMP(3);

-- Os levantamentos em curso também ficam com código (um por pedido, ao acaso)
UPDATE "orders"
SET "pickup_code" = lpad(floor(random() * 10000)::int::text, 4, '0')
WHERE "delivery_mode" = 'PICKUP'
  AND "status" IN ('AWAITING_PAYMENT', 'PENDING', 'PREPARING', 'READY');
