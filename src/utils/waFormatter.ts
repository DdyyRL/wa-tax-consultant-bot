/**
 * Mengonversi format Markdown standar dari output AI agar tampil rapi
 * dan natural di aplikasi WhatsApp (mobile & desktop).
 */
export function formatForWhatsApp(rawText: string): string {
  if (!rawText) {
    return '';
  }

  let text = rawText.replace(/\r\n/g, '\n');

  // Hapus fence code block (```lang ... ```) agar tidak berantakan di chat WA
  text = text.replace(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g, '$1');

  // Konversi heading Markdown (#, ##, ###, dst.) menjadi bold WhatsApp (*Judul*)
  text = text.replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*$/gm, (_match, heading: string) => {
    const cleanHeading = heading.replace(/\*\*/g, '').replace(/__/g, '').trim();
    return `*${cleanHeading}*`;
  });

  // Konversi bullet list dengan tanda bintang (* item) menjadi tanda hubung (- item)
  // sebelum memproses bold agar tidak bentrok dengan format *teks* WhatsApp
  text = text.replace(/^([ \t]*)\*[ \t]+/gm, '$1- ');

  // Konversi **teks** dan __teks__ menjadi *teks* (bold WhatsApp)
  text = text.replace(/\*\*(.+?)\*\*/gs, (_match, content: string) => `*${content.trim()}*`);
  text = text.replace(/__(.+?)__/gs, (_match, content: string) => `*${content.trim()}*`);

  // Konversi ~~teks~~ menjadi ~teks~ (strikethrough WhatsApp)
  text = text.replace(/~~(.+?)~~/g, '~$1~');

  // Konversi Markdown link [Label](https://...) menjadi Label (https://...)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)');

  // Hapus garis pemisah Markdown (---, ***, ___)
  text = text.replace(/^[ \t]*([-*_]){3,}[ \t]*$/gm, '');

  // Rapikan sisa spasi di akhir setiap baris
  text = text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n');

  // Batasi maksimal 2 newline berurutan agar jarak antar paragraf enak dibaca di HP
  text = text.replace(/\n{3,}/g, '\n\n');

  return text.trim();
}

/**
 * Memecah pesan WhatsApp yang melebihi batas karakter (default 3.500 karakter)
 * berdasarkan batas paragraf agar tidak terpotong di tengah kalimat atau format bold.
 */
export function splitWhatsAppMessage(text: string, maxLength = 3500): string[] {
  const normalized = text.trim();
  if (!normalized) {
    return [];
  }

  if (normalized.length <= maxLength) {
    return [normalized];
  }

  const paragraphs = normalized.split(/\n\n+/);
  const chunks: string[] = [];
  let current = '';

  const pushOversizedSegment = (segment: string): void => {
    const lines = segment.split('\n');
    let lineBuffer = '';

    for (const line of lines) {
      const candidate = lineBuffer ? `${lineBuffer}\n${line}` : line;
      if (candidate.length <= maxLength) {
        lineBuffer = candidate;
        continue;
      }

      if (lineBuffer) {
        chunks.push(lineBuffer.trim());
        lineBuffer = '';
      }

      // Jika satu baris tunggal masih melebihi maxLength, pecah di batas spasi
      let remaining = line.trim();
      while (remaining.length > maxLength) {
        let splitAt = remaining.lastIndexOf(' ', maxLength);
        if (splitAt <= Math.floor(maxLength * 0.5)) {
          splitAt = maxLength;
        }
        chunks.push(remaining.slice(0, splitAt).trim());
        remaining = remaining.slice(splitAt).trim();
      }
      if (remaining) {
        lineBuffer = remaining;
      }
    }

    if (lineBuffer) {
      current = lineBuffer;
    }
  };

  for (const paragraph of paragraphs) {
    const trimmedParagraph = paragraph.trim();
    if (!trimmedParagraph) {
      continue;
    }

    const candidate = current ? `${current}\n\n${trimmedParagraph}` : trimmedParagraph;
    if (candidate.length <= maxLength) {
      current = candidate;
      continue;
    }

    if (current) {
      chunks.push(current.trim());
      current = '';
    }

    if (trimmedParagraph.length <= maxLength) {
      current = trimmedParagraph;
    } else {
      pushOversizedSegment(trimmedParagraph);
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}
