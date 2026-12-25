// Recover only files named by this application's own storage convention.
const fs = require('node:fs');
const path = require('node:path');
const { safeTitle } = require('./storage.cjs');

function inspectCandidate(store, candidate) {
  store.checkRoot();
  const folder = path.dirname(candidate.file);
  const statDir = fs.lstatSync(folder);
  if (!statDir.isDirectory() || statDir.isSymbolicLink() || fs.realpathSync(folder) !== folder) throw new Error('invalid directory');
  const stat = fs.lstatSync(candidate.file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1) throw new Error('invalid file');
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

async function recoverFiles({ store, media, makeTask, seriesId = null, shouldStop = () => false }) {
  store.checkRoot();
  const report = { added: 0, skipped: 0, errors: [], truncated: false };
  const candidates = [], knownIds = new Set(store.tasks.map(task => task.id));
  for (const entry of fs.readdirSync(store.root, { withFileTypes: true })) {
    const match = /^(.+)_(\d{1,30})$/.exec(entry.name);
    if (!entry.isDirectory() || !match || safeTitle(match[1]) !== match[1] || (seriesId && match[2] !== seriesId)) continue;
    const folder = path.join(store.root, entry.name);
    try {
      if (fs.lstatSync(folder).isSymbolicLink() || fs.realpathSync(folder) !== folder) continue;
      for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
        const download = /^第(\d{3,4})集_([a-f0-9-]{36})\.mp4$/.exec(item.name);
        const merge = /^合并_([a-f0-9-]{36})\.mp4$/.exec(item.name);
        if (!item.isFile() || (!download && !merge)) continue;
        const id = download ? download[2] : merge[1], index = download ? Number(download[1]) : 0;
        if (knownIds.has(id) || index > 1000 || (download && (index < 1 || download[1] !== String(index).padStart(3, '0')))) { report.skipped++; continue; }
        if (candidates.length >= 1000) { report.truncated = true; break; }
        candidates.push({ id, index, seriesId: match[2], title: match[1], file: path.join(folder, item.name), type: download ? 'download' : 'merge' });
        knownIds.add(id);
      }
    } catch { report.errors.push({ title: match[1], error: '读取文件夹失败' }); }
    if (report.truncated) break;
  }
  const catalogs = new Map(), recovered = [];
  for (const candidate of candidates) {
    if (shouldStop()) return { ...report, stopped: true };
    try {
      let task;
      if (candidate.type === 'download') {
        if (!catalogs.has(candidate.seriesId)) {
          try { catalogs.set(candidate.seriesId, await media.series(candidate.seriesId)); }
          catch { catalogs.set(candidate.seriesId, null); report.errors.push({ title: candidate.title, error: '无法读取剧集目录，分集文件未恢复' }); }
        }
        const detail = catalogs.get(candidate.seriesId);
        const episode = detail?.episodes.find(item => item.vid_index === candidate.index);
        if (!episode || !/^\d{1,30}$/.test(String(episode.vid))) { report.skipped++; continue; }
        task = makeTask({ type: 'download', seriesId: candidate.seriesId, seriesTitle: candidate.title, vid: String(episode.vid), episodeIndex: candidate.index, episodeTitle: episode.title, episodeTotal: detail.total, quality: 'auto' });
      } else task = makeTask({ type: 'merge', seriesId: candidate.seriesId, seriesTitle: candidate.title, taskIds: [], recoveredWithoutInputs: true });
      task.id = candidate.id; task.status = 'completed'; task.progress = 100;
      task.artifact = inspectCandidate(store, candidate);
      recovered.push({ task, candidate });
    } catch { report.skipped++; }
  }
  const final = [], completed = new Set(store.tasks.filter(task => task.type === 'download' && task.status === 'completed').map(task => `${task.seriesId}:${task.vid}`));
  for (const { task, candidate } of recovered) {
    const key = `${task.seriesId}:${task.vid}`;
    if (store.tasks.some(existing => existing.id === task.id) || (task.type === 'download' && completed.has(key))) { report.skipped++; continue; }
    try { if (inspectCandidate(store, candidate) !== task.artifact) throw new Error('file changed'); final.push(task); if (task.type === 'download') completed.add(key); } catch { report.skipped++; }
  }
  if (shouldStop()) return { ...report, stopped: true };
  if (final.length) store.add(final);
  report.added = final.length;
  return report;
}
module.exports = { recoverFiles };
