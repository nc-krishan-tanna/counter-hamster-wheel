// Input for the Better Auth CLI only (`npx auth generate --config db/better-auth-operator.config.ts`),
// which writes the operator tables' SQL committed in db/src/migrations/0008_rate_limits_and_operators.ts.
import pg from 'pg';
import { createOperatorAuth } from '../api/src/tenancy/operator-auth.ts';

export const auth = createOperatorAuth({
  pool: new pg.Pool({ connectionString: process.env.DATABASE_URL_MIGRATE }),
  secret: process.env.BETTER_AUTH_OPERATOR_SECRET ?? 'cli-only-not-a-secret-cli-only-not-a-secret',
});
