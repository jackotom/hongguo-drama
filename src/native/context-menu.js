/**
 * Native right-click context menu for editable inputs and selected text (#257).
 * - Editable controls (<input>, <textarea>, contenteditable): full editing menu
 *   (Undo, Redo, Cut, Copy, Paste, Delete, Select All) enabled dynamically from editFlags.
 * - Non-editable areas with text selection (excluding video surfaces): Copy only.
 * - Otherwise: no menu, so custom UI context menus (e.g. ImmersiveFeed video menu)
 *   and player interactions remain undisturbed.
 */

const CONTEXT_MENU_LABELS = Object.freeze({
  'zh-CN': Object.freeze({
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    delete: '删除',
    selectAll: '全选',
  }),
  'zh-TW': Object.freeze({
    undo: '還原',
    redo: '重做',
    cut: '剪下',
    copy: '複製',
    paste: '貼上',
    delete: '刪除',
    selectAll: '全選',
  }),
  en: Object.freeze({
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    delete: 'Delete',
    selectAll: 'Select All',
  }),
  vi: Object.freeze({
    undo: 'Hoàn tác',
    redo: 'Làm lại',
    cut: 'Cắt',
    copy: 'Sao chép',
    paste: 'Dán',
    delete: 'Xóa',
    selectAll: 'Chọn tất cả',
  }),
});

function normalizeContextMenuLanguage(language) {
  const raw = String(language || '').trim();
  if (raw === 'zh-CN' || raw === 'zh-TW' || raw === 'en' || raw === 'vi') return raw;
  if (/^vi(?:[-_.@]|$)/i.test(raw)) return 'vi';
  if (/^zh(?:[-_.@](?:hant|tw|hk|mo)\b|[-_.@].*[-_.@](?:hant|tw|hk|mo)\b)/i.test(raw)) return 'zh-TW';
  if (/^zh(?:[-_.@]|$)/i.test(raw)) return 'zh-CN';
  if (raw) return 'en';
  return 'zh-CN';
}

function getContextMenuLabels(language) {
  return CONTEXT_MENU_LABELS[normalizeContextMenuLanguage(language)] || CONTEXT_MENU_LABELS['zh-CN'];
}

function buildContextMenuTemplate(params, language = 'zh-CN') {
  if (!params || typeof params !== 'object') return [];
  const labels = getContextMenuLabels(language);
  const flags = params.editFlags && typeof params.editFlags === 'object' ? params.editFlags : {};

  if (params.isEditable === true) {
    return [
      { role: 'undo', label: labels.undo, enabled: Boolean(flags.canUndo) },
      { role: 'redo', label: labels.redo, enabled: Boolean(flags.canRedo) },
      { type: 'separator' },
      { role: 'cut', label: labels.cut, enabled: Boolean(flags.canCut) },
      { role: 'copy', label: labels.copy, enabled: Boolean(flags.canCopy) },
      { role: 'paste', label: labels.paste, enabled: Boolean(flags.canPaste) },
      { role: 'delete', label: labels.delete, enabled: Boolean(flags.canDelete) },
      { type: 'separator' },
      { role: 'selectAll', label: labels.selectAll, enabled: Boolean(flags.canSelectAll) },
    ];
  }

  // Never interfere with video player surfaces.
  if (params.mediaType === 'video') return [];

  const selection = String(params.selectionText || '').trim();
  if (selection.length > 0 && flags.canCopy !== false) {
    return [
      { role: 'copy', label: labels.copy, enabled: true },
    ];
  }

  return [];
}

function attachContextMenu(webContents, { Menu, getLanguage = () => 'zh-CN', getWindow = null } = {}) {
  if (!webContents || typeof webContents.on !== 'function' || !Menu?.buildFromTemplate) return () => {};
  const handler = (_event, params) => {
    const language = typeof getLanguage === 'function' ? getLanguage() : 'zh-CN';
    const template = buildContextMenuTemplate(params, language);
    if (!template.length) return;
    const menu = Menu.buildFromTemplate(template);
    const win = typeof getWindow === 'function' ? getWindow() : undefined;
    if (win && !win.isDestroyed?.()) {
      menu.popup({ window: win });
    } else {
      menu.popup();
    }
  };
  webContents.on('context-menu', handler);
  return () => {
    webContents.removeListener?.('context-menu', handler);
  };
}

module.exports = {
  CONTEXT_MENU_LABELS,
  normalizeContextMenuLanguage,
  getContextMenuLabels,
  buildContextMenuTemplate,
  attachContextMenu,
};
