import { frenchRoadPhonetics } from './voiceClip';
import { classifyName } from './navigation/nameLang';
import type { PackLang, VoicePack } from './voicePackList';

export * from './voicePackList';

/** Text exactly as the model saw it in training, language tag included ("" when there is nothing to say). */
export function packText(raw: string, lang: PackLang, mode: VoicePack['text']): string {
  let text = (mode === 'respelled' ? frenchRoadPhonetics(raw) : raw).normalize('NFKD');
  if (mode === 'respelled') text = text.replace(/[\u0300-\u036f]/g, '');
  text = text
    .replace(/[‐–‑—]/g, '-') // NFKD turns the non-breaking hyphen into U+2010
    .replace(/[_[\]|/#→←]/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’´`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return '';
  if (!/[.!?;:,'")\]}…]$/.test(text)) text += '.';
  return `<${lang}>${text}</${lang}>`;
}

/** Does the line contain one of the names as whole words? Route numbers ("QC-15", "148") are ordinary guidance. */
export function saysName(text: string, names: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return names.some((n) => {
    const needle = n.trim().toLowerCase();
    if (needle.length < 2 || classifyName(n, 'en') === null) return false;
    for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + 1)) {
      if (!/[\p{L}\p{N}]/u.test(lower[i - 1] ?? '') && !/[\p{L}\p{N}]/u.test(lower[i + needle.length] ?? '')) return true;
    }
    return false;
  });
}
