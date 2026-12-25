// Plaid client: sandbox only in Phase 1. plaid v51+ moved the classic
// Configuration/PlaidApi SDK to the 'plaid/legacy' entry point.
import { Configuration, PlaidApi, PlaidEnvironments } from 'plaid/legacy';
import { env, plaidEnvIsSandbox } from './env.js';
import { HttpError, requireConfigured } from './http.js';

let testPlaid = null;
/** Tests only: inject a fake PlaidApi (null to clear). */
export function __setPlaid(client) {
  testPlaid = client;
}

export function getPlaid() {
  requireConfigured(['plaid']);
  const e = env();
  if (!plaidEnvIsSandbox(e.plaidEnv)) throw new HttpError(503, 'plaid_env_refused', { allowed: 'sandbox' });
  if (testPlaid) return testPlaid;
  return new PlaidApi(
    new Configuration({
      basePath: PlaidEnvironments.sandbox,
      baseOptions: {
        timeout: 20_000,
        headers: { 'PLAID-CLIENT-ID': e.plaidClientId, 'PLAID-SECRET': e.plaidSecret },
      },
    }),
  );
}

/** Plaid error -> safe HttpError (never logs request config, which holds the secret). */
export function plaidError(err) {
  const data = err?.response?.data;
  console.error('[plaid] error', data?.error_code || err?.message);
  return new HttpError(502, 'plaid_error', data?.error_code ? { code: data.error_code } : {});
}
