function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Mencocokkan kata kunci pemicu teks secara case-insensitive dengan batas kata
 * agar kata seperti "masalah" tidak ikut terpicu oleh "masa", atau "taxi" oleh "tax",
 * namun variasi seperti "PPh21", "PPh23", "!pajak", "@pajak", "/tanya" tetap cocok.
 */
export function matchTextTriggerKeywords(
  message: string,
  keywords: string[],
): string[] {
  const normalized = message.trim();
  if (!normalized || keywords.length === 0) {
    return [];
  }

  const matched: string[] = [];

  for (const rawKeyword of keywords) {
    const keyword = rawKeyword.trim();
    if (!keyword) {
      continue;
    }

    const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(keyword)}(?![a-z])`, 'i');
    if (pattern.test(normalized)) {
      matched.push(keyword);
    }
  }

  return matched;
}
