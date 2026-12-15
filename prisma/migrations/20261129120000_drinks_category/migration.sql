-- Bebidas: a categoria de produto das bebidas (as de uma garrafeira e as da
-- ementa de um restaurante). É por ela que o filtro "Bebidas" do início as
-- encontra em todas as lojas.
INSERT INTO "categories" ("id", "name", "created_at", "updated_at")
VALUES (gen_random_uuid(), 'Bebidas', now(), now())
ON CONFLICT ("name") DO NOTHING;
