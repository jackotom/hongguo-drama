const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeContextMenuLanguage,
  buildContextMenuTemplate,
  attachContextMenu,
} = require('./context-menu');

test('normalizeContextMenuLanguage resolves zh-CN, zh-TW, en, vi and locale fallbacks', () => {
  assert.equal(normalizeContextMenuLanguage('zh-CN'), 'zh-CN');
  assert.equal(normalizeContextMenuLanguage('zh-TW'), 'zh-TW');
  assert.equal(normalizeContextMenuLanguage('zh-Hant-HK'), 'zh-TW');
  assert.equal(normalizeContextMenuLanguage('en'), 'en');
  assert.equal(normalizeContextMenuLanguage('en-US'), 'en');
  assert.equal(normalizeContextMenuLanguage('vi'), 'vi');
  assert.equal(normalizeContextMenuLanguage('vi-VN'), 'vi');
  assert.equal(normalizeContextMenuLanguage(''), 'zh-CN');
});

test('buildContextMenuTemplate builds full editable menu respecting editFlags in all 4 languages', () => {
  const params = {
    isEditable: true,
    editFlags: {
      canUndo: true,
      canRedo: false,
      canCut: true,
      canCopy: true,
      canPaste: true,
      canDelete: false,
      canSelectAll: true,
    },
  };

  const zhCN = buildContextMenuTemplate(params, 'zh-CN');
  assert.deepEqual(
    zhCN.filter(i => i.role).map(i => [i.role, i.label, i.enabled]),
    [
      ['undo', '撤销', true],
      ['redo', '重做', false],
      ['cut', '剪切', true],
      ['copy', '复制', true],
      ['paste', '粘贴', true],
      ['delete', '删除', false],
      ['selectAll', '全选', true],
    ],
  );

  const zhTW = buildContextMenuTemplate(params, 'zh-TW');
  assert.equal(zhTW.find(i => i.role === 'undo').label, '還原');
  assert.equal(zhTW.find(i => i.role === 'paste').label, '貼上');

  const en = buildContextMenuTemplate(params, 'en');
  assert.equal(en.find(i => i.role === 'cut').label, 'Cut');
  assert.equal(en.find(i => i.role === 'selectAll').label, 'Select All');

  const vi = buildContextMenuTemplate(params, 'vi');
  assert.equal(vi.find(i => i.role === 'copy').label, 'Sao chép');
  assert.equal(vi.find(i => i.role === 'paste').label, 'Dán');
});

test('buildContextMenuTemplate provides Copy for non-editable selection and skips video or empty clicks', () => {
  const sel = buildContextMenuTemplate({
    isEditable: false,
    mediaType: 'none',
    selectionText: '测试剧名',
    editFlags: { canCopy: true },
  }, 'en');
  assert.deepEqual(sel, [{ role: 'copy', label: 'Copy', enabled: true }]);

  // Must not interfere with video player right-click interactions.
  const video = buildContextMenuTemplate({
    isEditable: false,
    mediaType: 'video',
    selectionText: 'selected text',
    editFlags: { canCopy: true },
  }, 'zh-CN');
  assert.deepEqual(video, []);

  // Empty non-editable click produces no menu.
  const empty = buildContextMenuTemplate({
    isEditable: false,
    mediaType: 'none',
    selectionText: '   ',
    editFlags: {},
  }, 'zh-CN');
  assert.deepEqual(empty, []);
});

test('attachContextMenu pops up localized menu on context-menu event and detaches cleanly', () => {
  let listener = null;
  let currentLang = 'zh-CN';
  const built = [];
  const popups = [];
  const webContents = {
    on(event, fn) { if (event === 'context-menu') listener = fn; },
    removeListener(event, fn) { if (event === 'context-menu' && listener === fn) listener = null; },
  };
  const Menu = {
    buildFromTemplate(tpl) {
      built.push(tpl);
      return { popup(opts) { popups.push(opts); } };
    },
  };
  const fakeWin = { isDestroyed: () => false };
  const detach = attachContextMenu(webContents, {
    Menu,
    getLanguage: () => currentLang,
    getWindow: () => fakeWin,
  });

  assert.equal(typeof listener, 'function');
  // Blank non-editable click does not popup
  listener({}, { isEditable: false, selectionText: '' });
  assert.equal(popups.length, 0);

  // Editable input click pops up with zh-CN labels
  listener({}, { isEditable: true, editFlags: { canPaste: true, canSelectAll: true } });
  assert.equal(popups.length, 1);
  assert.equal(popups[0].window, fakeWin);
  assert.equal(built[0].find(i => i.role === 'paste').label, '粘贴');

  // Switch language to vi and fire again
  currentLang = 'vi';
  listener({}, { isEditable: true, editFlags: { canPaste: true } });
  assert.equal(popups.length, 2);
  assert.equal(built[1].find(i => i.role === 'paste').label, 'Dán');

  detach();
  assert.equal(listener, null);
});
