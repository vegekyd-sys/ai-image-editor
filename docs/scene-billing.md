# Scene shared credits

The internal `POST /api/internal/scene-billing` endpoint links a Scene user to the existing Makaron account, wallet, Stripe customer and subscriptions. Scene does not receive Makaron's Supabase service key, API credentials or Stripe key. The endpoint is inactive without a dedicated `SCENE_BILLING_SECRET` of at least 32 characters. Keep it server-only and use an independent value for each environment.

## Contract

- `identify` receives the SHA-256 digest of a Makaron API key. It checks the active record, returns its ID and owner and updates last use.
- `activate` verifies registration, reuses the atomic welcome grant and preserves already activated accounts.
- `balance` returns the available balance after trial expiration and the current rates. `history` returns one account's usage, per-model receipts or paid purchases. Scene restricts cross-product history and Stripe actions to browser sessions.
- `settle` validates server measurements and calculates credits using `src/lib/billing/scene-pricing.ts`. The candidate catalog includes storage with initial indexing, at 20 credits per minute of video and 2 per image. Search and Agent pricing combines provider costs before multiplying by 2 and rounding once. Model rates come from Scene's provider meters and Makaron's timed DeepSeek rate. No separate charge is recorded for an Agent's internal search.
- The authenticated Scene service reports the verified route. Subscription-covered uploads log zero credits with the actual model and full media duration. A mixed video is priced only for its API windows. Omitted routes retain standard prices. Search and Agent receipts preserve subscription calls at zero and charge other API calls normally. No account list or client-supplied waiver is used by this wallet.
- `checkout` accepts a known tier, plan and interval or a portal request. Stripe amounts, customer and return URL are derived on the server. Existing subscription and purchase webhooks grant credits. No checkout return parameter grants a balance.

## Database and deployment

Apply `supabase/migrations/20261214163500_scene_billing.sql` after the existing run attribution and trial migrations. The service-only function locks the same balance row used by Makaron. The unique owner and run ID claim one receipt in the same transaction as usage and any debit. Free receipts also work for an activated account with no balance row. They never initialize a wallet or issue credits. A fraction of a video credit is carried forward in units of 1/60,000 credit. Makaron usage logs retain the model names and aggregate counts. Scene project IDs stay in separate receipts because they belong to a different project namespace.

Configure the matching Scene API, indexer and Agent in the same environment. The Scene service uses a separate secret for the Agent. Shared-key validation and reading the wallet work while the Scene debit switch is off. Real debits depend on both the Scene switch and Makaron's billing setting. Pause at Scene first when rolling back. Retain the tables for reconciliation.

## Validation

```sh
pnpm exec vitest run __tests__/sceneBilling.test.ts __tests__/sceneCheckout.test.ts __tests__/billingWebhook.test.ts
pnpm exec tsc --noEmit
```

The SQL fixture `supabase/tests/scene-wallet.sql` creates roles and sample base tables. Run with `psql -X -v scene_disposable_fixture=1 -v ON_ERROR_STOP=1 -f supabase/tests/scene-wallet.sql` only on a fresh disposable local cluster over a Unix socket. It rejects existing auth schemas, roles and tables. It verifies service-only access, duplicate receipts, trial expiration, rounding, rollback and overdraft prevention. Use independent test credentials and a mock checkout for local UI verification.
