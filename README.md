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

### Orders

All order routes require authentication. Money is always in **cents** (`1250` = €12.50).

The cart is one `CART` order per user and can hold several stores. Checkout is per store: it moves that store's items into a new order, so every placed order has a single store and a single payment.

```
Shipping:  AWAITING_PAYMENT -> PENDING -> PREPARING -> SHIPPED -> DELIVERED -> COMPLETED
Pickup:    AWAITING_PAYMENT -> PENDING -> PREPARING -> READY -> COMPLETED
```

`AT_STORE` payment (pickup only) skips `AWAITING_PAYMENT`. Stock is reserved at checkout and goes back when an order is cancelled.

Cart
- `GET /order/cart` - Get (or create) the cart. Prices follow the products until checkout
- `DELETE /order/cart` - Empty the cart
- `POST /order/cart/item` - `{ product_id, quantity }` adds to what is already there
- `PATCH /order/cart/item/:productId` - `{ quantity }`
- `DELETE /order/cart/item/:productId`
- `POST /order/checkout` - `{ store_id, delivery_mode: SHIPPING|PICKUP, payment_method: ONLINE|AT_STORE, delivery_address? (shipping), delivery_latitude?, delivery_longitude?, delivery_instructions?, expected_total? }`. Fails with `out_of_stock` (409) or, when `expected_total` no longer matches, `price_changed` (409)

Customer
- `GET /order?status=&page=` - My orders
- `GET /order/:id` - Visible to the buyer and to the store once the order reached it
- `POST /order/:id/cancel` - `{ reason? }` while `AWAITING_PAYMENT` or `PENDING`
- `POST /order/:id/confirm` - `DELIVERED -> COMPLETED`. Done automatically after `ORDER_AUTO_COMPLETE_DAYS`

Store owner
- `GET /order/store?status=&page=` - Orders received by my store (unpaid ones are hidden)
- `PATCH /order/:id/status` - `{ status, reason? }`. Accept (`PREPARING`), `READY`/`SHIPPED`, `DELIVERED`, `COMPLETED` (pickup collected) or `CANCELLED` until it ships

Unpaid orders are cancelled after `ORDER_PAYMENT_TIMEOUT_MINUTES` (default 30).

### Payments (Stripe)

`ONLINE` orders are charged with Stripe PaymentIntents, in euros. Each attempt is stored in the `payments` table.

- `POST /payments/orders/:orderId` - Start (or resume) paying an `AWAITING_PAYMENT` order. Returns `{ payment_id, client_secret, amount, currency, expires_at }`: pass `client_secret` to the Payment Element (web, `stripe.confirmPayment`) or the PaymentSheet (mobile). Calling it again returns the same PaymentIntent
- `POST /payments/orders/:orderId/confirm` - Finish the payment in the backend, without waiting for the webhook. `{ payment_method: "pm_…" }` (created by Stripe in the app; `pm_card_visa` in test mode) confirms it here; with no body it only fetches the state from Stripe after the app confirmed. `{ mb_way_phone: "912345678" }` sends the payment request to the customer's MB WAY app. Returns `{ payment_status, next_action, client_secret, error, order }`: `succeeded` → order is `PENDING`; `requires_action` with `next_action: "mb_way_await_authorization"` → waiting for the customer to approve in the MB WAY app (call this again with no body every few seconds); other `requires_action` → the app authenticates (3D Secure) with `client_secret` and calls this again; `requires_payment_method` → the attempt failed, `error.message` says why (declined in the app, expired…) and the customer can try again. Declined card → `402 payment_declined`. MB WAY test numbers: `+351911111112` approves after ~30 s, `+351911111116` declines, `+351911111115` expires, any other number approves at once
- `POST /payments/webhook` - Called by Stripe (checks the `stripe-signature` header). Subscribe to `payment_intent.succeeded`, `payment_intent.canceled`, `charge.refunded` and `refund.failed`

When the payment succeeds, the webhook moves the order to `PENDING` (the store sees it). Once a minute the API also:
- cancels open PaymentIntents of orders that are no longer payable (expired or cancelled), so they can't be paid anymore;
- refunds paid orders that were cancelled (`refund_status: PENDING` → `COMPLETED`);
- refunds payments that arrive for an order that no longer expected them (paid after it expired).

Payment methods (card, MB WAY…) are turned on in the Stripe Dashboard. Avoid methods that take days to confirm (e.g. Multibanco) unless you raise `ORDER_PAYMENT_TIMEOUT_MINUTES`.

Local webhooks with the [Stripe CLI](https://docs.stripe.com/stripe-cli):

```bash
stripe listen \
  --events payment_intent.succeeded,payment_intent.canceled,charge.refunded,refund.failed \
  --forward-to localhost:3001/payments/webhook
# copy the whsec_... it prints into STRIPE_WEBHOOK_SECRET and restart the API
```

### Demo data

```bash
npx prisma db seed
```

Creates three stores in Lisbon (with coordinates), customers and up to 4 `PENDING` orders waiting for the store to accept them. Safe to run again: it tops them back up to 4. All accounts use the password `Kiksi123!`.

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

- `POST /product` - Create a product with image upload (`price` in cents, `stock`)
- `GET /product` - List products
- `GET /product/:id` - Get product by id
- `GET /product/store/:storeId` - List a store's products
- `PATCH /product/:id` - Update a product, including `stock` (store owner only)
- `DELETE /product/:id` - Deactivate a product (store owner only). Past orders keep pointing to it; it leaves listings and carts

## Authentication

Protected routes require a JWT token in the `Authorization` header:

```http
Authorization: Bearer <token>
```

## Notes

- Product creation expects an uploaded image file field named `image`.
- The app uses Cloudinary for image storage.
- Prisma schema is defined in `prisma/schema.prisma`.
