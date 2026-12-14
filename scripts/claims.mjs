// forbiddenClaims helpers shared by build.mjs and check-copy.mjs (one implementation, no drift).
//
// Storage: an entry in data/apps.json `forbiddenClaims` is either a plain string, or "cp:67,104,..." (decimal code points).
// Names that must never appear as readable text anywhere public (people / third-party marks) are stored in the cp form
// and decoded only in memory while checking. Encode with: node scripts/claims.mjs --encode "<text>"
//
// Matching rules (claimRe):
//  - Latin/digit-only claim: word boundaries on both sides (pt "nas" / tr "nasıl" must not hit "NAS"); an ALL-CAPS acronym
//    (2+ letters) is case-sensitive, everything else case-insensitive.
//  - Claim containing Hangul / Kana / Han: NO right boundary. Those scripts attach particles and suffixes directly to a
//    word (…의, …の映画, 像…的) and have no spaces, so a "next char is a letter" test misses the very text
//    the claim is meant to catch. Left side: only a leading digit or Latin letter is guarded against a digit / Latin
//    letter directly before it ("3초" must not hit "13초"); a claim that starts with a CJK char needs no left guard
//    (compounds like 영화+name must still hit).
const CJK_RE = /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function decodeClaim(f) {
  if (typeof f !== 'string') throw new Error('forbiddenClaims entry must be a string');
  if (!f.startsWith('cp:')) return f;
  const cps = f.slice(3).split(',').map((n) => Number(n.trim()));
  if (!cps.length || cps.some((n) => !Number.isInteger(n) || n < 0 || n > 0x10ffff)) throw new Error('bad cp: forbiddenClaims entry');
  return String.fromCodePoint(...cps);
}
export const encodeClaim = (s) => 'cp:' + [...s].map((c) => c.codePointAt(0)).join(',');
// what to show in error messages: never the decoded text of an encoded entry
export const claimLabel = (f) => (typeof f === 'string' && f.startsWith('cp:') ? `[encoded ${f.slice(3).split(',').length} cp]` : f);

export function claimRe(entry) {
  const f = decodeClaim(entry);
  const body = esc(f);
  if (CJK_RE.test(f)) {
    const first = [...f][0];
    const left = /\p{N}/u.test(first) ? '(?<![\\p{N}])' : /[A-Za-z]/.test(first) ? '(?<![A-Za-z0-9])' : '';
    return new RegExp(left + body, 'iu');
  }
  return new RegExp('(?<![\\p{L}\\p{N}])' + body + '(?![\\p{L}\\p{N}])', /^\p{Lu}{2,}$/u.test(f) ? 'u' : 'iu');
}

if (process.argv[1] && process.argv[1].endsWith('claims.mjs') && process.argv[2] === '--encode') console.log(encodeClaim(process.argv[3] || ''));
