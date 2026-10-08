# API NestJS - Store and Product Management

<p align="center">
  <img src="https://nestjs.com/img/logo-small.svg" alt="NestJS Logo" width="140" />
</p>

This project is a NestJS API for managing users, stores, categories, and products. It uses Prisma with PostgreSQL and includes authentication, file upload support, and Cloudinary integration for product images.

## Features

- User registration and authentication with JWT
- Store creation and ownership validation
- Category management
- Product creation with image upload
- Prisma ORM integration with PostgreSQL
- Protected routes with authentication guard

## Tech Stack

- NestJS
- TypeScript
- Prisma ORM
- PostgreSQL
- JWT authentication
- Multer
- Cloudinary

## Project setup

1. Install dependencies

```bash
npm install
```

2. Configure environment variables

Create a `.env` file with at least:

```env
DATABASE_URL=your_postgres_connection_string
JWT_SECRET=your_jwt_secret
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
```

3. Generate Prisma client

```bash
npx prisma generate
```

4. Run database migrations

```bash
npx prisma migrate dev
```

5. Start the application

```bash
npm run start:dev
```

## API Routes

### Users

- `POST /users` - Create a new user
- `POST /users/login` - Login and receive `access_token` + `refresh_token`
- `POST /users/refresh` - Exchange a refresh token for a new pair (the old one stops working)
- `POST /users/logout` - Revoke a refresh token
- `POST /users/password/forgot` - Email a 6-digit reset code (always answers 200)
- `POST /users/password/reset` - `{ email, code, password }`; ends every other session
- `GET /users/me` - Get authenticated user profile
- `GET /users/:id` - Get user by id

### Couriers (app do estafeta)

Registo (público), em três passos:

- `POST /courier/signup/start` - `{ email, phone }` → checks both are free (`409 email_taken` / `phone_taken`) and sends the SMS code. Calling it again resends (max. once every 30 s). While no SMS provider is configured, the code is logged and, outside production, returned as `dev_code`.
- `POST /courier/signup/verify-phone` - `{ phone, code }` → `{ phone_token }` (30 min)
- `POST /courier/signup` - account + personal data + IBAN + `phone_token` → tokens; the courier starts as `PENDING`

Estafeta autenticado:

- `GET /courier/me` / `PATCH /courier/me` - Profile (the full IBAN is never returned, only `iban_masked`)
- `POST /courier/me/documents/:type` - Multipart field `file` (JPG/PNG, 8 MB). Types: `SELFIE`, `ID_FRONT`, `ID_BACK`, `DRIVING_LICENSE`, `INSURANCE`. Stored as private files in Cloudinary.
- `PATCH /courier/me/status` - `AVAILABLE` / `OFFLINE` (only approved couriers can go `AVAILABLE`)
- `GET /courier/deliveries/available` - `CONFIRMED`/`PROCESSING` orders without a courier
- `PATCH /courier/deliveries/:orderId/accept` → `pickup` → `complete`
- `GET /courier/me/active-delivery` - `{ data: order | null }`
- `GET /courier/me/earnings?from=&to=` - Delivered orders and `total_cents` in the range (max. 92 days)
- `GET /courier/me/deliveries` - Full history

Back-office (header `x-admin-key: $ADMIN_API_KEY`):

- `GET /admin/couriers?approval_status=PENDING` - Applications with temporary (15 min) document URLs
- `PATCH /admin/couriers/:id/approval` - `{ status: "APPROVED" | "REJECTED", reason? }` (reason required to reject; shown in the app)
- `PATCH /admin/couriers/:id/documents/:type` - `{ status, reason? }`

```bash
curl -X PATCH http://localhost:3001/admin/couriers/<id>/approval \
  -H "x-admin-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
  -d '{"status":"APPROVED"}'
```

### Orders

- `POST /order/checkout` - `{ delivery_address, delivery_latitude?, delivery_longitude?, delivery_instructions? }` closes the cart (`PENDING`) and sets `delivery_fee_cents`. Couriers only see the order once it is `CONFIRMED` (store confirmation is not implemented yet).

### Demo data

```bash
npx prisma db seed
```

Creates three stores in Lisbon (with coordinates), customers and up to 4 orders ready for pickup. Safe to run again: it tops the open orders back up to 4. Courier accounts (password `Kiksi123!`): `demo@kiksi.pt` (approved) and `pendente@kiksi.pt` (pending).

### Stores

- `POST /store` - Create a store for the authenticated user
- `GET /store` - List stores
- `GET /store/:id` - Get store by id
- `PATCH /store/:id` - Update a store
- `DELETE /store/:id` - Delete a store

### Categories

- `POST /category` - Create a category
- `GET /category` - List categories
- `GET /category/:id` - Get category by id
- `PATCH /category/:id` - Update a category
- `DELETE /category/:id` - Delete a category

### Products

- `POST /product` - Create a product with image upload
- `GET /product` - List products
- `GET /product/:id` - Get product by id
- `PATCH /product/:id` - Update a product
- `DELETE /product/:id` - Delete a product

## Authentication

Protected routes require a JWT token in the `Authorization` header:

```http
Authorization: Bearer <token>
```

## Notes

- Product creation expects an uploaded image file field named `image`.
- The app uses Cloudinary for image storage.
- Prisma schema is defined in `prisma/schema.prisma`.
