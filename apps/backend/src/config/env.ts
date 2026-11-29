import { existsSync } from 'node:fs';
import { z } from 'zod';

// The backend refuses to start with a missing or wrong setting,
// instead of failing later in the middle of a sale.
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().startsWith('postgres'),
  JWT_SECRET: z.string().min(32),
  PIN_PEPPER: z.string().min(32),
  MQTT_URL: z.string().default('mqtt://localhost:1883'),
  // Which payment provider stands behind dynamic QR and integrated card.
  //   test: a provider that lives inside the backend, for development and the test environment (PAY-09)
  //   none: no provider; those two method types cannot be used
  PAYMENT_PROVIDER: z.enum(['test', 'none']).default('none'),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(): Env {
  // Node reads .env itself (no dotenv package). Real environment variables win.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error('Invalid environment:\n' + z.prettifyError(parsed.error));
  }
  return parsed.data;
}

export const env = loadEnv();
