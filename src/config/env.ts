import 'dotenv/config';

export interface AppConfig {
  port: number;
  fonnteToken: string;
  geminiApiKey: string;
  geminiModel: string;
  allowedGroupIds: string[];
  textTriggerKeywords: string[];
  debounceMs: number;
  maxFileSizeBytes: number;
  maxFileSizeMb: number;
  geminiTimeoutMs: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

const DEFAULT_TEXT_TRIGGER_KEYWORDS = [
  'pajak',
  'tanya',
  'tax',
  'tarif',
  'jasa',
  'badan',
  'masa',
  'PPN',
  'PPh',
];

function parseCommaList(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

const maxFileSizeMb = parsePositiveInt(process.env.MAX_FILE_SIZE_MB, 15);
const parsedTriggerKeywords = parseCommaList(process.env.TEXT_TRIGGER_KEYWORDS);

export const config: AppConfig = {
  port: parsePositiveInt(process.env.PORT, 3000),
  fonnteToken: (process.env.FONNTE_TOKEN ?? '').trim(),
  geminiApiKey: (process.env.GEMINI_API_KEY ?? '').trim(),
  // Default menggunakan gemini-3.5-flash-lite (cepat, multimodal PDF/gambar, dan aktif di Free Tier)
  geminiModel: (process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite',
  allowedGroupIds: parseCommaList(process.env.ALLOWED_GROUP_IDS),
  textTriggerKeywords:
    parsedTriggerKeywords.length > 0
      ? parsedTriggerKeywords
      : DEFAULT_TEXT_TRIGGER_KEYWORDS,
  debounceMs: parsePositiveInt(process.env.DEBOUNCE_MS, 8000),
  maxFileSizeMb,
  maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
  geminiTimeoutMs: parsePositiveInt(process.env.GEMINI_TIMEOUT_MS, 90000),
};

export function validateStartupConfig(): string[] {
  const warnings: string[] = [];

  if (!config.geminiApiKey) {
    warnings.push('GEMINI_API_KEY belum diisi di .env — pemrosesan AI akan gagal sampai API key diatur.');
  }
  if (!config.fonnteToken) {
    warnings.push('FONNTE_TOKEN belum diisi di .env — pengiriman balasan ke WhatsApp akan gagal sampai token diatur.');
  }
  if (config.fonnteToken.toLowerCase().startsWith('bearer ')) {
    warnings.push('FONNTE_TOKEN terdeteksi mengandung prefix "Bearer ". Fonnte membutuhkan raw token tanpa prefix "Bearer ".');
  }

  return warnings;
}
