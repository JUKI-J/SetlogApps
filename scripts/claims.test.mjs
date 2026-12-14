// node scripts/claims.test.mjs — unit tests for scripts/claims.mjs (claimRe boundaries + cp: decoding).
// Forbidden names are NOT written here: they are decoded at run time from data/apps.json film1900.forbiddenClaims,
// by index (0 latin, 1 hangul, 2 latin "Charlie", 3 english phrase, 4 kana, 5 han-simplified, 6 han-traditional, 7 cyrillic).
import fs from 'node:fs';
import { claimRe, decodeClaim, encodeClaim, claimLabel } from './claims.mjs';

const app = JSON.parse(fs.readFileSync(new URL('../data/apps.json', import.meta.url), 'utf8')).apps.find((a) => a.slug === 'film1900');
const raw = app.forbiddenClaims.slice(0, 8);
const N = raw.map(decodeClaim);
let bad = 0;
const t = (name, claim, text, want) => { const got = claimRe(claim).test(text); if (got !== want) { bad++; console.log(`FAIL ${name}: want ${want}`); } };

// the 8 name entries are stored encoded
if (!raw.every((f) => f.startsWith('cp:'))) { bad++; console.log('FAIL: film1900 name entries must be cp: encoded'); }
if (decodeClaim(encodeClaim('가a😀')) !== '가a😀') { bad++; console.log('FAIL: cp roundtrip'); }
if (claimLabel(raw[1]).includes(N[1])) { bad++; console.log('FAIL: label leaks decoded text'); }

// Hangul / kana / han: particles directly attached must hit (the W33 defect)
t('hangul + particle 의', raw[1], N[1] + '의 무성영화처럼', true);
t('hangul + particle 은', raw[1], N[1] + '은 유명하다', true);
t('hangul + space', raw[1], N[1] + ' 영화처럼', true);
t('hangul compound prefix', raw[1], '영화' + N[1], true);
t('kana + の', raw[4], N[4] + 'の映画のように', true);
t('han-simplified, 像..的', raw[5], '像' + N[5] + '的电影', true);
t('han-traditional', raw[6], N[6] + '的電影', true);
t('cyrillic claim keeps word boundary: hit', raw[7], N[7] + ' и кино', true);
t('cyrillic: letter-attached suffix is a miss-by-design? (boundary kept)', raw[7], N[7] + 'ские', false);
// Latin: word boundary stays (case-insensitive for names)
t('latin possessive hit', raw[0], N[0] + "'s films", true);
t('latin lower-case hit', raw[0], N[0].toLowerCase() + ' style', true);
t('latin inside longer word no hit', raw[0], 'x' + N[0] + 'y', false);
t('english phrase hit', raw[3], 'the ' + N[3].toLowerCase() + ' look', true);
t('unrelated hangul no hit', raw[1], '무성영화 같은 질감의 필름', false);
// generic claims (not names)
t('NAS vs pt nas', 'NAS', 'nas quais o app roda', false);
t('NAS vs tr nasıl', 'NAS', 'nasıl çalışır', false);
t('NAS hit', 'NAS', 'copy to a NAS drive', true);
t('NAS case-sensitive', 'NAS', 'a nas drive', false);
t('iCloud ci', 'iCloud', 'syncs via icloud', true);
t('phrase boundary', 'change pitch', 'you can change pitches', false);
t('ko claim + particle', '네트워크 드라이브', '네트워크 드라이브를 지원합니다', true);
t('digit-led ko claim: 13초 no hit', '3초', '13초 만에', false);
t('digit-led ko claim hit', '3초', '3초 만에', true);
t('digit-led ko claim: 20대 hit', '20대', '20대 사용자', true);
t('regex chars are literal', 'no (analytics|tracking)', 'No analytics', false);
console.log(bad ? `${bad} FAILED` : 'claims.test: all ok');
process.exit(bad ? 1 : 0);
