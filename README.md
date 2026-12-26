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
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
FRONTEND_URL=http://localhost:3000
PLATFORM_FEE_PERCENT=5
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
- `GET /order/shipping-fee` - Fixed server-configured shipping fee in cents; default is €3.99
- `POST /order/checkout` - `{ store_id, delivery_mode: SHIPPING|PICKUP, payment_method: ONLINE|AT_STORE, delivery_address? (shipping), delivery_latitude?, delivery_longitude?, delivery_instructions?, pickup_at? (pickup), expected_total? }`. Fails with `out_of_stock` (409) or, when `expected_total` no longer matches, `price_changed` (409). When the store isn't taking orders now (see Opening hours), `store_closed` (409) with `reason` (`hours | paused | closure | temporarily_closed`) and `opens_at` (ISO or `null`); a `pickup_at` in the past or outside the store's hours gives `pickup_time_unavailable` (400). Shipping fee is added by the API and is never accepted from the client.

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

Seller payouts use Stripe Connect Express. The platform retains the configured 5% commission on product value; the fixed shipping fee is retained separately by the platform to cover delivery. The seller's connected account receives the remaining 95% of product value. Pickup orders have no shipping fee. Cancelling a successful payment reverses the seller transfer and refunds the platform fee. Each payment row records the split it was charged with (`platform_fee`, `seller_amount`, `destination_account`).

- `POST /payments/orders/:orderId` - Start (or resume) paying an `AWAITING_PAYMENT` order. Returns `{ payment_id, client_secret, amount, currency, expires_at }`: pass `client_secret` to the Payment Element (web, `stripe.confirmPayment`) or the PaymentSheet (mobile). Calling it again returns the same PaymentIntent
- `POST /payments/orders/:orderId/confirm` - Finish the payment in the backend, without waiting for the webhook. `{ payment_method: "pm_…" }` (created by Stripe in the app; `pm_card_visa` in test mode) confirms it here; with no body it only fetches the state from Stripe after the app confirmed. `{ mb_way_phone: "912345678" }` sends the payment request to the customer's MB WAY app. Returns `{ payment_status, next_action, client_secret, error, order }`: `succeeded` → order is `PENDING`; `requires_action` with `next_action: "mb_way_await_authorization"` → waiting for the customer to approve in the MB WAY app (call this again with no body every few seconds); other `requires_action` → the app authenticates (3D Secure) with `client_secret` and calls this again; `requires_payment_method` → the attempt failed, `error.message` says why (declined in the app, expired…) and the customer can try again. Declined card → `402 payment_declined`. MB WAY test numbers: `+351911111112` approves after ~30 s, `+351911111116` declines, `+351911111115` expires, any other number approves at once
- `POST /payments/webhook` - Called by Stripe (checks the `stripe-signature` header). Subscribe to `payment_intent.succeeded`, `payment_intent.canceled`, `charge.refunded` and `refund.failed`

When the payment succeeds, the webhook moves the order to `PENDING` (the store sees it). Once a minute the API also:

- cancels open PaymentIntents of orders that are no longer payable (expired or cancelled), so they can't be paid anymore;
- refunds paid orders that were cancelled (`refund_status: PENDING` → `COMPLETED`);
- refunds payments that arrive for an order that no longer expected them (paid after it expired).

Seller wallet (Coentros wallet; Stripe stays behind the scenes, see `WalletService`)

- `GET /payments/connect/account` - Activation status: `{ connected, transfers_enabled, payouts_enabled, requirements_due, platform_fee_percent }`; `requirements_due: 0` on a wallet that isn't active yet means Stripe is still verifying
- `POST /payments/connect/account-link` - Create or resume the Stripe-hosted verification of the store and its bank account; redirect the seller to the returned `url`. Stripe errors return `502 wallet_activation_failed` (the Stripe message is in the API log)
- `POST /payments/connect/bank-account-link` - Stripe-hosted page to change the payout bank account (Express accounts can't change it through the API)
- `GET /payments/connect/wallet` - `{ available_cents, instant_available_cents, instant_fee_rate, clearing_cents, clearing_available_on, pending_cents, pending_orders, platform_fee_percent, bank_account: { bank_name, last4, instant } | null, movements }`. `movements` mixes sales (`kind: "sale"`, with `gross_cents`, `commission_cents`, `net_cents` and `status: pending|available|refunded`) and withdrawals (`kind: "withdrawal"`, `method: standard|instant`, Stripe payout status, bank `reference` when Stripe has one), newest first (last 50)
- `POST /payments/connect/payout` - `{ amount_cents, request_id, method? }`; withdraws to the bank account. `method: "standard"` (default, free, 1–2 business days) uses `available_cents`; `method: "instant"` (arrives in minutes, minimum €0.40) uses `instant_available_cents`. Repeating a `request_id` returns the same withdrawal. Above the balance → `409 insufficient_available_balance`; instant to a bank account that doesn't support it → `409 instant_unavailable`; below €0.40 → `409 instant_minimum`; refused by Stripe → `409 payout_failed`

Balances:

- `pending_cents`: net of paid online sales whose order is still in progress;
- available: net of completed orders (the customer confirmed, or `ORDER_AUTO_COMPLETE_DAYS` passed) minus everything withdrawn, but never more than Stripe has actually released;
- `clearing_cents`: completed sales that Stripe hasn't released yet (7 days after payment for Portuguese accounts); `clearing_available_on` is the first release date;
- `instant_available_cents`: what an instant payout can send now, including clearing sales (card and MB WAY funds are instantly available in Stripe), still capped by completed orders. Stripe charges the platform 1% per instant payout; to pass a fee to the store, set it in Stripe's Platform Pricing Tool (Connect settings), and the wallet uses `instant_available.net_available`, so `instant_fee_rate` shows it.

Store accounts are created with Accounts v2 (`/v2/core/accounts`; Stripe rejects creating new Connect accounts with v1): `recipient` configuration with `stripe_balance.stripe_transfers`, Express dashboard, and the platform as `fees_collector` and `losses_collector` (Stripe's recommendation for destination charges). Status comes from the v2 account (`stripe_transfers` and `payouts` capabilities, requirements awaiting the user). The onboarding link, balance, payouts, bank account and Express dashboard link use v1 endpoints, which accept v2 account ids; the v2 account link is rejected in test mode for recipient accounts.

Withdrawals are serialized per store with a Postgres advisory lock, so two requests can't spend the same balance. Connected accounts use a manual payout schedule (Balance Settings API), so sales stay in the seller's Stripe balance until they withdraw from the wallet. It's set when the account is created and checked again before every wallet read or payout. Stripe requires manual balances to be paid out within 90 days (Portugal). Withdrawals go to a bank account (IBAN); Stripe doesn't pay out to MB WAY.

The store must complete Stripe onboarding and enable both charges and payouts before checkout payments or withdrawals can succeed. Configure `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `FRONTEND_URL` for the real deployment. `PLATFORM_FEE_PERCENT` defaults to `5`. Shipping fees depend on the order's package size and route (mainland or islands); the rate table is in `src/order/shipping.ts`. Apply Prisma migrations before deploying the API.

Payment methods (card, MB WAY…) are turned on in the Stripe Dashboard. Avoid methods that take days to confirm (e.g. Multibanco) unless you raise `ORDER_PAYMENT_TIMEOUT_MINUTES`.

Local webhooks with the [Stripe CLI](https://docs.stripe.com/stripe-cli):

```bash
stripe listen \
  --events payment_intent.succeeded,payment_intent.canceled,charge.refunded,refund.failed \
  --forward-to localhost:3001/payments/webhook
# copy the whsec_... it prints into STRIPE_WEBHOOK_SECRET and restart the API
```

### Reports (store owner)

- `GET /report/sales?from=…&to=…` - Sales report for a period (ISO dates, `to` excluded, up to one year), built only from Stripe data: the store's succeeded PaymentIntents (Search API on `metadata.store_id`, created in the period, with `latest_charge`), its payouts and its balance. Pay-at-store orders don't go through Stripe and aren't included. Returns `{ from, to, account_created_at, summary, by_method, days, payments, wallet }`, amounts in cents. Each payment has `id` (pi_…), `order_id` (metadata), `paid_at` (charge date), `method`/`method_label` (e.g. `MB WAY`, `Cartão Visa •••• 4242`), `status: paid|refunded|partially_refunded`, `amount_cents` (paid by the customer), `retained_cents` (application fee: commission and shipping), `store_cents` (transferred to the store), `refunded_cents`, `store_refunded_cents` (transfer reversed in proportion) and `net_cents`. `summary` adds them up (`payments`, `retained_cents`, `store_cents`, `refunds`, `net_cents`, `average_cents`); `days` uses Lisbon dates. `wallet` has the account's current `available_cents`/`pending_cents` and the period's withdrawals with their totals. Without a Stripe account → `409 seller_payout_setup_required`; bad period → `400 invalid_report_period`. Search results can lag about a minute behind Stripe
- `GET /report/sales/pdf?from=…&to=…` - The same report as an A4 PDF download (`coentros-vendas-AAAA-MM.pdf`), with dates in Lisbon time

### Messages (customer ↔ store, about orders)

One conversation per customer and store; every message is about one of that customer's orders at that store. Writing is allowed only about orders that reached the store (paid, or pay-at-store) while they are in progress, and for 7 days after they are completed or cancelled; after that the conversation stays readable. Every route takes `?as=customer|store`: the side the caller speaks for (`store` = the owner of the conversation's store). Anyone who isn't that party gets `404`.

- `GET /messages/conversations?as=` - Inbox, latest activity first (up to 100; conversations without messages are hidden): `[{ id, side, store_id, other: { id, name, image }, last_message: { text, mine, created_at } | null, unread }]`. `other` is the store for the customer and the customer for the store
- `GET /messages/unread` - Unread messages for the menu badges: `{ customer, store }`
- `GET /messages/conversations/:id?as=&before=` - The latest 50 messages in chronological order (or the 50 before the ISO date `before`): `{ conversation, messages: [{ id, text, mine, order_id, created_at }], has_more, orders }`. `orders` lists the orders that can still be written about (`id, status, created_at, total_cents`; empty = read-only). Without `before`, it marks the conversation as read for that side
- `POST /messages/conversations/:id?as=` - Body `{ text, order_id }` (1–2000 characters, trimmed). Returns the new message. Order not open, or not between these two → `409 order_messages_closed`
- `POST /messages/orders/:orderId?as=` - Opens (or creates) the conversation with the other party of an order; with an optional `{ text }` it also sends the first message. Returns `{ conversation_id, message | null }`. Not a party → `404 order_not_found`; order not open → `409 order_messages_closed`

For now the web app polls (open conversation every 5 s, inbox every 15 s, badges every 30 s).

### Support ("Contactar a Coentros")

- `POST /support/requests` - Body `{ topic, message, order_id?, side? }`. `topic` is `order | payment | account | selling | other`; `message` is 10–2000 characters (trimmed); `order_id` must be one of the caller's orders (placed by them, or received by their store), otherwise `404 order_not_found`; `side` is `customer | store`. Emails the request to `SUPPORT_EMAIL` (reply-to is the user's email) with the user, their store and the order, then emails the user a confirmation. Returns `{ reference }` (e.g. `SUP-3FA9C1`). Up to 5 requests per user per hour (`429 support_rate_limited`, counted per API instance). Without `SUPPORT_EMAIL` → `503 support_unavailable`

Requests aren't stored in the database: the support inbox is the record.

### Demo data

```bash
npx prisma db seed
```

Creates demo stores in Lisbon (with coordinates): restaurants (category `Restaurantes`, including Angolan, Cape Verdean, Brazilian, Guinean and Mozambican ones with dishes and photos), a burger place, a bakery and a grocery, plus customers and up to 4 `PENDING` orders waiting for the store to accept them. Safe to run again: it tops them back up to 4. All accounts use the password `Kiksi123!`.

### Stores

- `POST /store` - Create a store for the authenticated user (multipart: fields + `profile_image`, `cover_image`)
- `GET /store?page=&limit=` - List stores, newest first (`limit` default 30, max 50)
- `GET /store/me` - The authenticated user's store
- `GET /store/:id` - Get store by id
- `PATCH /store` - Update the authenticated user's store (each user has one). Multipart like `POST /store`; only the fields sent change. `name`, `category`, `origin_country`, `description`, `address`, `latitude`, `longitude`; an empty `description`/`address` clears it; new `profile_image`/`cover_image` files replace the old ones. Returns the store like `GET /store/me`
- `PUT /store/hours` - Weekly hours and closures of the authenticated user's store (JSON, replaces both): `{ opening_hours: { mon: [{ open: "12:00", close: "15:00" }, …], …, sun: [] } | null, closures: [{ from: "YYYY-MM-DD", to: "YYYY-MM-DD", reason? }] }`. All 7 days are required; up to 3 non-overlapping ranges per day in `HH:MM`; a range whose `close` is at or before `open` ends the next day (`00:00`–`00:00` is the whole day). `null` = no hours: open at any time. Up to 30 closures (inclusive dates, at most 366 days each, `reason` up to 60 characters); closures that already ended are dropped. Invalid input → `400 invalid_opening_hours` with a Portuguese message. Returns the store like `GET /store/me`
- `PATCH /store/availability` - `{ paused_until?, temporarily_closed? }`. Only what is sent changes. `paused_until` (ISO, future, at most 7 days ahead) stops new orders until then, `null` lifts the pause (otherwise `400 invalid_pause`); `temporarily_closed: true` closes the store until the owner reopens it. Returns the store like `GET /store/me`

#### Opening hours

Times are always Lisbon time (`Europe/Lisbon`, daylight saving included). `GET /store`, `GET /store/me` and `GET /store/:id` return `opening_hours`, `closures`, `paused_until`, `temporarily_closed` and `is_open` (whether it takes orders at response time). The rules live in `src/store/opening-hours.ts`; the web app has the same file (`src/lib/opening-hours.ts`) so both always agree. Copy it to the other side when you change it.

### Categories

- `POST /category` - Create a category
- `GET /category` - List categories
- `GET /category/:id` - Get category by id
- `PATCH /category/:id` - Update a category
- `DELETE /category/:id` - Delete a category

### Products

- `POST /product` - Create a product with image upload (`price` in cents, `stock`)
- `GET /product?page=&limit=&q=&sort=&store_category=&country=` - List active products. `limit` default 10, max 50; `q` searches name and description (case-insensitive); `sort` is `recent` (default, newest first), `price_asc` or `price_desc`; `store_category` and `country` filter by the store's category and origin country, each a comma-separated list of the forms they may be stored in (e.g. `restaurante,Restaurantes`, `AO,Angola`), case-insensitive. Returns `{ data, pagination: { page, limit, total, totalPages, hasNextPage, hasPreviousPage } }`
- `GET /product/:id` - Get product by id
- `GET /product/store/:storeId?page=&limit=&q=` - List a store's products (same parameters)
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
