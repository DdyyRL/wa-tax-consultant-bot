import express, { Request, Response } from 'express';
import path from 'node:path';
import { config, validateStartupConfig } from './config/env';
import { BufferService } from './services/bufferService';
import { sendGroupReply } from './services/fonnteService';
import { analyzeTaxBatchWithGemini } from './services/geminiService';
import {
  BufferedBatch,
  FonnteWebhookPayload,
  IncomingAttachment,
  SupportedExtension,
} from './types';
import { matchTextTriggerKeywords } from './utils/keywordMatcher';
import { logger } from './utils/logger';

const SUPPORTED_EXTENSIONS = new Set<SupportedExtension>([
  'pdf',
  'jpg',
  'jpeg',
  'png',
  'webp',
]);

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Normalisasi nomor WhatsApp (menghapus domain seperti @s.whatsapp.net dan karakter non-digit)
 * untuk deteksi anti-loop yang akurat antara `member` dan `device`.
 */
function normalizeWaIdentifier(raw: string): string {
  const withoutDomain = raw.split('@')[0] ?? raw;
  const digits = withoutDomain.replace(/\D/g, '');
  return digits || raw.trim().toLowerCase();
}

function isSameAccount(member: string, device: string): boolean {
  if (!member || !device) {
    return false;
  }
  if (member.trim().toLowerCase() === device.trim().toLowerCase()) {
    return true;
  }
  return normalizeWaIdentifier(member) === normalizeWaIdentifier(device);
}

function extractExtension(
  rawExtension: string,
  filename: string,
  url: string,
): SupportedExtension | null {
  const candidates: string[] = [];

  if (rawExtension) {
    candidates.push(rawExtension.replace(/^\./, '').toLowerCase());
  }

  if (filename) {
    const extFromName = path.extname(filename).replace(/^\./, '').toLowerCase();
    if (extFromName) {
      candidates.push(extFromName);
    }
  }

  if (url) {
    try {
      const parsed = new URL(url);
      const extFromUrl = path.extname(parsed.pathname).replace(/^\./, '').toLowerCase();
      if (extFromUrl) {
        candidates.push(extFromUrl);
      }
    } catch {
      // Abaikan jika URL tidak valid; akan divalidasi terpisah di bawah
    }
  }

  for (const candidate of candidates) {
    if (SUPPORTED_EXTENSIONS.has(candidate as SupportedExtension)) {
      return candidate as SupportedExtension;
    }
  }

  return null;
}

function isValidHttpUrl(rawUrl: string): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function buildAttachmentFromPayload(
  payload: FonnteWebhookPayload,
): IncomingAttachment | undefined {
  const url = asTrimmedString(payload.url);
  if (!isValidHttpUrl(url)) {
    return undefined;
  }

  const rawFilename = asTrimmedString(payload.filename);
  const rawExtension = asTrimmedString(payload.extension);
  const extension = extractExtension(rawExtension, rawFilename, url);

  if (!extension) {
    return undefined;
  }

  const fallbackName = `lampiran_${Date.now()}.${extension}`;
  const filename = rawFilename || fallbackName;

  return {
    url,
    filename,
    extension,
    receivedAt: Date.now(),
  };
}

async function processBufferedBatch(batch: BufferedBatch): Promise<void> {
  const pipelineStart = Date.now();
  const fileNames = batch.attachments.map((item) => item.filename);

  try {
    const analysis = await analyzeTaxBatchWithGemini(batch);

    if (analysis.shouldSkip) {
      logger.info('pipeline_skipped_non_tax', {
        groupId: batch.groupId,
        senderName: batch.senderName,
        files: analysis.processedFiles,
        durationMs: Date.now() - pipelineStart,
        status: 'skipped_reply',
      });
      return;
    }

    await sendGroupReply({
      groupId: batch.groupId,
      senderName: batch.senderName,
      rawReply: analysis.rawText,
      processedFiles: analysis.processedFiles,
    });

    logger.info('pipeline_completed', {
      groupId: batch.groupId,
      senderName: batch.senderName,
      files: analysis.processedFiles,
      durationMs: Date.now() - pipelineStart,
      status: 'success',
    });
  } catch (error: unknown) {
    logger.error('pipeline_failed', {
      groupId: batch.groupId,
      senderName: batch.senderName,
      files: fileNames,
      durationMs: Date.now() - pipelineStart,
      status: 'error',
      error,
    });
  }
}

const bufferService = new BufferService({
  debounceMs: config.debounceMs,
  onFlush: processBufferedBatch,
});

function handleIncomingWebhook(rawBody: unknown): void {
  if (!rawBody || typeof rawBody !== 'object') {
    logger.warn('webhook_invalid_payload', { status: 'ignored' });
    return;
  }

  const payload = rawBody as FonnteWebhookPayload;
  const device = asTrimmedString(payload.device);
  const sender = asTrimmedString(payload.sender);
  const member = asTrimmedString(payload.member);
  const senderName = asTrimmedString(payload.name) || 'Klien';
  const message = asTrimmedString(payload.message);
  const url = asTrimmedString(payload.url);

  // 1. Filter Grup: hanya proses pesan yang berasal dari grup WhatsApp (@g.us)
  if (!sender.toLowerCase().endsWith('@g.us')) {
    logger.info('webhook_ignored_non_group', {
      groupId: sender || 'unknown',
      senderName,
      status: 'ignored_non_group',
    });
    return;
  }

  // 2. Filter Anti-Loop: abaikan jika pesan berasal dari nomor bot/device sendiri atau tanpa member
  if (!member || isSameAccount(member, device)) {
    logger.info('webhook_ignored_self_or_system', {
      groupId: sender,
      memberId: member || 'none',
      senderName,
      status: 'ignored_anti_loop',
    });
    return;
  }

  // 3. Filter ALLOWED_GROUP_IDS atau Mode Discovery
  if (config.allowedGroupIds.length > 0) {
    if (!config.allowedGroupIds.includes(sender)) {
      logger.info('webhook_ignored_unlisted_group', {
        groupId: sender,
        senderName,
        status: 'ignored_group_not_allowed',
      });
      return;
    }
  } else {
    logger.info('DISCOVERY_MODE_GROUP_DETECTED', {
      groupId: sender,
      memberId: member,
      senderName,
      filename: asTrimmedString(payload.filename) || undefined,
      hint: `Salin Group ID "${sender}" ke ALLOWED_GROUP_IDS di file .env untuk membatasi grup aktif.`,
      status: 'discovery_mode',
    });
  }

  // 4. Deteksi lampiran PDF / Foto yang didukung (pdf, jpg, jpeg, png, webp)
  const attachment = buildAttachmentFromPayload(payload);

  if (url && !attachment) {
    logger.info('webhook_ignored_unsupported_attachment', {
      groupId: sender,
      memberId: member,
      senderName,
      filename: asTrimmedString(payload.filename) || 'unknown',
      extension: asTrimmedString(payload.extension) || 'unknown',
      status: 'ignored_unsupported_file',
    });
    return;
  }

  // 5. Deteksi kata kunci pemicu untuk pesan teks saja (tanpa membakar kuota Gemini untuk obrolan biasa)
  const matchedKeywords = !attachment
    ? matchTextTriggerKeywords(message, config.textTriggerKeywords)
    : [];

  // 6. Masukkan ke Smart Debounce Buffer
  const accepted = bufferService.enqueue({
    groupId: sender,
    memberId: member,
    senderName,
    message,
    attachment,
    triggerTextOnly: matchedKeywords.length > 0,
    matchedKeywords,
  });

  if (!accepted) {
    logger.info('webhook_ignored_plain_text_without_trigger', {
      groupId: sender,
      memberId: member,
      senderName,
      status: 'ignored_no_trigger',
    });
  }
}

export function createApp(): express.Express {
  const app = express();

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'wa-tax-consultant-bot',
      uptimeSeconds: Math.floor(process.uptime()),
      model: config.geminiModel,
      debounceMs: config.debounceMs,
      maxFileSizeMb: config.maxFileSizeMb,
      discoveryMode: config.allowedGroupIds.length === 0,
      allowedGroupsCount: config.allowedGroupIds.length,
      textTriggerKeywords: config.textTriggerKeywords,
      pendingBuffers: bufferService.getPendingCount(),
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/webhook/fonnte', (req: Request, res: Response) => {
    const payload = req.body;

    // Respon HTTP 200 secepat mungkin agar Fonnte tidak timeout
    res.status(200).json({
      status: 'ok',
      receivedAt: new Date().toISOString(),
    });

    // Jalankan pemrosesan secara asynchronous di background
    setImmediate(() => {
      try {
        handleIncomingWebhook(payload);
      } catch (error: unknown) {
        logger.error('webhook_handler_unhandled_error', {
          status: 'error',
          error,
        });
      }
    });
  });

  return app;
}

if (require.main === module) {
  const warnings = validateStartupConfig();
  for (const warning of warnings) {
    logger.warn('startup_config_warning', { warning, status: 'warning' });
  }

  const app = createApp();
  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info('server_started', {
      port: config.port,
      model: config.geminiModel,
      debounceMs: config.debounceMs,
      maxFileSizeMb: config.maxFileSizeMb,
      discoveryMode: config.allowedGroupIds.length === 0,
      allowedGroupsCount: config.allowedGroupIds.length,
      status: 'listening',
    });
  });

  const gracefulShutdown = (signal: string): void => {
    logger.info('server_shutting_down', { signal, status: 'stopping' });
    bufferService.shutdown();
    server.close(() => {
      logger.info('server_stopped', { signal, status: 'stopped' });
      process.exit(0);
    });
  };

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('unhandledRejection', (reason: unknown) => {
    logger.error('process_unhandled_rejection', { status: 'error', error: reason });
  });
  process.on('uncaughtException', (error: Error) => {
    logger.error('process_uncaught_exception', { status: 'error', error });
  });
}
