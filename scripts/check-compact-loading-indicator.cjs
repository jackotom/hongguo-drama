const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mount } = require('./check-player-resume.cjs');

(async () => {
  // 1. Mid-playback buffering renders a compact centered indicator rather than a fullscreen grey overlay.
  const bufferingUi = mount({ local: true });
  try {
    await bufferingUi.flush(); bufferingUi.metadata(); bufferingUi.render();
    const video = () => bufferingUi.find(node => node.type === 'video');
    const indicator = () => bufferingUi.find(node => node.props.className?.includes('player-loading-indicator'));
    const fullCompat = () => bufferingUi.find(node => node.props.className === 'compat-overlay');

    video().props.onWaiting();
    bufferingUi.render();
    assert.ok(indicator(), 'buffering must show compact player-loading-indicator');
    assert.equal(fullCompat(), undefined, 'buffering must not render fullscreen compat-overlay mask');
    assert.ok(bufferingUi.find(node => node.type === 'p' && node.children?.join('') === '正在加载视频…'),
      'buffering indicator keeps status label paragraph');
    assert.ok(bufferingUi.button('取消播放'), 'buffering indicator still exposes cancel action');

    video().props.onCanPlay();
    bufferingUi.render();
    assert.equal(indicator(), undefined, 'canPlay clears compact buffering indicator');
  } finally {
    bufferingUi.unmount();
  }

  // 2. Online preparation uses transparent placeholder wrapper + compact loading card (no fullscreen grey fill).
  let finishPrepare;
  const onlineUi = mount({
    local: false,
    props: { target: { seriesId: 'A', vidIndex: 1, ts: 1 } },
    prepare: p => p.vidIndex === 2
      ? new Promise(resolve => { finishPrepare = resolve; })
      : { success: true, url: `hongguo-stream://ep-${p.vidIndex}` },
  });
  try {
    await onlineUi.flush(); onlineUi.metadata(); onlineUi.render();
    onlineUi.episode(2);
    await onlineUi.flush();
    assert.equal(typeof finishPrepare, 'function');
    const placeholder = onlineUi.find(node => node.props.className?.includes('player-placeholder-loading'));
    assert.ok(placeholder, 'online loading placeholder must carry player-placeholder-loading modifier');
    assert.ok(onlineUi.find(node => node.props.className?.includes('player-loading-indicator')),
      'online loading renders compact centered indicator card');
    finishPrepare({ success: true, url: 'hongguo-stream://ep-2' });
    await onlineUi.flush();
  } finally {
    onlineUi.unmount();
  }

  // 3. CSS invariants: transparent loading wrapper, centered compact indicator without inset:0 or backdrop-filter.
  const css = fs.readFileSync(path.join(__dirname, '../src/components/Player.css'), 'utf8');
  assert.match(css, /\.player-placeholder\.player-placeholder-loading[\s\S]*background:\s*transparent;\s*pointer-events:\s*none;/);
  const indicatorRule = css.match(/\.player-loading-indicator\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.ok(indicatorRule, 'CSS must define .player-loading-indicator');
  assert.doesNotMatch(indicatorRule, /\binset\s*:/, 'compact loading indicator must not cover full stage');
  assert.doesNotMatch(indicatorRule, /backdrop-filter\s*:/, 'loading indicator must not use backdrop-filter over video');
  const floatingRule = css.match(/\.player-loading-floating\s*\{[\s\S]*?\}/)?.[0] || '';
  assert.match(floatingRule, /top:\s*50%;[\s\S]*left:\s*50%;[\s\S]*transform:\s*translate\(-50%,\s*-50%\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*\.player-loading-indicator/);

  console.log('PASS compact centered loading indicator: no fullscreen grey overlay, transparent loading placeholder, Auto-HDR-safe CSS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
