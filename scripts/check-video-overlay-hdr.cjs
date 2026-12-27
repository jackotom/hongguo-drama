// Guard against CSS/inline compositing properties over <video> that demote DirectComposition
// hardware overlays (e.g. DC_LAYER_FAILED_BACKDROP_FILTERS) and cause Auto HDR / RTX Video HDR flicker.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

const VIDEO_OVERLAY_STYLESHEETS = [
  'src/components/Player.css',
  'src/components/PlayerControls.css',
  'src/components/CommentDanmaku.css',
  'src/components/ImmersiveFeed.css',
  'src/components/VideoEnhancement.css',
];

const VIDEO_OVERLAY_COMPONENTS = [
  'src/components/Player.jsx',
  'src/components/PlayerControls.jsx',
  'src/components/CommentDanmaku.jsx',
  'src/components/OfficialDanmaku.jsx',
  'src/components/ImmersiveFeed.jsx',
  'src/components/VideoEnhancement.jsx',
];

function stripCssComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '));
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function lineNumberAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

const cssForbidden = [
  {
    name: 'backdrop-filter',
    pattern: /(?:-webkit-)?backdrop-filter\s*:\s*(?!none\b)[^;}\n]+/gi,
  },
  {
    name: 'mix-blend-mode',
    pattern: /mix-blend-mode\s*:\s*(?!normal\b)[^;}\n]+/gi,
  },
];

const jsxForbidden = [
  {
    name: 'inline backdropFilter',
    pattern: /\b(?:Webkit)?[Bb]ackdropFilter\s*:\s*(?!['"]none['"])[^,}\n]+/g,
  },
  {
    name: 'inline mixBlendMode',
    pattern: /\bmixBlendMode\s*:\s*(?!['"]normal['"])[^,}\n]+/g,
  },
];

const violations = [];

for (const rel of VIDEO_OVERLAY_STYLESHEETS) {
  const full = path.join(root, rel);
  const cleaned = stripCssComments(fs.readFileSync(full, 'utf8'));
  for (const rule of cssForbidden) {
    for (const match of cleaned.matchAll(rule.pattern)) {
      violations.push(`${rel}:${lineNumberAt(cleaned, match.index)} uses ${rule.name} ("${match[0].trim()}")`);
    }
  }
}

for (const rel of VIDEO_OVERLAY_COMPONENTS) {
  const full = path.join(root, rel);
  const cleaned = stripJsComments(fs.readFileSync(full, 'utf8'));
  for (const rule of jsxForbidden) {
    for (const match of cleaned.matchAll(rule.pattern)) {
      violations.push(`${rel}:${lineNumberAt(cleaned, match.index)} uses ${rule.name} ("${match[0].trim()}")`);
    }
  }
}

assert.equal(
  violations.length,
  0,
  `Video overlay layer must avoid backdrop-filter / mix-blend-mode to preserve DirectComposition hardware overlays and prevent Auto HDR flicker:\n  - ${violations.join('\n  - ')}`
);

console.log(`PASS video overlay HDR guard: ${VIDEO_OVERLAY_STYLESHEETS.length} stylesheets + ${VIDEO_OVERLAY_COMPONENTS.length} components free of overlay-demoting backdrop-filter/mix-blend-mode`);
