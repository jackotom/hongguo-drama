import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function extractRule(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]+)\\}`));
  return match ? match[1] : null;
}

test('landscape window-fill covers the full viewport without a top 48px gap (#330)', () => {
  const css = fs.readFileSync(path.join(root, 'src/components/Player.css'), 'utf8');
  const landscapeRule = extractRule(css, '.player-stage.player-window-fill');
  assert.ok(landscapeRule, 'expected .player-stage.player-window-fill CSS rule');
  assert.match(landscapeRule, /position:\s*fixed\b/);
  assert.match(landscapeRule, /inset:\s*0\s*;/);
  assert.match(landscapeRule, /width:\s*100%\s*;/);
  assert.match(landscapeRule, /height:\s*100%\s*;/);
  assert.match(landscapeRule, /background:\s*#000\s*;/);
  const zIndex = Number(landscapeRule.match(/z-index:\s*(\d+)/)?.[1]);
  assert.ok(Number.isFinite(zIndex) && zIndex > 46 && zIndex < 90,
    `landscape window-fill z-index (${zIndex}) must sit above toolbar/lights-toggle (46) and below modals/toasts (90+)`);
});

test('portrait window-fill preserves the 48px top toolbar and overrides portrait height rule', () => {
  const css = fs.readFileSync(path.join(root, 'src/components/Player.css'), 'utf8');
  const portraitBaseIdx = css.indexOf('.layout-portrait .player-stage:not(:fullscreen)');
  const portraitFillSelector = '.layout-portrait .player-stage.player-window-fill';
  const portraitFillIdx = css.indexOf(portraitFillSelector);
  assert.ok(portraitBaseIdx !== -1 && portraitFillIdx > portraitBaseIdx,
    'portrait window-fill rule must come after .layout-portrait .player-stage:not(:fullscreen) so calc(100% - 48px) wins');
  const portraitRule = extractRule(css, portraitFillSelector);
  assert.ok(portraitRule, 'expected portrait window-fill rule');
  assert.match(portraitRule, /inset:\s*48px\s+0\s+0\s*;/);
  assert.match(portraitRule, /height:\s*calc\(100%\s*-\s*48px\)\s*;/);
  const zIndex = Number(portraitRule.match(/z-index:\s*(\d+)/)?.[1]);
  assert.ok(Number.isFinite(zIndex) && zIndex < 30,
    `portrait window-fill z-index (${zIndex}) must stay below portrait window-toolbar (30)`);
});

test('App hides macOS window buttons during landscape window-fill and Player reports windowFill state', () => {
  const appSource = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
  const playerSource = fs.readFileSync(path.join(root, 'src/components/Player.jsx'), 'utf8');
  assert.match(playerSource, /onWindowFillChange\?\.\(windowFill\)/);
  assert.match(playerSource, /onWindowFillChange\?\.\(false\)/);
  assert.match(appSource, /onWindowFillChange=\{setPlayerWindowFill\}/);
  assert.match(appSource, /page === 'player' && layout !== 'portrait' && playerWindowFill/);
  assert.match(appSource, /setWindowButtonsVisible\(!hideWindowButtons\)/);
});
