import axios from 'axios';
import { GoogleGenAI } from '@google/genai';
import { config } from '../config/env';
import {
  buildTaxUserPrompt,
  SKIP_REPLY_TOKEN,
  TAX_CONSULTANT_SYSTEM_PROMPT,
} from '../prompts/taxPrompt';
import {
  BufferedBatch,
  DownloadedAttachment,
  GeminiAnalysisResult,
  IncomingAttachment,
  SupportedExtension,
  SupportedMimeType,
} from '../types';
import { logger } from '../utils/logger';

const EXTENSION_TO_MIME: Record<SupportedExtension, SupportedMimeType> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const ALLOWED_MIME_TYPES = new Set<SupportedMimeType>([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

// Batas total seluruh lampiran dalam satu batch agar memori server tetap aman
const MAX_TOTAL_BATCH_BYTES = 45 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30000;

let genAIClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  if (!config.geminiApiKey) {
    throw new Error('GEMINI_API_KEY belum dikonfigurasi di file .env');
  }

  if (!genAIClient) {
    genAIClient = new GoogleGenAI({
      apiKey: config.geminiApiKey,
      httpOptions: {
        timeout: config.geminiTimeoutMs,
      },
    });
  }

  return genAIClient;
}

/**
 * Deteksi MIME type dari magic bytes file agar akurat meskipun server
 * mengirim Content-Type generik seperti application/octet-stream.
 */
function detectMimeFromMagicBytes(buffer: Buffer): SupportedMimeType | null {
  if (buffer.length < 4) {
    return null;
  }

  // PDF: "%PDF" (25 50 44 46)
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return 'application/pdf';
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

function normalizeHeaderMime(contentTypeHeader: unknown): SupportedMimeType | null {
  if (typeof contentTypeHeader !== 'string') {
    return null;
  }

  const rawMime = contentTypeHeader.split(';')[0]?.trim().toLowerCase();
  if (!rawMime) {
    return null;
  }

  if (rawMime === 'image/jpg') {
    return 'image/jpeg';
  }

  if (ALLOWED_MIME_TYPES.has(rawMime as SupportedMimeType)) {
    return rawMime as SupportedMimeType;
  }

  return null;
}

function resolveMimeType(
  buffer: Buffer,
  contentTypeHeader: unknown,
  extension: SupportedExtension,
): SupportedMimeType {
  const fromMagic = detectMimeFromMagicBytes(buffer);
  if (fromMagic) {
    return fromMagic;
  }

  const fromHeader = normalizeHeaderMime(contentTypeHeader);
  if (fromHeader) {
    return fromHeader;
  }

  return EXTENSION_TO_MIME[extension];
}

async function downloadAttachment(
  attachment: IncomingAttachment,
  context: { groupId: string; senderName: string },
): Promise<DownloadedAttachment> {
  const startTime = Date.now();

  const response = await axios.get<ArrayBuffer>(attachment.url, {
    responseType: 'arraybuffer',
    timeout: DOWNLOAD_TIMEOUT_MS,
    maxContentLength: config.maxFileSizeBytes,
    maxBodyLength: config.maxFileSizeBytes,
    validateStatus: (status) => status >= 200 && status < 300,
  });

  const buffer = Buffer.from(response.data);

  if (buffer.length === 0) {
    throw new Error(`File ${attachment.filename} kosong (0 bytes).`);
  }

  if (buffer.length > config.maxFileSizeBytes) {
    throw new Error(
      `Ukuran file ${attachment.filename} (${(buffer.length / (1024 * 1024)).toFixed(2)} MB) melebihi batas maksimal ${config.maxFileSizeMb} MB.`,
    );
  }

  const mimeType = resolveMimeType(
    buffer,
    response.headers['content-type'],
    attachment.extension,
  );

  logger.info('attachment_downloaded', {
    groupId: context.groupId,
    senderName: context.senderName,
    filename: attachment.filename,
    mimeType,
    sizeBytes: buffer.length,
    durationMs: Date.now() - startTime,
    status: 'downloaded',
  });

  return {
    filename: attachment.filename,
    extension: attachment.extension,
    mimeType,
    base64Data: buffer.toString('base64'),
    sizeBytes: buffer.length,
  };
}

type InteractionInputPart =
  | { type: 'text'; text: string }
  | { type: 'document'; data: string; mime_type: 'application/pdf' }
  | { type: 'image'; data: string; mime_type: 'image/jpeg' | 'image/png' | 'image/webp' };

function extractResponseText(interaction: {
  output_text?: string | null;
  steps?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
}): string {
  if (typeof interaction.output_text === 'string' && interaction.output_text.trim().length > 0) {
    return interaction.output_text.trim();
  }

  if (!Array.isArray(interaction.steps)) {
    return '';
  }

  const parts: string[] = [];
  for (const step of interaction.steps) {
    if (step.type !== 'model_output' || !Array.isArray(step.content)) {
      continue;
    }
    for (const item of step.content) {
      if (item.type === 'text' && typeof item.text === 'string' && item.text.trim().length > 0) {
        parts.push(item.text.trim());
      }
    }
  }

  return parts.join('\n').trim();
}

/**
 * Mengunduh seluruh lampiran dalam batch dan mengirimkannya secara native multimodal
 * (inline base64 PDF/Image) ke Google Gemini API dalam satu request.
 */
export async function analyzeTaxBatchWithGemini(
  batch: BufferedBatch,
): Promise<GeminiAnalysisResult> {
  const startedAt = Date.now();
  const downloaded: DownloadedAttachment[] = [];
  const failedFiles: string[] = [];
  let totalBatchBytes = 0;

  for (const attachment of batch.attachments) {
    try {
      const file = await downloadAttachment(attachment, {
        groupId: batch.groupId,
        senderName: batch.senderName,
      });

      if (totalBatchBytes + file.sizeBytes > MAX_TOTAL_BATCH_BYTES) {
        logger.warn('attachment_batch_size_exceeded', {
          groupId: batch.groupId,
          senderName: batch.senderName,
          filename: attachment.filename,
          totalBatchBytes,
          status: 'skipped_batch_limit',
        });
        failedFiles.push(`${attachment.filename} (melebihi batas total batch)`);
        continue;
      }

      totalBatchBytes += file.sizeBytes;
      downloaded.push(file);
    } catch (error: unknown) {
      logger.error('attachment_download_failed', {
        groupId: batch.groupId,
        senderName: batch.senderName,
        filename: attachment.filename,
        status: 'download_failed',
        error,
      });
      failedFiles.push(attachment.filename);
    }
  }

  if (batch.attachments.length > 0 && downloaded.length === 0) {
    throw new Error(
      `Semua lampiran (${batch.attachments.length} file) gagal diunduh dari URL Fonnte.`,
    );
  }

  const userPrompt = buildTaxUserPrompt({
    senderName: batch.senderName,
    messages: batch.messages,
    fileNames: downloaded.map((item) => item.filename),
    failedFiles,
  });

  const inputParts: InteractionInputPart[] = [
    { type: 'text', text: userPrompt },
  ];

  for (const file of downloaded) {
    if (file.mimeType === 'application/pdf') {
      inputParts.push({
        type: 'document',
        data: file.base64Data,
        mime_type: 'application/pdf',
      });
    } else {
      inputParts.push({
        type: 'image',
        data: file.base64Data,
        mime_type: file.mimeType,
      });
    }
  }

  const ai = getGeminiClient();

  logger.info('gemini_request_started', {
    groupId: batch.groupId,
    senderName: batch.senderName,
    files: downloaded.map((item) => item.filename),
    mode: downloaded.length > 0 ? 'multimodal' : 'text_only',
    model: config.geminiModel,
    totalBytes: totalBatchBytes,
    status: 'calling_gemini',
  });

  const interaction = await ai.interactions.create({
    model: config.geminiModel,
    system_instruction: TAX_CONSULTANT_SYSTEM_PROMPT,
    input: inputParts,
    generation_config: {
      thinking_level: 'low',
    },
    // Tidak menyimpan dokumen pajak sensitif klien di server Gemini
    store: false,
  });

  const rawText = extractResponseText(
    interaction as {
      output_text?: string | null;
      steps?: Array<{
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
      }>;
    },
  );

  const durationMs = Date.now() - startedAt;
  const shouldSkip =
    rawText.length === 0 ||
    rawText === SKIP_REPLY_TOKEN ||
    rawText.includes(SKIP_REPLY_TOKEN);

  logger.info('gemini_request_completed', {
    groupId: batch.groupId,
    senderName: batch.senderName,
    files: downloaded.map((item) => item.filename),
    model: config.geminiModel,
    durationMs,
    replyLength: rawText.length,
    shouldSkip,
    status: shouldSkip ? 'skip_reply' : 'completed',
  });

  return {
    rawText,
    shouldSkip,
    model: config.geminiModel,
    durationMs,
    processedFiles: downloaded.map((item) => item.filename),
    failedFiles,
  };
}
