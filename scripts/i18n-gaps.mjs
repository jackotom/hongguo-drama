// Manual review helper: lists likely English translation gaps.
// Run: node scripts/i18n-gaps.mjs
// Deliberately not named check-*, so `npm test` and CI do not run it. It never fails.
//
// (a) Vietnamese dictionary or template keys that have no English entry.
// (b) Source strings that contain Chinese characters and stay (partly) Chinese after the
//     English translator runs. Selected from: string literals, template literals (each
//     ${...} becomes {0}, {1}, ...) and JSX text, in src/, server/, android/web/,
//     android/mobile/, main.js and preload.js. Tests, fixtures, check-* scripts, bundles,
//     dictionaries, assets and server/public are not read.
//
// (b) is a candidate list, not a to-do list. It does not know whether a string reaches the
// screen or whether it goes through t(). It also lists fragments that are only shown as part
// of a longer message which already translates. These stay in Chinese on purpose:
//   - text matched against source pages or sent to source APIs (including 万 / 亿 units)
//   - the blocked-word list in src/components/danmakuModel.mjs
//   - downloaded file and folder names (第001集, 合集, 红果短剧/), which rescans depend on
//   - file naming variables (剧名, 集数, 标题) and language names in the language picker
//   - prompts sent to the AI model (strategy-diagnose.js, local-agent-bridge.js) and the
//     share text copied for other people (discovery-extras.js)
//   - menu and tray labels that are already chosen by language in code
//   - weekday, updater and other strings translated only as part of a longer message
//   - nativeText() Chinese arguments (the English one is passed next to them), developer logs
// One (a) entry is also intentional: "{0}（耗时 {1}ms）" is so generic that in English it would
// rewrite unknown proxy errors, which must stay unchanged.
//
// Uses @babel/parser, already installed through @vitejs/plugin-react (no new dependency).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import { createTranslator } from '../src/i18n/translator.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = name => JSON.parse(fs.readFileSync(path.join(root, 'src/i18n', name), 'utf8'));
const chinese = /[\u4e00-\u9fff]/;
const english = json('en.json');
const templates = json('templates.json');
const translate = createTranslator(english, templates, { nested: true });

console.log('(a) Vietnamese keys without an English entry');
let missingKeys = 0;
for (const [en, vi] of [[english, 'vi.json'], [templates, 'templates.vi.json']]) {
  for (const key of Object.keys(json(vi))) {
    if (!Object.hasOwn(en, key)) { console.log(`  ${vi}: ${JSON.stringify(key)}`); missingKeys += 1; }
  }
}
console.log(`  total: ${missingKeys}\n`);

const skippedDirectories = new Set(['node_modules', '__tests__', 'dist', 'licenses', 'fixtures', 'public', 'i18n', 'tests', 'assets']);
const walk = directory => fs.readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap(entry => {
  const file = path.join(directory, entry.name);
  if (entry.isDirectory()) return skippedDirectories.has(entry.name) ? [] : walk(file);
  return /\.(jsx?|mjs|cjs)$/.test(entry.name) && !/\.test\.|bundle|fixture|check-|live-check/.test(entry.name) ? [file] : [];
});

const candidates = new Map(); // string -> first location
function visit(node, file) {
  if (!node || typeof node.type !== 'string') return;
  let text = null;
  if (node.type === 'StringLiteral' || node.type === 'JSXText') text = node.value;
  if (node.type === 'TemplateLiteral') {
    text = node.quasis.map((quasi, index) => (quasi.value.cooked ?? '') + (index < node.expressions.length ? `{${index}}` : '')).join('');
  }
  if (text && chinese.test(text)) {
    const key = text.replace(/\s+/g, ' ').trim();
    if (!candidates.has(key) && chinese.test(translate(key.replace(/\{\d+\}/g, '1'))) && chinese.test(translate(key, {}))) {
      candidates.set(key, `${file}:${node.loc.start.line}`);
    }
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => visit(child, file));
    else if (value && typeof value.type === 'string') visit(value, file);
  }
}
for (const file of [...['src', 'server', 'android/web', 'android/mobile'].flatMap(walk), 'main.js', 'preload.js']) {
  const ast = parse(fs.readFileSync(path.join(root, file), 'utf8'), { sourceType: 'unambiguous', plugins: ['jsx'], errorRecovery: true });
  visit(ast.program, file);
}
console.log('(b) Source strings that stay Chinese in English (review by hand)');
for (const [text, location] of candidates) console.log(`  ${location}  ${text.slice(0, 80)}`);
console.log(`  total: ${candidates.size}`);
