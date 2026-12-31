import { BufferedBatch, IncomingAttachment } from '../types';
import { logger } from '../utils/logger';

interface BufferEntry {
  bufferKey: string;
  groupId: string;
  memberId: string;
  senderName: string;
  attachments: IncomingAttachment[];
  messages: string[];
  firstReceivedAt: number;
  timer: NodeJS.Timeout;
}

export interface EnqueueMessageInput {
  groupId: string;
  memberId: string;
  senderName: string;
  message: string;
  attachment?: IncomingAttachment;
  triggerTextOnly?: boolean;
  matchedKeywords?: string[];
}

export type BufferFlushHandler = (batch: BufferedBatch) => Promise<void> | void;

export interface BufferServiceOptions {
  debounceMs: number;
  maxAttachmentsPerBatch?: number;
  onFlush: BufferFlushHandler;
}

/**
 * Smart Debounce Buffer per kunci `${sender}_${member}`.
 *
 * - Memulai buffer HANYA ketika ada lampiran PDF/foto yang didukung.
 * - Menggabungkan lampiran tambahan dan pesan teks susulan dari pengirim yang sama
 *   di grup yang sama selama masih dalam rentang jeda `debounceMs`, lalu mereset timer.
 * - Mengabaikan pesan teks biasa apabila tidak ada buffer aktif yang menunggu untuk member tersebut.
 */
export class BufferService {
  private readonly buffers = new Map<string, BufferEntry>();
  private readonly debounceMs: number;
  private readonly maxAttachmentsPerBatch: number;
  private readonly onFlush: BufferFlushHandler;

  constructor(options: BufferServiceOptions) {
    this.debounceMs = options.debounceMs;
    this.maxAttachmentsPerBatch = options.maxAttachmentsPerBatch ?? 10;
    this.onFlush = options.onFlush;
  }

  public static buildKey(groupId: string, memberId: string): string {
    return `${groupId}_${memberId}`;
  }

  /**
   * Memproses pesan masuk ke buffer.
   * Mengembalikan `true` jika pesan diterima ke buffer, `false` jika diabaikan.
   */
  public enqueue(input: EnqueueMessageInput): boolean {
    const bufferKey = BufferService.buildKey(input.groupId, input.memberId);
    const trimmedMessage = input.message.trim();
    const existing = this.buffers.get(bufferKey);

    // Kasus 1: Pesan teks biasa tanpa lampiran yang didukung
    if (!input.attachment) {
      if (!existing) {
        // Jika teks mengandung kata kunci pemicu pajak, mulai buffer teks saja (tetap pakai Smart Debounce)
        if (input.triggerTextOnly && trimmedMessage.length > 0) {
          const textEntry: BufferEntry = {
            bufferKey,
            groupId: input.groupId,
            memberId: input.memberId,
            senderName: input.senderName.trim() || 'Klien',
            attachments: [],
            messages: [trimmedMessage],
            firstReceivedAt: Date.now(),
            timer: this.createTimer(bufferKey),
          };

          this.buffers.set(bufferKey, textEntry);

          logger.info('buffer_started_text_trigger', {
            groupId: textEntry.groupId,
            memberId: textEntry.memberId,
            senderName: textEntry.senderName,
            matchedKeywords: input.matchedKeywords,
            debounceMs: this.debounceMs,
            status: 'waiting_debounce_text',
          });

          return true;
        }

        // Obrolan biasa di grup tanpa lampiran & tanpa kata kunci pemicu -> abaikan 100%
        return false;
      }

      if (trimmedMessage.length > 0) {
        existing.messages.push(trimmedMessage);
      }
      if (input.senderName.trim().length > 0) {
        existing.senderName = input.senderName.trim();
      }

      this.resetTimer(existing);

      logger.info('buffer_followup_text_appended', {
        groupId: existing.groupId,
        memberId: existing.memberId,
        senderName: existing.senderName,
        files: existing.attachments.map((item) => item.filename),
        messageCount: existing.messages.length,
        debounceMs: this.debounceMs,
        status: 'timer_reset',
      });

      return true;
    }

    // Kasus 2: Pesan berisi lampiran PDF / foto yang didukung
    if (existing) {
      const isDuplicateUrl = existing.attachments.some(
        (item) => item.url === input.attachment!.url,
      );

      if (isDuplicateUrl) {
        logger.warn('buffer_duplicate_attachment_skipped', {
          groupId: existing.groupId,
          memberId: existing.memberId,
          senderName: existing.senderName,
          filename: input.attachment.filename,
          status: 'duplicate_skipped',
        });
      } else if (existing.attachments.length >= this.maxAttachmentsPerBatch) {
        logger.warn('buffer_max_attachments_reached', {
          groupId: existing.groupId,
          memberId: existing.memberId,
          senderName: existing.senderName,
          filename: input.attachment.filename,
          maxAttachments: this.maxAttachmentsPerBatch,
          status: 'limit_reached',
        });
      } else {
        existing.attachments.push(input.attachment);
      }

      if (trimmedMessage.length > 0) {
        existing.messages.push(trimmedMessage);
      }
      if (input.senderName.trim().length > 0) {
        existing.senderName = input.senderName.trim();
      }

      this.resetTimer(existing);

      logger.info('buffer_attachment_appended', {
        groupId: existing.groupId,
        memberId: existing.memberId,
        senderName: existing.senderName,
        filename: input.attachment.filename,
        totalAttachments: existing.attachments.length,
        debounceMs: this.debounceMs,
        status: 'timer_reset',
      });

      return true;
    }

    // Belum ada buffer untuk member ini -> buat buffer baru
    const entry: BufferEntry = {
      bufferKey,
      groupId: input.groupId,
      memberId: input.memberId,
      senderName: input.senderName.trim() || 'Klien',
      attachments: [input.attachment],
      messages: trimmedMessage.length > 0 ? [trimmedMessage] : [],
      firstReceivedAt: Date.now(),
      timer: this.createTimer(bufferKey),
    };

    this.buffers.set(bufferKey, entry);

    logger.info('buffer_started', {
      groupId: entry.groupId,
      memberId: entry.memberId,
      senderName: entry.senderName,
      filename: input.attachment.filename,
      hasCaption: trimmedMessage.length > 0,
      debounceMs: this.debounceMs,
      status: 'waiting_debounce',
    });

    return true;
  }

  public getPendingCount(): number {
    return this.buffers.size;
  }

  public shutdown(): void {
    for (const entry of this.buffers.values()) {
      clearTimeout(entry.timer);
    }
    this.buffers.clear();
  }

  private createTimer(bufferKey: string): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.flush(bufferKey);
    }, this.debounceMs);
    timer.unref?.();
    return timer;
  }

  private resetTimer(entry: BufferEntry): void {
    clearTimeout(entry.timer);
    entry.timer = this.createTimer(entry.bufferKey);
  }

  private flush(bufferKey: string): void {
    const entry = this.buffers.get(bufferKey);
    if (!entry) {
      return;
    }

    // Hapus dari map terlebih dahulu agar kiriman baru selama proses AI masuk ke batch terpisah
    this.buffers.delete(bufferKey);

    const batch: BufferedBatch = {
      bufferKey: entry.bufferKey,
      groupId: entry.groupId,
      memberId: entry.memberId,
      senderName: entry.senderName,
      attachments: [...entry.attachments],
      messages: [...entry.messages],
      firstReceivedAt: entry.firstReceivedAt,
      flushedAt: Date.now(),
    };

    logger.info('buffer_flushed', {
      groupId: batch.groupId,
      memberId: batch.memberId,
      senderName: batch.senderName,
      files: batch.attachments.map((item) => item.filename),
      messageCount: batch.messages.length,
      waitDurationMs: batch.flushedAt - batch.firstReceivedAt,
      status: 'flushed_to_ai',
    });

    void Promise.resolve(this.onFlush(batch)).catch((error: unknown) => {
      logger.error('buffer_flush_handler_failed', {
        groupId: batch.groupId,
        memberId: batch.memberId,
        senderName: batch.senderName,
        files: batch.attachments.map((item) => item.filename),
        status: 'flush_error',
        error,
      });
    });
  }
}
