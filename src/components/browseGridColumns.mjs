const POSTER_SCALE_MAP = {
  small: 0.8,
  medium: 1,
  large: 1.3,
  'extra-large': 1.6,
};

export function posterScaleForSize(size) {
  return POSTER_SCALE_MAP[size] || 1;
}

export function computeNaturalBrowseColumns(containerWidth, viewportWidth, posterScale = 1, gap = 20) {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 0;
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : containerWidth;
  const scale = Number.isFinite(posterScale) && posterScale > 0 ? posterScale : 1;
  const spacing = Number.isFinite(gap) && gap >= 0 ? gap : 20;
  const baseWidth = Math.min(300, Math.max(150, vw * 0.1));
  const minTrack = Math.min(containerWidth, baseWidth * scale);
  return Math.max(1, Math.floor((containerWidth + spacing) / (minTrack + spacing)));
}

export function chooseBalancedBrowseColumns() {
  // Keep consistent natural CSS columns across all categories (including 20-item pages like new-drama)
  // so poster cards never jump in size when switching categories.
  return null;
}
