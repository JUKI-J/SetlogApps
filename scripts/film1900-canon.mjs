// film1900 canon adapter: reads the film1900 repository's own lists instead of keeping a copy here.
//   forbidden-names.json  (development/Film1900/Config)  -> name hits, scope "web"
//   false-claims.json     (planning/metadata)            -> false-claim + extra-cost hits, scope "web"
// Spec: film1900 detailed design 1.1 section 5.18 / 3.5 / 3.6. Names are code-point arrays there and stay in memory only:
// nothing in this file or in any message it produces prints a decoded name (ids and rule ids only).
//
// Name boundaries (claims.mjs shape, N8) - the lookbehind is for the names list only; \b / \w are never used
// (JS \b is ASCII-only even with the u flag):
//   word    (?<![\p{L}\p{N}])name(?![\p{L}\p{N}])   iu
//   word-cs same                                    u
//   left    (?<![\p{L}\p{N}])name                   iu
//   sub     name                                    iu
//   re      the film1900 regular expression as is   iu (falls back to i only if the u flag cannot parse it)
// Any failure to read / shape-check a file throws CanonError: the callers must fail, never skip.
import fs from 'node:fs';

export class CanonError extends Error {}

const MATCHES = ['word', 'word-cs', 'left', 'sub', 're'];
const SCOPES = ['app', 'samples', 'store', 'web', 'code'];
const LANGS = ['en', 'ko', 'ja', 'zh-Hans', 'zh-Hant', 'es', 'de', 'fr', 'pt-BR', 'it', 'ru', 'tr'];
const LANG_BY_LOWER = new Map(LANGS.map((l) => [l.toLowerCase(), l]));
const LEFT = '(?<![\\p{L}\\p{N}])';
const RIGHT = '(?![\\p{L}\\p{N}])';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// build.mjs / check-copy use lower-case locale codes (zh-hans); film1900 uses BCP-47 tags (zh-Hans).
export function canonLang(loc) {
  if (loc == null) return null;
  const t = LANG_BY_LOWER.get(String(loc).toLowerCase());
  if (!t) throw new CanonError(`unknown locale "${loc}"`);
  return t;
}
const nfkc = (s) => s.normalize('NFKC');

function readJson(file, what) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { throw new CanonError(`${what}: cannot read ${file} (${e.code || e.message})`); }
  try { return JSON.parse(raw); } catch (e) { throw new CanonError(`${what}: invalid JSON in ${file}`); }
}

// Python's re (the engine film1900 tests with) reads \b \w \W \B \d Unicode-aware; JS reads them ASCII-only, even with the u flag.
// The `re` entries are the 1.0 expressions "as is", so they are translated to the Python meaning (outside and inside classes).
const W = '[\\p{L}\\p{N}_]';
function pyUnicode(src, id) {
  let out = ''; let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      const n = src[++i];
      if (n === undefined) throw new CanonError(`${id}: dangling backslash`);
      if (n === 'b' && !inClass) out += `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;
      else if (n === 'B' && !inClass) out += `(?:(?<=${W})(?=${W})|(?<!${W})(?!${W}))`;
      else if (n === 'w') out += inClass ? '\\p{L}\\p{N}_' : W;
      else if (n === 'W') { if (inClass) throw new CanonError(`${id}: \\W inside a character class is not supported by the adapter`); out += '[^\\p{L}\\p{N}_]'; }
      else if (n === 'd') out += '\\p{Nd}';
      else out += '\\' + n;
    } else {
      if (c === '[' && !inClass) inClass = true; else if (c === ']' && inClass) inClass = false;
      out += c;
    }
  }
  return out;
}

function compile(entry, mode) {
  if (mode === 're') {
    try { return new RegExp(pyUnicode(entry.text, entry.id), 'iu'); } catch (e) { if (e instanceof CanonError) throw e; throw new CanonError(`${entry.id}: regular expression does not compile`); }
  }
  const body = esc(entry.text);
  if (mode === 'sub') return new RegExp(body, 'iu');
  if (mode === 'left') return new RegExp(LEFT + body, 'iu');
  return new RegExp(LEFT + body + RIGHT, mode === 'word-cs' ? 'u' : 'iu');
}

// -> { entries, hits(text, scope, loc) }. `text` is NFKC-folded here (store / web are folded as in 1.0).
export function loadForbidden(file, { min = 1 } = {}) {
  const doc = readJson(file, 'forbidden-names');
  if (!doc || doc.version !== 1 || !Array.isArray(doc.entries)) throw new CanonError('forbidden-names: shape is not {version:1, entries:[...]}');
  const seen = new Set();
  const entries = doc.entries.map((raw) => {
    const id = raw && raw.id;
    if (typeof id !== 'string' || !id || seen.has(id)) throw new CanonError(`forbidden-names: missing or duplicate id ${JSON.stringify(id)}`);
    seen.add(id);
    if (!Array.isArray(raw.cp) || !raw.cp.length || raw.cp.some((n) => !Number.isInteger(n) || n < 0 || n > 0x10ffff)) throw new CanonError(`${id}: bad cp`);
    if (!MATCHES.includes(raw.match)) throw new CanonError(`${id}: bad match`);
    if (!Array.isArray(raw.scopes) || !raw.scopes.length || raw.scopes.some((s) => !SCOPES.includes(s))) throw new CanonError(`${id}: bad scopes`);
    const langs = raw.langs || {};
    for (const [l, v] of Object.entries(langs)) {
      if (!LANGS.includes(l)) throw new CanonError(`${id}: unknown language key "${l}"`);
      if (v !== 'match' && v !== 'skip' && !MATCHES.includes(v)) throw new CanonError(`${id}: bad language override`);
    }
    return { id, text: String.fromCodePoint(...raw.cp), match: raw.match, scopes: raw.scopes, langs, legacy10: !!raw.legacy10 };
  });
  if (entries.length < min) throw new CanonError(`forbidden-names: ${entries.length} entries < floor ${min}`);
  const cache = new Map();
  const modeFor = (e, lang) => { const o = lang ? e.langs[lang] : undefined; return o === undefined || o === 'match' ? e.match : o === 'skip' ? null : o; };
  const compiled = (scope, lang) => {
    const key = scope + '|' + (lang || '');
    if (!cache.has(key)) cache.set(key, entries.filter((e) => e.scopes.includes(scope)).flatMap((e) => { const m = modeFor(e, lang); return m ? [{ id: e.id, re: compile(e, m) }] : []; }));
    return cache.get(key);
  };
  for (const e of entries) for (const m of new Set([e.match, ...Object.values(e.langs).map((v) => (v === 'match' ? e.match : v)).filter((v) => v !== 'skip')])) compile(e, m);   // fail at load, not at first use
  // -> [{ id, index }] (never the matched text)
  const hits = (text, scope = 'web', loc = null) => {
    const t = nfkc(text);
    const out = [];
    for (const { id, re } of compiled(scope, canonLang(loc))) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
      let m;
      while ((m = g.exec(t))) { out.push({ id, index: m.index }); if (m[0] === '') g.lastIndex++; }
    }
    return out;
  };
  return { entries, hits, count: (scope) => entries.filter((e) => e.scopes.includes(scope)).length };
}

// Mirrors metalib.sentences(): split after . ! ? and the CJK forms (zero-width), and on newlines.
const SENTENCE_END = /(?<=[.!?。！？])\s*|\n+/u;
export const sentences = (text) => text.split(SENTENCE_END).filter((x) => x && x.trim());

// -> { doc, falseClaims(loc, text, scope), extraCost(loc, text), hasRules(loc), langsWithRules }
// Patterns are used as written with flags "iu" (the file's common syntax has no lookbehind / \b / \w / inline flags).
export function loadClaims(file) {
  const doc = readJson(file, 'false-claims');
  if (!doc || doc.version !== 1 || !Array.isArray(doc.rules) || typeof doc.extraCost !== 'object' || !doc.extraCost) throw new CanonError('false-claims: shape is not {version:1, rules:[...], extraCost:{...}}');
  const flags = String(doc.flags || 'i').includes('i') ? 'iu' : 'u';
  const rx = (p, where) => { try { return new RegExp(p, flags); } catch { throw new CanonError(`false-claims: ${where} does not compile`); } };
  const seen = new Set();
  const rules = doc.rules.map((r) => {
    if (!r || typeof r.id !== 'string' || seen.has(r.id) || !Array.isArray(r.scopes) || !r.patterns || typeof r.patterns !== 'object') throw new CanonError('false-claims: bad rule shape');
    seen.add(r.id);
    const pats = {}; const unless = {};
    for (const [l, ps] of Object.entries(r.patterns)) { if (!LANGS.includes(l) || !Array.isArray(ps)) throw new CanonError(`${r.id}: bad patterns`); pats[l] = ps.map((p) => rx(p, `${r.id}/${l}`)); }
    for (const [l, ps] of Object.entries(r.unlessSentence || {})) { if (!LANGS.includes(l) || !Array.isArray(ps)) throw new CanonError(`${r.id}: bad unlessSentence`); unless[l] = ps.map((p) => rx(p, `${r.id}/unless/${l}`)); }
    return { id: r.id, scopes: r.scopes, pats, unless };
  });
  const extra = {};
  for (const [l, ps] of Object.entries(doc.extraCost)) { if (!LANGS.includes(l) || !Array.isArray(ps)) throw new CanonError('false-claims: bad extraCost'); extra[l] = ps.map((p) => rx(p, `extraCost/${l}`)); }
  const falseClaims = (loc, text, scope = 'web') => {
    const lang = canonLang(loc);
    const hit = [];
    for (const r of rules) {
      if (scope && !r.scopes.includes(scope)) continue;
      const pats = r.pats[lang] || []; const unless = r.unless[lang] || [];
      for (const s of sentences(nfkc(text))) {
        if (unless.some((u) => u.test(s))) continue;
        if (pats.some((p) => p.test(s))) { hit.push(r.id); break; }
      }
    }
    return hit;
  };
  // extra-cost forms: one entry per match, like metalib.extra_cost_hits (count only; the matched text is not returned)
  const extraCost = (loc, text) => {
    const t = nfkc(text); let n = 0;
    for (const re of extra[canonLang(loc)] || []) { const g = new RegExp(re.source, re.flags + 'g'); let m; while ((m = g.exec(t))) { n++; if (m[0] === '') g.lastIndex++; } }
    return n;
  };
  const langsWithRules = LANGS.filter((l) => rules.some((r) => (r.pats[l] || []).length));
  return { doc, falseClaims, extraCost, hasRules: (loc) => langsWithRules.includes(canonLang(loc)), langsWithRules };
}

// --forbidden <path> / --claims <path>: remove them from argv and return the loaded canon (or nulls when absent).
// A flag without a value, or a file that fails to load, throws - never a silent skip.
export function canonFromArgs(argv) {
  const rest = []; let fp = null; let cp = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const take = (name) => { const v = argv[++i]; if (!v || v.startsWith('--')) throw new CanonError(`${name} needs a path`); return v; };
    if (a === '--forbidden') fp = take(a); else if (a === '--claims') cp = take(a);
    else if (a.startsWith('--forbidden=')) fp = a.slice(12) || (() => { throw new CanonError('--forbidden needs a path'); })();
    else if (a.startsWith('--claims=')) cp = a.slice(9) || (() => { throw new CanonError('--claims needs a path'); })();
    else rest.push(a);
  }
  return { rest, forbidden: fp ? loadForbidden(fp) : null, claims: cp ? loadClaims(cp) : null };
}

// One call for a copy text: -> [error strings] (ids only).
export function canonErrors({ forbidden, claims }, text, loc, scope = 'web') {
  const errs = [];
  if (forbidden) { const ids = [...new Set(forbidden.hits(text, scope, loc).map((h) => h.id))]; if (ids.length) errs.push(`forbidden name [${ids.join(',')}]`); }
  if (claims) {
    const r = claims.falseClaims(loc, text, scope); if (r.length) errs.push(`false claim [${r.join(',')}]`);
    const n = claims.extraCost(loc, text); if (n) errs.push(`extra-cost wording x${n}`);
  }
  return errs;
}
