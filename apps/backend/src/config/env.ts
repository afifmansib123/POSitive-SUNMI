import { existsSync } from 'node:fs';
import { z } from 'zod';

// The backend refuses to start with a missing or wrong setting,
// instead of failing later in the middle of a sale.
const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(3000),
    DATABASE_URL: z.string().startsWith('postgres'),
    JWT_SECRET: z.string().min(32),
    PIN_PEPPER: z.string().min(32),
    MQTT_URL: z.string().default('mqtt://localhost:1883'),
    // Chapter 41: the broker as the DEVICES reach it (MQTT over a WebSocket; in production
    // wss:// behind the same HTTPS as the API), and how they are let in.
    //   open     nobody is asked who they are: development and tests
    //   dynsec   mosquitto's dynamic security: the backend signs in with MQTT_USERNAME and
    //            MQTT_PASSWORD and makes one account per shop that may listen to that shop only
    MQTT_DEVICE_URL: z.string().default('ws://localhost:9001'),
    MQTT_ACCOUNTS: z.enum(['open', 'dynsec']).default('open'),
    MQTT_USERNAME: z.string().optional(),
    MQTT_PASSWORD: z.string().optional(),
    // A shop's broker password is worked out from this and the shop's id; it is never stored.
    MQTT_DEVICE_SECRET: z.string().min(32).optional(),
    // REL-04: a terminal whose app is older than this must update before it sells. 0.0.0: none.
    MIN_APP_VERSION: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/).default('0.0.0'),
    // Which payment provider stands behind dynamic QR and integrated card.
    //   test: a provider that lives inside the backend, for development and the test environment (PAY-09)
    //   none: no provider; those two method types cannot be used
    PAYMENT_PROVIDER: z.enum(['test', 'none']).default('none'),
    // Chapter 29: where a shop's pictures are kept (its logo, what its receipts and the
    // customer's display show).
    //   s3    in the bucket S3_BUCKET, under positive/<shop code>/, with the key named below
    //   disk  in the folder PICTURE_DIR on this machine: development without a bucket, and tests
    // Not said: s3 when a bucket is named, disk when none is.
    PICTURE_STORE: z.enum(['s3', 'disk']).optional(),
    PICTURE_DIR: z.string().default('.pictures'),
    S3_BUCKET: z.string().optional(),
    AWS_REGION: z.string().optional(),
    AWS_ACCESS_KEY_ID: z.string().optional(),
    AWS_SECRET_ACCESS_KEY: z.string().optional(),
  })
  .transform((e) => ({ ...e, PICTURE_STORE: e.PICTURE_STORE ?? (e.S3_BUCKET ? ('s3' as const) : ('disk' as const)) }))
  .refine((e) => e.PICTURE_STORE === 'disk' || (e.S3_BUCKET && e.AWS_REGION && e.AWS_ACCESS_KEY_ID && e.AWS_SECRET_ACCESS_KEY), { message: 'PICTURE_STORE=s3 needs S3_BUCKET, AWS_REGION, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY', path: ['PICTURE_STORE'] })
  .refine((e) => e.MQTT_ACCOUNTS === 'open' || (e.MQTT_USERNAME && e.MQTT_PASSWORD && e.MQTT_DEVICE_SECRET), { message: 'MQTT_ACCOUNTS=dynsec needs MQTT_USERNAME, MQTT_PASSWORD and MQTT_DEVICE_SECRET', path: ['MQTT_ACCOUNTS'] });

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
