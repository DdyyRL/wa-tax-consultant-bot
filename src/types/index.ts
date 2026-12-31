export type SupportedExtension = 'pdf' | 'jpg' | 'jpeg' | 'png' | 'webp';

export type SupportedMimeType =
  | 'application/pdf'
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp';

/**
 * Payload webhook standar dari Fonnte (POST /webhook/fonnte).
 * Field dibuat opsional karena Fonnte dapat mengirim struktur berbeda
 * tergantung tipe pesan (teks saja vs media/lampiran).
 */
export interface FonnteWebhookPayload {
  device?: string;
  sender?: string;
  member?: string;
  name?: string;
  message?: string;
  url?: string;
  filename?: string;
  extension?: string;
  location?: string;
  pesan?: string;
  pengirim?: string;
  [key: string]: unknown;
}

export interface IncomingAttachment {
  url: string;
  filename: string;
  extension: SupportedExtension;
  receivedAt: number;
}

export interface BufferedBatch {
  bufferKey: string;
  groupId: string;
  memberId: string;
  senderName: string;
  attachments: IncomingAttachment[];
  messages: string[];
  firstReceivedAt: number;
  flushedAt: number;
}

export interface DownloadedAttachment {
  filename: string;
  extension: SupportedExtension;
  mimeType: SupportedMimeType;
  base64Data: string;
  sizeBytes: number;
}

export interface GeminiAnalysisResult {
  rawText: string;
  shouldSkip: boolean;
  model: string;
  durationMs: number;
  processedFiles: string[];
  failedFiles: string[];
}
