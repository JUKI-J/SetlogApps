// node scripts/film1900-canon.test.mjs [--film1900 <repo dir>]   (default: $FILM1900_DIR, else ../film1900 next to this repo)
// Tests the film1900 canon adapter against the film1900 repository itself:
//   1. the JS result equals the Python result (metalib) on the same samples - names (every entry x 12 languages x 8 contexts),
//      false claims, extra-cost forms, 1.0 copy lines, test_claims.py sentences
//   2. every sample of fixtures/forbidden-legacy-1.0.json is caught
//   3. a name inside a longer word is not caught by `word`; boundaries / skip / loader failures on synthetic entries
//   4. every name still stored in data/apps.json (cp:) is also caught by the canon (subset)
// Names are never written here or printed: ids / contexts / languages only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadForbidden, loadClaims, canonLang, CanonError } from './film1900-canon.mjs';
import { decodeClaim } from './claims.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argIdx = process.argv.indexOf('--film1900');
const F = path.resolve(argIdx > 0 ? process.argv[argIdx + 1] : process.env.FILM1900_DIR || path.join(HERE, '..', '..', 'film1900'));
const NAMES = path.join(F, 'development/Film1900/Config/forbidden-names.json');
const CLAIMS = path.join(F, 'planning/metadata/false-claims.json');
const META = path.join(F, 'planning/metadata');
const FIXTURE = path.join(META, 'fixtures/forbidden-legacy-1.0.json');
for (const p of [NAMES, CLAIMS, FIXTURE]) if (!fs.existsSync(p)) { console.log(`FAIL: film1900 file not found: ${p}`); process.exit(1); }

let bad = 0; let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) { bad++; console.log('FAIL ' + msg); } };
const S = (cps) => String.fromCodePoint(...cps);
const names = loadForbidden(NAMES);
const claims = loadClaims(CLAIMS);
const ids = (arr) => [...new Set(arr.map((h) => h.id))].sort();

// ---- 1. parity with Python ----------------------------------------------------------------------------------------
const PY = String.raw`
import sys, json
sys.path.insert(0, sys.argv[1]); sys.dont_write_bytecode = True
import metalib, test_claims
LANGS = ["en","ko","ja","zh-Hans","zh-Hant","es","de","fr","pt-BR","it","ru","tr"]
samples = []
def add(kind, text, lang, tag=""):
    samples.append({"kind": kind, "tag": tag, "text": text, "lang": lang})
for r in test_claims.load_lines():
    add("line", r["text"], test_claims.code_of(r["loc"]))
for lang, t in test_claims.Synthetic.TRUE_SENTENCES + test_claims.Synthetic.FALSE_SENTENCES:
    add("sentence", t, lang)
for lang, ps in metalib.EXTRA_COST_WORDS.items():
    add("extra", "Included, at no extra cost, and " + lang, lang)
extras = {"en": "at no extra cost", "ko": "추가 비용 없이", "ja": "追加料金なし", "zh-Hans": "无需额外费用", "zh-Hant": "不另收費",
          "es": "sin costo adicional", "de": "ohne Aufpreis", "fr": "sans frais supplémentaires", "pt-BR": "sem custo adicional",
          "it": "senza costi aggiuntivi", "ru": "без доплаты", "tr": "ek ücret olmadan"}
for lang, t in extras.items():
    add("extra", t, lang)
CTX = [("alone", "{n}"), ("spaced", "x {n} x"), ("letter-before", "ab{n}"), ("letter-after", "{n}ab"), ("particle", "{n}의 {n}の{n}的"),
       ("possessive", "{n}'s film"), ("digit-before", "1{n}"), ("underscore", "_{n}_"), ("upper", "X {N} X")]
for e in metalib.load_forbidden_entries():
    for lang in LANGS:
        for tag, c in CTX:
            add("name", c.replace("{n}", e.text if e.match != "re" else "q").replace("{N}", e.text.upper() if e.match != "re" else "Q"), lang, e.id + "/" + tag)
# a few samples each regular expression is meant to catch (1.0 fixture)
fx = json.load(open(sys.argv[2], encoding="utf-8"))
for it in fx["metalibF"]:
    add("fixtureF", "".join(map(chr, it["sampleIn"])), None, it["id"])
out = []
for s in samples:
    lang = s["lang"]
    names = sorted({i for i, _, _ in metalib.name_hits(s["text"], "web", lang, normalized=True)})
    storen = sorted({i for i, _, _ in metalib.name_hits(s["text"], "store", lang, normalized=True)})
    fc = sorted(metalib.false_claims(lang, s["text"], "web")) if lang else []
    ec = len(metalib.extra_cost_hits(lang, s["text"])) if lang else 0
    out.append({"web": names, "store": storen, "claims": fc, "extra": ec})
json.dump({"samples": samples, "py": out, "min": metalib.MIN_ENTRIES, "strict": list(metalib.STRICT_CLAIM_LANGS)}, sys.stdout)
`;
const py = spawnSync('python3', ['-B', '-I', '-c', PY, META, FIXTURE], { encoding: 'utf8', maxBuffer: 1 << 28, cwd: META });
if (py.status !== 0) { console.log('FAIL: python parity helper failed (python3 missing or metalib import failed)'); console.log((py.stderr || '').split('\n').slice(-3).join('\n')); process.exit(1); }
const { samples, py: pyOut, min, strict } = JSON.parse(py.stdout);
ok(names.entries.length >= min, `entry count ${names.entries.length} < metalib.MIN_ENTRIES ${min}`);
ok(names.count('web') > 0, 'no web-scope names');
ok(strict.every((l) => claims.langsWithRules.includes(l)), 'a STRICT_CLAIM_LANGS language has no patterns in the file');

const mism = { name: 0, store: 0, claims: 0, extra: 0 };
const seen = new Set();
samples.forEach((s, i) => {
  const want = pyOut[i];
  const loc = s.lang;
  const lbl = `${s.kind} ${s.tag} ${loc || '-'}`;
  const got = {
    web: ids(names.hits(s.text, 'web', loc)),
    store: ids(names.hits(s.text, 'store', loc)),
    claims: loc ? claims.falseClaims(loc, s.text, 'web').sort() : [],
    extra: loc ? claims.extraCost(loc, s.text) : 0,
  };
  if (JSON.stringify(got.web) !== JSON.stringify(want.web)) { mism.name++; if (mism.name <= 15) console.log(`FAIL parity web names: ${lbl}: js=[${got.web}] py=[${want.web}]`); }
  if (JSON.stringify(got.store) !== JSON.stringify(want.store)) { mism.store++; if (mism.store <= 15) console.log(`FAIL parity store names: ${lbl}: js=[${got.store}] py=[${want.store}]`); }
  if (JSON.stringify(got.claims) !== JSON.stringify(want.claims)) { mism.claims++; if (mism.claims <= 15) console.log(`FAIL parity claims: ${s.kind} ${loc}: js=[${got.claims}] py=[${want.claims}]`); }
  if (got.extra !== want.extra) { mism.extra++; if (mism.extra <= 15) console.log(`FAIL parity extra-cost: ${s.kind} ${loc}: js=${got.extra} py=${want.extra}`); }
  seen.add(s.kind);
  if (s.kind === 'fixtureF') ok(got.store.length > 0 || got.web.length > 0, `fixture F sample ${s.tag} not caught`);
});
const nameSamples = samples.filter((s) => s.kind === 'name').length;
const claimSamples = samples.filter((s) => s.lang && s.kind !== 'name').length;
const hitSamples = pyOut.filter((o) => o.claims.length).length;
ok(hitSamples > 0 && pyOut.some((o) => o.web.length) && pyOut.some((o) => o.extra), 'parity samples never produce a hit - the comparison would be vacuous');
bad += mism.name + mism.store + mism.claims + mism.extra; checks += samples.length * 4;
console.log(`parity: ${samples.length} samples (${nameSamples} name contexts, ${claimSamples} claim/line samples, ${hitSamples} with claim hits); mismatches names(web)=${mism.name} names(store)=${mism.store} claims=${mism.claims} extra-cost=${mism.extra}`);

// ---- 2. 1.0 fixture ------------------------------------------------------------------------------------------------
const fx = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
let fxN = 0;
for (const key of ['sourceGate', 'forbiddenStringsTests', 'l10nBanned']) {
  fx[key].forEach((cps, i) => {
    fxN++;
    const w = S(cps);
    ok(names.hits(`x ${w} x`, 'web', null).length > 0, `fixture ${key}[${i}] not caught in web scope`);
    ok(names.hits(w.toUpperCase(), 'web', null).length > 0, `fixture ${key}[${i}] upper-case not caught`);
    for (const l of ['en', 'ko', 'ja']) ok(names.hits(`${w}`, 'web', l).length > 0, `fixture ${key}[${i}] not caught for ${l}`);
  });
}
fx.metalibF.forEach((it) => { fxN++; ok(names.hits(S(it.sampleIn), 'store', null).length > 0, `fixture ${it.id} sampleIn not caught in store scope`); });
console.log(`legacy fixture: ${fxN} samples checked`);

// ---- 3. boundaries on synthetic entries -------------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'f1900canon-'));
const write = (name, obj) => { const p = path.join(tmp, name); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj)); return p; };
const ent = (id, word, match, extra = {}) => ({ id, cp: [...word].map((c) => c.codePointAt(0)), match, scopes: ['web', 'app'], ...extra });
const syn = loadForbidden(write('syn.json', { version: 1, entries: [
  ent('W', 'zqxw', 'word'), ent('C', 'zqxc', 'word-cs'), ent('L', 'zqxl', 'left'), ent('S', 'zqxs', 'sub'), ent('R', 'zq[0-9]r', 're'),
  ent('K', 'zqxk', 'word', { langs: { de: 'skip', fr: 'sub' } }), { ...ent('O', 'zqxo', 'sub'), scopes: ['store'] },
] }));
const h = (t, loc = null, scope = 'web') => ids(syn.hits(t, scope, loc)).join('');
ok(h('a zqxw b') === 'W', 'word: alone');
ok(h('azqxwb') === '', 'word: name inside a longer word must not hit');
ok(h('azqxw') === '' && h('zqxwb') === '', 'word: letter on one side must not hit');
ok(h('1zqxw') === '' && h('zqxw2') === '', 'word: digit counts as a letter');
ok(h('_zqxw_') === 'W' && h("zqxw's") === 'W' && h('(zqxw)') === 'W', 'word: underscore / apostrophe / bracket are boundaries');
ok(h('ZQXW') === 'W', 'word: case-insensitive');
ok(h('x ZQXC x') === '' && h('x zqxc x') === 'C', 'word-cs: case-sensitive');
ok(h('zqxlfoo') === 'L' && h('azqxl') === '', 'left: right side open, left guarded');
ok(h('azqxsb') === 'S', 'sub: anywhere');
ok(h('zq7r') === 'R' && h('ZQ7R') === 'R' && h('zqar') === '', 're: used as written, case-insensitive');
ok(h('zqxk', 'de') === '' && h('zqxk', 'en') === 'K', 'langs skip');
ok(h('azqxkb', 'fr') === 'K' && h('azqxkb', 'en') === '', 'langs override mode');
ok(h('zqxo') === '' && h('zqxo', null, 'store') === 'O', 'scope filter');
ok(h('zqxw\uFF3A') === '', 'nfkc: a full-width letter folds to a letter, so it is a word-boundary violation');
ok(h('ｚｑｘｗ') === 'W', 'nfkc: full-width form is folded before matching');
ok(canonLang('zh-hans') === 'zh-Hans' && canonLang('pt-br') === 'pt-BR' && canonLang(null) === null, 'locale mapping');
let threw = false; try { canonLang('xx'); } catch (e) { threw = e instanceof CanonError; } ok(threw, 'unknown locale throws');

const fails = (fn, label) => { let t = false; try { fn(); } catch (e) { t = e instanceof CanonError; } ok(t, `loader must fail: ${label}`); };
fails(() => loadForbidden(path.join(tmp, 'nope.json')), 'missing file');
fails(() => loadForbidden(write('b1.json', '{ not json')), 'invalid json');
fails(() => loadForbidden(write('b2.json', { version: 2, entries: [] })), 'wrong version');
fails(() => loadForbidden(write('b3.json', { version: 1, entries: [ent('A', 'zq', 'weird')] })), 'unknown match');
fails(() => loadForbidden(write('b4.json', { version: 1, entries: [{ ...ent('A', 'zq', 'sub'), scopes: ['nowhere'] }] })), 'unknown scope');
fails(() => loadForbidden(write('b5.json', { version: 1, entries: [ent('A', 'zq', 'sub'), ent('A', 'zw', 'sub')] })), 'duplicate id');
fails(() => loadForbidden(write('b6.json', { version: 1, entries: [{ id: 'A', cp: [], match: 'sub', scopes: ['web'] }] })), 'empty cp');
fails(() => loadForbidden(write('b7.json', { version: 1, entries: [ent('A', '(', 're')] })), 'bad regex');
fails(() => loadForbidden(write('b8.json', { version: 1, entries: [ent('A', 'zq', 'sub', { langs: { xx: 'skip' } })] })), 'unknown language key');
fails(() => loadForbidden(write('b9.json', { version: 1, entries: [ent('A', 'zq', 'sub')] }), { min: 2 }), 'below floor');
fails(() => loadClaims(path.join(tmp, 'nope.json')), 'claims: missing file');
fails(() => loadClaims(write('c1.json', '[')), 'claims: invalid json');
fails(() => loadClaims(write('c2.json', { version: 1, rules: [{ id: 'X', scopes: ['web'], patterns: { en: ['('] } }], extraCost: {} })), 'claims: bad regex');
fails(() => loadClaims(write('c3.json', { version: 1 })), 'claims: shape');

// the CLI fails on an unreadable canon file and does not skip it
const cli = (...a) => spawnSync('node', [path.join(HERE, 'check-copy.mjs'), ...a], { encoding: 'utf8', cwd: path.join(HERE, '..') });
ok(cli('--forbidden', path.join(tmp, 'nope.json'), 'film1900', 'en').status === 1, 'check-copy: missing --forbidden file must exit 1');
ok(cli('--claims', write('bad.json', '{'), 'film1900', 'en').status === 1, 'check-copy: malformed --claims file must exit 1');
ok(cli('--forbidden').status === 1, 'check-copy: --forbidden without a path must exit 1');

// ---- 4. apps.json names are a subset of the canon (only while any remain there) -------------------------------------
const apps = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'data/apps.json'), 'utf8')).apps.find((a) => a.slug === 'film1900');
const stillEncoded = apps.forbiddenClaims.filter((f) => typeof f === 'string' && f.startsWith('cp:'));
console.log(`apps.json: ${stillEncoded.length} encoded name entries remain`);
ok(stillEncoded.length === 0, 'apps.json film1900 forbiddenClaims must hold no encoded names (the canon is the source)');

fs.rmSync(tmp, { recursive: true, force: true });
console.log(bad ? `film1900-canon.test: ${bad} FAILED of ${checks} checks` : `film1900-canon.test: all ok (${checks} checks)`);
process.exit(bad ? 1 : 0);
