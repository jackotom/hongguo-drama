/** 播放器全屏信息的纯格式化函数，便于单元测试。 */

export function formatClock(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function formatQualityMeta(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return '当前画面 等待视频信息';
  return `当前画面 ${Math.min(w, h)}P（${w} × ${h}）`;
}

export function seeksToVideoEnd(position, duration, threshold = 1) {
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return false;
  const rightEdgeWindow = Math.max(threshold, Math.min(10, duration * 0.05));
  return position >= duration - rightEdgeWindow;
}

export const PICTURE_MODES = ['fit', 'cover', 'stretch', 'ambient', 'width'];

export const PICTURE_MODE_META = {
  fit: { label: '适应窗口', hint: '完整显示，随窗口缩放。按剧单独记忆。' },
  cover: { label: '铺满画面', hint: '等比放大铺满播放器，消除黑边，边缘可能少量裁剪。按剧单独记忆。' },
  stretch: { label: '拉伸铺满', hint: '不裁切，直接拉满整个播放区域，适合微黑边横屏剧。按剧单独记忆。' },
  ambient: { label: '氛围铺满', hint: '主画面完整清晰，周围用实时模糊同源画面铺满，适合大窗看竖屏剧。按剧单独记忆。' },
  width: { label: '保持宽度', hint: '按宽度显示，上下可能裁剪。按剧单独记忆。' },
};

export function normalizePictureMode(value) {
  return PICTURE_MODES.includes(value) ? value : 'fit';
}

export function nextPictureMode(current) {
  const idx = PICTURE_MODES.indexOf(normalizePictureMode(current));
  return PICTURE_MODES[(idx + 1) % PICTURE_MODES.length];
}
