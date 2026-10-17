-- Categorias que as lojas escolhem ao criar um produto.
-- Sem elas, criar um produto falha (category_id é obrigatório).
INSERT INTO "categories" ("id", "name", "created_at", "updated_at")
VALUES
  (gen_random_uuid(), 'Eletrónica', now(), now()),
  (gen_random_uuid(), 'Moda', now(), now()),
  (gen_random_uuid(), 'Casa', now(), now()),
  (gen_random_uuid(), 'Desporto', now(), now()),
  (gen_random_uuid(), 'Livros', now(), now()),
  (gen_random_uuid(), 'Beleza', now(), now()),
  (gen_random_uuid(), 'Saúde', now(), now()),
  (gen_random_uuid(), 'Alimentação', now(), now()),
  (gen_random_uuid(), 'Automóvel', now(), now()),
  (gen_random_uuid(), 'Outros', now(), now())
ON CONFLICT ("name") DO NOTHING;
