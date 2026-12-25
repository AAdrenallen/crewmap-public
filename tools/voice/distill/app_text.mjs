// Prints the exact text the app gives Supertonic today: JSON array of strings on stdin -> JSON array on stdout.
import { frenchRoadPhonetics } from '../../../packages/shared/src/voiceClip.ts';

let s = '';
for await (const c of process.stdin) s += c;
const pre = (raw) => {
  // Keep in step with preprocessEn in apps/mobile/src/core/supertonic.ts.
  let t = frenchRoadPhonetics(raw).normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  t = t.replace(/[–‑—]/g, '-').replace(/[_[\]|/#→←]/g, ' ').replace(/[“”]/g, '"').replace(/[‘’´`]/g, "'").replace(/\s+/g, ' ').trim();
  if (t && !/[.!?;:,'")\]}…]$/.test(t)) t += '.';
  return `<en>${t}</en>`;
};
process.stdout.write(JSON.stringify(JSON.parse(s).map(pre)));
