import axios from 'axios';
import { config } from '../config/env';
import { SKIP_REPLY_TOKEN } from '../prompts/taxPrompt';
import { logger } from '../utils/logger';
import { formatForWhatsApp, splitWhatsAppMessage } from '../utils/waFormatter';

const FONNTE_SEND_URL = 'https://api.fonnte.com/send';
const FONNTE_FETCH_GROUP_URL = 'https://api.fonnte.com/fetch-group';
const FONNTE_TIMEOUT_MS = 20000;
const FONNTE_SYNC_RETRY_DELAY_MS = 3000;
const MAX_WHATSAPP_CHARS = 3500;
const MIN_TYPING_DELAY_MS = 3000;
const MAX_TYPING_DELAY_MS = 5000;
const MULTI_CHUNK_DELAY_MS = 2000;

interface FonnteSendResponse {
  status?: boolean;
  detail?: string;
  reason?: string;
  id?: string[];
  [key: string]: unknown;
}

export interface SendGroupReplyParams {
  groupId: string;
  senderName: string;
  rawReply: string;
  processedFiles: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelayMs(minMs: number, maxMs: number): number {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

async function syncFonnteGroups(): Promise<boolean> {
  if (!config.fonnteToken) {
    return false;
  }

  const response = await axios.post<FonnteSendResponse>(
    FONNTE_FETCH_GROUP_URL,
    {},
    {
      headers: {
        Authorization: config.fonnteToken,
      },
      timeout: FONNTE_TIMEOUT_MS,
    },
  );

  return response.data?.status === true;
}

async function postToFonnte(groupId: string, message: string): Promise<FonnteSendResponse> {
  if (!config.fonnteToken) {
    throw new Error('FONNTE_TOKEN belum dikonfigurasi di file .env');
  }

  // WAJIB: Fonnte menggunakan raw device token di header Authorization TANPA prefix "Bearer "
  const response = await axios.post<FonnteSendResponse>(
    FONNTE_SEND_URL,
    {
      target: groupId,
      message,
      typing: true,
    },
    {
      headers: {
        Authorization: config.fonnteToken,
        'Content-Type': 'application/json',
      },
      timeout: FONNTE_TIMEOUT_MS,
    },
  );

  return response.data;
}

/**
 * Mengirim balasan AI ke grup WhatsApp melalui Fonnte API dengan:
 * - Filter pembatalan [SKIP_REPLY]
 * - Pembersihan format Markdown ke WhatsApp
 * - Jeda natural acak 3–5 detik sebelum mengirim
 * - Pemecahan otomatis jika melebihi 3.500 karakter (jeda 2 detik antar bagian)
 */
export async function sendGroupReply(params: SendGroupReplyParams): Promise<void> {
  const startedAt = Date.now();
  const trimmedRaw = params.rawReply.trim();

  if (!trimmedRaw || trimmedRaw.includes(SKIP_REPLY_TOKEN)) {
    logger.info('fonnte_reply_skipped', {
      groupId: params.groupId,
      senderName: params.senderName,
      files: params.processedFiles,
      status: 'skipped_non_tax',
    });
    return;
  }

  const formattedMessage = formatForWhatsApp(trimmedRaw);
  if (!formattedMessage) {
    logger.warn('fonnte_reply_empty_after_format', {
      groupId: params.groupId,
      senderName: params.senderName,
      files: params.processedFiles,
      status: 'skipped_empty',
    });
    return;
  }

  const chunks = splitWhatsAppMessage(formattedMessage, MAX_WHATSAPP_CHARS);

  // Jeda natural acak 3–5 detik agar terasa seperti konsultan manusia mengetik & aman dari deteksi spam WA
  const humanDelayMs = randomDelayMs(MIN_TYPING_DELAY_MS, MAX_TYPING_DELAY_MS);
  await sleep(humanDelayMs);

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const partLabel = `${i + 1}/${chunks.length}`;

    try {
      let fonnteResult = await postToFonnte(params.groupId, chunk);

      // Self-healing: jika Fonnte belum menyinkronkan grup baru ("invalid group id"),
      // panggil /fetch-group otomatis lalu ulangi pengiriman 1 kali.
      const rejectReason = String(fonnteResult?.reason ?? fonnteResult?.detail ?? '').toLowerCase();
      if (fonnteResult?.status === false && rejectReason.includes('invalid group id')) {
        logger.warn('fonnte_invalid_group_triggering_sync', {
          groupId: params.groupId,
          senderName: params.senderName,
          part: partLabel,
          status: 'syncing_groups',
        });

        const synced = await syncFonnteGroups();
        if (synced) {
          await sleep(FONNTE_SYNC_RETRY_DELAY_MS);
          fonnteResult = await postToFonnte(params.groupId, chunk);
        }
      }

      if (fonnteResult && fonnteResult.status === false) {
        logger.error('fonnte_api_rejected', {
          groupId: params.groupId,
          senderName: params.senderName,
          files: params.processedFiles,
          part: partLabel,
          reason: fonnteResult.reason ?? fonnteResult.detail ?? 'Unknown Fonnte error',
          status: 'fonnte_rejected',
        });
        return;
      }

      logger.info('fonnte_reply_sent', {
        groupId: params.groupId,
        senderName: params.senderName,
        files: params.processedFiles,
        part: partLabel,
        charCount: chunk.length,
        humanDelayMs: i === 0 ? humanDelayMs : MULTI_CHUNK_DELAY_MS,
        durationMs: Date.now() - startedAt,
        status: 'sent',
      });

      // Jeda 2 detik antar pesan apabila jawaban dipecah menjadi beberapa bagian
      if (i < chunks.length - 1) {
        await sleep(MULTI_CHUNK_DELAY_MS);
      }
    } catch (error: unknown) {
      logger.error('fonnte_send_failed', {
        groupId: params.groupId,
        senderName: params.senderName,
        files: params.processedFiles,
        part: partLabel,
        durationMs: Date.now() - startedAt,
        status: 'send_failed',
        error,
      });
      return;
    }
  }
}
