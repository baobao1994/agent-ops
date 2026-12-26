import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServerEnvConfig {
  host: string;
  port: number;
  batchSize: number;
  maxZstdFileBytes: number;
  maxBodyFtsChars: number;
  webDistDir: string;
  version: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEB_DIST_DIR = path.resolve(__dirname, '../../../web/dist');

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function loadEnvConfig(env: NodeJS.ProcessEnv = process.env): ServerEnvConfig {
  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port: parsePositiveInt(env.PORT, 47400),
    batchSize: parsePositiveInt(env.AGENT_OPS_BATCH_SIZE, 25),
    maxZstdFileBytes: parsePositiveInt(env.AGENT_OPS_MAX_ZSTD_BYTES, 32 * 1024 * 1024),
    maxBodyFtsChars: parsePositiveInt(env.AGENT_OPS_MAX_FTS_CHARS, 32000),
    webDistDir: env.WEB_DIST_DIR?.trim()
      ? path.resolve(env.WEB_DIST_DIR.trim())
      : DEFAULT_WEB_DIST_DIR,
    version: '0.1.0',
  };
}
