// Check one i18n copy file against the same wording and length rules build.mjs applies, without generating anything.
// usage: node scripts/check-copy.mjs [--forbidden <forbidden-names.json>] [--claims <false-claims.json>] <slug> <locale> [<locale> ...]
//   --forbidden / --claims: film1900 canon files (see film1900-canon.mjs). Without them the checks are exactly as before.
//   A path that is missing or malformed fails the run; it is never skipped.
import fs from 'node:fs';
import { claimRe, claimLabel } from './claims.mjs';
import { canonFromArgs, canonErrors, CanonError } from './film1900-canon.mjs';

const src = fs.readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
const from = src.indexOf('const FREE_SRC');
const to = src.indexOf('const ADS_RE');
if (from < 0 || to < 0) throw new Error('build.mjs layout changed: regex block not found');
const { FREE_RE, PRICE_RE, PRICING_MODEL_RE } = new Function(src.slice(from, to) + '\nreturn { FREE_RE, PRICE_RE, PRICING_MODEL_RE };')();

const CJK = new Set(['ja', 'zh-hans', 'zh-hant']);
const SHORT = new Set(['ko', 'ja', 'zh-hans', 'zh-hant']);
let canon;
try { canon = canonFromArgs(process.argv.slice(2)); } catch (e) { if (e instanceof CanonError) { console.log(`canon: FAIL ${e.message}`); process.exit(1); } throw e; }
const [slug, ...locs] = canon.rest;
const app = JSON.parse(fs.readFileSync('data/apps.json', 'utf8')).apps.find((a) => a.slug === slug);
const UI = JSON.parse(fs.readFileSync('data/i18n/_ui.json', 'utf8'));
const en = JSON.parse(fs.readFileSync(`data/i18n/${slug}.en.json`, 'utf8'));
const shape = (v) => (Array.isArray(v) ? v.map(shape) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).map((k) => [k, shape(v[k])])) : typeof v);

let bad = 0;
if (canon.forbidden) {   // apps.json is part of the web scope: scan the film1900 entry once (forbiddenClaims itself is a list of names, so it is excluded)
  if (slug === 'film1900') {
    const { forbiddenClaims, ...rest } = app;
    const ids = [...new Set(canon.forbidden.hits(JSON.stringify(rest), 'web', null).map((h) => h.id))];
    console.log(`apps.json(${slug}): ${ids.length ? 'FAIL' : 'ok'}`);
    if (ids.length) { console.log(`  - forbidden name [${ids.join(',')}]`); bad++; }
  }
}
for (const loc of locs) {
  const errs = [];
  let c;
  try { c = JSON.parse(fs.readFileSync(`data/i18n/${slug}.${loc}.json`, 'utf8')); } catch (e) { console.log(`${loc}: FAIL ${e.message}`); bad++; continue; }
  if (c.locale !== loc) errs.push(`locale field is "${c.locale}"`);
  if (JSON.stringify(shape(c)) !== JSON.stringify(shape(en))) errs.push('structure differs from en (keys or array lengths)');
  if ((c.title || '').length > 60) errs.push(`title ${c.title.length} > 60`);
  const d = (c.description || '').length;
  if (d < (SHORT.has(loc) ? 60 : 120) || d > 155) errs.push(`description ${d} chars (need ${SHORT.has(loc) ? 60 : 120}-155)`);
  if (c.specs?.[0]?.k !== UI[loc].spec.requires) errs.push(`specs[0].k must be "${UI[loc].spec.requires}"`);
  c.screenshots?.forEach((s, i) => { if (s.src !== en.screenshots[i].src || s.w !== en.screenshots[i].w || s.h !== en.screenshots[i].h) errs.push(`screenshot ${i + 1} src/w/h changed`); });
  if (JSON.stringify(c.landing?.hero?.shots) !== JSON.stringify(en.landing.hero.shots)) errs.push('landing.hero.shots changed');
  const parts = [...c.summary, ...c.overview];
  for (const f of c.features) parts.push(f.h, f.p);
  for (const s of c.specs) parts.push(s.k, s.v);
  parts.push(...c.limits);
  for (const q of c.faq) parts.push(q.q, q.a);
  const text = parts.join(' ');
  const words = CJK.has(loc) ? Math.round(text.replace(/\s/g, '').length / 3) : text.split(/\s+/).filter(Boolean).length;
  if (words < 350) errs.push(`thin copy: ${words} words < 350`);
  const out = [];
  const walk = (v, k) => { if (k === 'src' || k === 'locale') return; if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) v.forEach((x) => walk(x)); else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) walk(x, kk); };
  walk(c);
  const all = out.join('\n');
  for (const [name, re] of [['free', FREE_RE], ['price', PRICE_RE], ['pricing-model', PRICING_MODEL_RE]]) {
    const m = all.match(re);
    if (m) errs.push(`${name} wording "${m[0]}" in ...${all.slice(Math.max(0, m.index - 30), m.index + 40).replace(/\s+/g, ' ')}...`);
  }
  for (const f of app.forbiddenClaims) if (claimRe(f).test(all)) errs.push(`forbiddenClaim "${claimLabel(f)}"`);
  if (canon.forbidden || canon.claims) {
    try { errs.push(...canonErrors(canon, all, loc, 'web')); } catch (e) { if (!(e instanceof CanonError)) throw e; errs.push(`canon: ${e.message}`); }
    if (canon.claims && !canon.claims.hasRules(loc)) console.log(`${loc}: note - false-claims.json has no patterns for this language yet (claims not checked)`);
  }
  console.log(`${loc}: ${errs.length ? 'FAIL' : 'ok'} (${words} words, title ${c.title.length}, description ${d})`);
  for (const e of errs) console.log('  - ' + e);
  if (errs.length) bad++;
}
process.exit(bad ? 1 : 0);
