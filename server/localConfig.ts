import fs from 'node:fs';
import path from 'node:path';

export type ConfigSourceLocation =
  | 'env'
  | 'config/config.js'
  | 'public/config.js'
  | 'config.js'
  | 'none';

const PLACEHOLDER_TOKENS = [
  'SEU-PROJETO',
  'SUA_ANON_KEY',
  'MY_GEMINI_API_KEY',
  'MY_APP_URL',
  'YOUR_',
];

function isRealValue(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return !PLACEHOLDER_TOKENS.some((p) => trimmed.includes(p));
}

function parseConfigText(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  const keys = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY'];

  for (const key of keys) {
    // Matches `KEY: "value"`, `KEY: 'value'`, `"KEY": "value"`, or `KEY = "value"` without using eval
    const pattern = new RegExp(`["']?${key}["']?\\s*[:=]\\s*(['"\`])([^'"\`\\r\\n]+)\\1`);
    const match = pattern.exec(raw);
    if (match && isRealValue(match[2])) {
      result[key] = match[2].trim();
    }
  }

  return result;
}

function readFixedConfigFile(
  candidatePath: string,
  baseDir: string
): Record<string, string> | null {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(candidatePath);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    return null;
  }
  if (!fs.existsSync(resolvedTarget)) return null;
  try {
    const raw = fs.readFileSync(resolvedTarget, 'utf8');
    return parseConfigText(raw);
  } catch {
    return null;
  }
}

export function resolveSupabaseCredentials(): {
  url: string;
  key: string;
  source: ConfigSourceLocation;
} | null {
  const envUrl = process.env.SUPABASE_URL?.trim();
  const envKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.SUPABASE_ANON_KEY?.trim();

  if (isRealValue(envUrl) && isRealValue(envKey)) {
    return { url: envUrl, key: envKey, source: 'env' };
  }

  const rootDir = process.cwd();
  const candidates: Array<{
    location: Exclude<ConfigSourceLocation, 'env' | 'none'>;
    filePath: string;
    allowServiceRole: boolean;
  }> = [
    {
      location: 'config/config.js',
      filePath: path.resolve(rootDir, 'config', 'config.js'),
      allowServiceRole: true,
    },
    {
      location: 'public/config.js',
      filePath: path.resolve(rootDir, 'public', 'config.js'),
      allowServiceRole: false,
    },
    {
      location: 'config.js',
      filePath: path.resolve(rootDir, 'config.js'),
      allowServiceRole: true,
    },
  ];

  for (const item of candidates) {
    const parsed = readFixedConfigFile(item.filePath, rootDir);
    if (!parsed) continue;
    const url = parsed.SUPABASE_URL;
    const key =
      (item.allowServiceRole ? parsed.SUPABASE_SERVICE_ROLE_KEY : undefined) ||
      parsed.SUPABASE_ANON_KEY;
    if (isRealValue(url) && isRealValue(key)) {
      return { url, key, source: item.location };
    }
  }

  return null;
}

export function resolveServerConfigKey(keyName: 'GEMINI_API_KEY'): string {
  const envVal = process.env[keyName]?.trim();
  if (isRealValue(envVal)) return envVal;

  const rootDir = process.cwd();
  const configFile = readFixedConfigFile(path.resolve(rootDir, 'config', 'config.js'), rootDir);
  if (configFile && isRealValue(configFile[keyName])) {
    return configFile[keyName];
  }
  return '';
}
