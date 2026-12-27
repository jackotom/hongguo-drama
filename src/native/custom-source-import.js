const { randomUUID } = require('node:crypto');
const axios = require('axios');
const { validateSource: defaultValidateSource } = require('./custom-source');
const { isPublicMediaUrl, webMediaRequestOptions } = require('./web-media-guard');

const MAX_IMPORT_FILE_BYTES = 1024 * 1024;
const MAX_CUSTOM_SOURCES = 100;
const MAX_INVALID_DETAILS = 20;
const IMPORT_FETCH_TIMEOUT_MS = 12000;
const IMPORT_USER_AGENT = 'Mozilla/5.0';

const HEADER_NAME_TOKENS = new Set(['name', 'title', 'label', 'site', 'source', '名称', '来源', '来源名称', '片库', '站点', '名称/标题']);
const HEADER_URL_TOKENS = new Set(['url', 'api', 'apiurl', 'endpoint', 'link', 'address', '地址', '接口', 'api地址', '接口地址', 'api 地址']);
const NON_CMS_API_PREFIX = /^(?:csp_|clan:\/\/|assets:\/\/|file:\/\/|js:|py:|jar:)/i;
const URL_PATTERN = /https?:\/\/[^\s"'<>|]+/i;

function plainText(value) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, '').trim() : '';
}

function sanitizeLabel(value, fallback) {
  const clean = plainText(String(value || ''))
    .replace(/https?:\/\/[^@\s]+@/gi, 'https://***@')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return fallback;
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
}

function defaultNameFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.replace(/^www\./i, '').slice(0, 80) || '未命名来源';
  } catch {
    return '未命名来源';
  }
}

function normalizeUrlKey(href) {
  const parsed = new URL(href);
  const trimmedPath = parsed.pathname.replace(/\/+$/, '') || '/';
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${trimmedPath}${parsed.search}`;
}

function parseEnabledFlag(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const token = value.trim().toLowerCase();
    if (['false', '0', 'no', 'off', 'disabled', '停用', '禁用', '关闭'].includes(token)) return false;
    if (['true', '1', 'yes', 'on', 'enabled', '启用', '开启'].includes(token)) return true;
  }
  return undefined;
}

function extractObjectRecord(entry, fallbackKey = '') {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    if (NON_CMS_API_PREFIX.test(trimmed)) {
      return { skipReason: '不支持插件或非苹果 CMS V10 接口', label: sanitizeLabel(fallbackKey || trimmed, '未命名条目') };
    }
    const urlMatch = trimmed.match(URL_PATTERN);
    if (!urlMatch) return { skipReason: '缺少有效的 HTTP 或 HTTPS 接口地址', label: sanitizeLabel(fallbackKey || trimmed, '未命名条目') };
    const url = urlMatch[0];
    return { name: plainText(fallbackKey) || defaultNameFromUrl(url), url, enabled: undefined };
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { skipReason: '条目格式无效', label: sanitizeLabel(fallbackKey, '未命名条目') };
  }

  const rawType = entry.type;
  const rawApi = entry.url ?? entry.api ?? entry.apiUrl ?? entry.api_url ?? entry.endpoint;
  const rawName = entry.name ?? entry.title ?? entry.label ?? fallbackKey ?? entry.key;
  const label = sanitizeLabel(rawName || fallbackKey, '未命名条目');

  // Filter out TVBox spider / jar / web-parser entries that are not MacCMS V10 JSON APIs.
  if (rawType === 3 || rawType === '3' || rawType === 4 || rawType === '4'
    || (typeof entry.jar === 'string' && entry.jar.trim() && !rawApi)) {
    return { skipReason: '不支持插件或非苹果 CMS V10 接口', label };
  }
  if (typeof rawApi !== 'string' || !rawApi.trim()) {
    return { skipReason: '缺少接口地址', label };
  }
  const trimmedUrl = rawApi.trim();
  if (NON_CMS_API_PREFIX.test(trimmedUrl) || /\.(?:jar|py|js)(?:$|[?#])/i.test(trimmedUrl)) {
    return { skipReason: '不支持插件或非苹果 CMS V10 接口', label };
  }

  const name = plainText(String(rawName || '')) || defaultNameFromUrl(trimmedUrl);
  const enabled = parseEnabledFlag(entry.enabled ?? entry.active ?? entry.enable);
  return { name, url: trimmedUrl, enabled };
}

function extractRecordsFromJson(parsed) {
  const records = [];
  const pushItem = (entry, fallbackKey = '', indexLabel = '') => {
    const extracted = extractObjectRecord(entry, fallbackKey);
    records.push({
      ...extracted,
      sourceIndex: indexLabel || fallbackKey || `#${records.length + 1}`,
    });
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((entry, idx) => pushItem(entry, '', `第 ${idx + 1} 项`));
    return records;
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('JSON 列表格式无效，请提供数组或对象结构');
  }

  const containerKeys = ['sources', 'custom_sources', 'api_site', 'sites', 'list', 'data'];
  let container = null;
  for (const key of containerKeys) {
    if (Object.hasOwn(parsed, key) && parsed[key] && typeof parsed[key] === 'object') {
      container = parsed[key];
      break;
    }
  }

  if (Array.isArray(container)) {
    container.forEach((entry, idx) => pushItem(entry, '', `第 ${idx + 1} 项`));
    return records;
  }
  if (container && typeof container === 'object') {
    Object.entries(container).forEach(([key, entry]) => pushItem(entry, key, key));
    return records;
  }

  // Single source object: { name, url/api }
  if (typeof parsed.url === 'string' || typeof parsed.api === 'string' || typeof parsed.apiUrl === 'string') {
    pushItem(parsed, '', '第 1 项');
    return records;
  }

  // Top-level dictionary: { "siteKey": { name, api/url } | "https://..." }
  const entries = Object.entries(parsed);
  if (entries.length > 0 && entries.every(([, val]) => typeof val === 'string' || (val && typeof val === 'object' && !Array.isArray(val)))) {
    entries.forEach(([key, entry]) => pushItem(entry, key, key));
    return records;
  }

  throw new Error('未在 JSON 中识别到自定义播放源列表');
}

function splitCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isHeaderRow(firstCell, secondCell) {
  const a = plainText(firstCell).toLowerCase();
  const b = plainText(secondCell).toLowerCase();
  return HEADER_NAME_TOKENS.has(a) && HEADER_URL_TOKENS.has(b);
}

function parseTextLine(rawLine, lineNo) {
  const line = rawLine.trim();
  if (!line || line.startsWith('#') || line.startsWith('//') || line.startsWith(';')) {
    return null;
  }
  const sourceIndex = `第 ${lineNo} 行`;

  // 1) Delimited by tab or pipe
  for (const sep of ['\t', '|']) {
    if (line.includes(sep)) {
      const parts = line.split(sep).map(part => part.trim());
      if (parts.length >= 2) {
        if (isHeaderRow(parts[0], parts[1])) return null;
        const [first, second, third] = parts;
        const firstIsUrl = /^https?:\/\//i.test(first);
        const secondIsUrl = /^https?:\/\//i.test(second);
        if (secondIsUrl) {
          return { sourceIndex, name: plainText(first) || defaultNameFromUrl(second), url: second, enabled: parseEnabledFlag(third) };
        }
        if (firstIsUrl) {
          return { sourceIndex, name: plainText(second) || defaultNameFromUrl(first), url: first, enabled: parseEnabledFlag(third) };
        }
        return { sourceIndex, skipReason: '缺少有效的 HTTP 或 HTTPS 接口地址', label: sanitizeLabel(first || line, sourceIndex) };
      }
    }
  }

  // 2) CSV comma delimited (handles quoted cells)
  if (line.includes(',')) {
    const cells = splitCsvLine(line);
    if (cells.length >= 2) {
      if (isHeaderRow(cells[0], cells[1])) return null;
      const [first, second, third] = cells;
      const firstIsUrl = /^https?:\/\//i.test(first);
      const secondIsUrl = /^https?:\/\//i.test(second);
      if (secondIsUrl) {
        return { sourceIndex, name: plainText(first) || defaultNameFromUrl(second), url: second, enabled: parseEnabledFlag(third) };
      }
      if (firstIsUrl) {
        return { sourceIndex, name: plainText(second) || defaultNameFromUrl(first), url: first, enabled: parseEnabledFlag(third) };
      }
    }
  }

  // 3) Free-form line containing a URL: "片库A https://..." or "片库A：https://..." or pure URL
  const urlMatch = line.match(URL_PATTERN);
  if (urlMatch) {
    const url = urlMatch[0].replace(/[,;，；。]+$/, '');
    const before = line.slice(0, urlMatch.index).replace(/[-:=：|,\s]+$/, '').trim();
    const after = line.slice(urlMatch.index + urlMatch[0].length).replace(/^[-:=：|,\s]+/, '').trim();
    const enabledFromAfter = parseEnabledFlag(after);
    const name = plainText(before) || (enabledFromAfter === undefined ? plainText(after) : '') || defaultNameFromUrl(url);
    return { sourceIndex, name, url, enabled: enabledFromAfter };
  }

  if (NON_CMS_API_PREFIX.test(line)) {
    return { sourceIndex, skipReason: '不支持插件或非苹果 CMS V10 接口', label: sanitizeLabel(line, sourceIndex) };
  }
  return { sourceIndex, skipReason: '未识别到有效的 HTTP 或 HTTPS 接口地址', label: sanitizeLabel(line, sourceIndex) };
}

function parseCustomSourceText(rawText) {
  if (typeof rawText !== 'string') {
    throw new Error('导入内容无效');
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_IMPORT_FILE_BYTES) {
    throw new Error('导入内容过大，单个文件请勿超过 1 MB');
  }
  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new Error('导入内容为空，请提供有效的 JSON 或文本播放源列表');
  }

  const looksLikeJson = cleaned.startsWith('{') || cleaned.startsWith('[');
  if (looksLikeJson) {
    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      throw new Error('JSON 格式解析失败，请检查括号、引号或逗号是否完整');
    }
    return { format: 'json', records: extractRecordsFromJson(parsed) };
  }

  const lines = cleaned.split(/\r?\n/);
  const records = [];
  for (let i = 0; i < lines.length; i++) {
    const item = parseTextLine(lines[i], i + 1);
    if (item) records.push(item);
  }
  if (!records.length) {
    throw new Error('未识别到可导入的播放源条目');
  }
  return { format: 'text', records };
}

function planCustomSourceImport(rawText, existingSources = [], {
  validateSource = defaultValidateSource,
  maxTotal = MAX_CUSTOM_SOURCES,
} = {}) {
  const { format, records } = parseCustomSourceText(rawText);
  const existingList = Array.isArray(existingSources) ? existingSources : [];
  const existingKeys = new Set();
  for (const item of existingList) {
    try {
      const normalized = validateSource({ name: item?.name || 'x', url: item?.url, enabled: item?.enabled !== false });
      existingKeys.add(normalizeUrlKey(normalized.url));
    } catch {
      if (typeof item?.url === 'string' && item.url.trim()) {
        try { existingKeys.add(normalizeUrlKey(item.url.trim())); } catch {}
      }
    }
  }

  const seenInBatch = new Set();
  const validCandidates = [];
  const invalidSamples = [];
  let existingDuplicateCount = 0;
  let fileDuplicateCount = 0;
  let invalidCount = 0;

  const pushInvalid = (label, reason) => {
    invalidCount++;
    if (invalidSamples.length < MAX_INVALID_DETAILS) {
      invalidSamples.push({ label: sanitizeLabel(label, '未命名条目'), reason });
    }
  };

  for (const record of records) {
    if (record.skipReason) {
      pushInvalid(record.label || record.sourceIndex, record.skipReason);
      continue;
    }
    let validated;
    try {
      validated = validateSource({
        name: record.name,
        url: record.url,
        enabled: record.enabled !== false,
      });
    } catch (error) {
      pushInvalid(record.name || record.sourceIndex, error.message || '自定义源配置无效');
      continue;
    }
    const key = normalizeUrlKey(validated.url);
    if (existingKeys.has(key)) {
      existingDuplicateCount++;
      continue;
    }
    if (seenInBatch.has(key)) {
      fileDuplicateCount++;
      continue;
    }
    seenInBatch.add(key);
    validCandidates.push({
      name: validated.name,
      url: validated.url,
      enabled: record.enabled === false ? false : true,
      explicitDisabled: record.enabled === false,
    });
  }

  const remainingCapacity = Math.max(0, maxTotal - existingList.length);
  const items = validCandidates.slice(0, remainingCapacity);
  const overflowCount = Math.max(0, validCandidates.length - items.length);

  return {
    format,
    totalParsed: records.length,
    items,
    duplicateCount: existingDuplicateCount + fileDuplicateCount,
    existingDuplicateCount,
    fileDuplicateCount,
    invalidCount,
    invalidSamples,
    overflowCount,
    maxTotal,
    existingCount: existingList.length,
  };
}

function commitCustomSourceImport(existingSources = [], incomingItems = [], {
  enableImported = true,
  validateSource = defaultValidateSource,
  maxTotal = MAX_CUSTOM_SOURCES,
  makeId = randomUUID,
} = {}) {
  if (!Array.isArray(incomingItems) || incomingItems.length === 0) {
    throw new Error('没有可导入的播放源');
  }
  if (incomingItems.length > maxTotal * 2) {
    throw new Error('单次导入数量超过上限，请精简后再导入');
  }
  const existingList = Array.isArray(existingSources) ? existingSources : [];
  const existingKeys = new Set();
  for (const item of existingList) {
    try {
      const normalized = validateSource({ name: item?.name || 'x', url: item?.url, enabled: item?.enabled !== false });
      existingKeys.add(normalizeUrlKey(normalized.url));
    } catch {
      if (typeof item?.url === 'string' && item.url.trim()) {
        try { existingKeys.add(normalizeUrlKey(item.url.trim())); } catch {}
      }
    }
  }

  const added = [];
  let duplicateCount = 0;
  let invalidCount = 0;
  let overflowCount = 0;

  for (const raw of incomingItems) {
    let validated;
    try {
      const resolvedEnabled = enableImported ? (raw?.enabled !== false) : false;
      validated = validateSource({
        name: raw?.name,
        url: raw?.url,
        enabled: resolvedEnabled,
      });
    } catch {
      invalidCount++;
      continue;
    }
    const key = normalizeUrlKey(validated.url);
    if (existingKeys.has(key)) {
      duplicateCount++;
      continue;
    }
    if (existingList.length + added.length >= maxTotal) {
      overflowCount++;
      continue;
    }
    existingKeys.add(key);
    added.push({
      id: makeId(),
      name: validated.name,
      url: validated.url,
      enabled: validated.enabled,
    });
  }

  return {
    nextSources: [...existingList, ...added],
    added,
    addedCount: added.length,
    duplicateCount,
    invalidCount,
    overflowCount,
    maxTotal,
  };
}

function serializeCustomSourcesForExport(sources = []) {
  const list = Array.isArray(sources) ? sources : [];
  return `${JSON.stringify({
    format: 'hongguo-custom-sources',
    version: 1,
    exportedAt: new Date().toISOString(),
    sources: list.map(item => ({
      name: plainText(item?.name),
      url: String(item?.url || '').trim(),
      enabled: item?.enabled !== false,
    })).filter(item => item.name && item.url),
  }, null, 2)}\n`;
}

async function fetchCustomSourceListFromUrl(rawUrl, existingSources = [], {
  httpGet = axios.get,
  guardOptions = webMediaRequestOptions,
  validateSource = defaultValidateSource,
  maxTotal = MAX_CUSTOM_SOURCES,
} = {}) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 4096 || !isPublicMediaUrl(trimmed)) {
    throw new Error('订阅链接需为不含账号密码的公网 HTTP 或 HTTPS 地址');
  }
  const parsed = new URL(trimmed);
  parsed.hash = '';
  const guard = guardOptions(parsed.href);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMPORT_FETCH_TIMEOUT_MS);
  let stream = null;
  try {
    const response = await httpGet(parsed.href, {
      ...guard,
      proxy: false,
      adapter: 'http',
      timeout: IMPORT_FETCH_TIMEOUT_MS,
      signal: controller.signal,
      decompress: false,
      maxContentLength: MAX_IMPORT_FILE_BYTES,
      maxBodyLength: 1024,
      responseType: 'stream',
      validateStatus: () => true,
      headers: {
        Accept: 'application/json, text/plain, text/csv, */*',
        'Accept-Encoding': 'identity',
        'User-Agent': IMPORT_USER_AGENT,
      },
    });
    const status = response?.status;
    if (status !== undefined && status !== 200) {
      response?.data?.destroy?.();
      throw new Error('无法拉取订阅链接，请确认公网地址可访问');
    }
    const contentLength = Number(response?.headers?.['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_FILE_BYTES) {
      response?.data?.destroy?.();
      throw new Error('订阅链接返回内容过大，请勿超过 1 MB');
    }
    let text = '';
    if (typeof response?.data === 'string') {
      if (Buffer.byteLength(response.data, 'utf8') > MAX_IMPORT_FILE_BYTES) {
        throw new Error('订阅链接返回内容过大，请勿超过 1 MB');
      }
      text = response.data;
    } else if (response?.data && typeof response.data[Symbol.asyncIterator] === 'function') {
      stream = response.data;
      const chunks = [];
      let totalBytes = 0;
      for await (const rawChunk of stream) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        totalBytes += chunk.length;
        if (totalBytes > MAX_IMPORT_FILE_BYTES) {
          stream.destroy?.();
          throw new Error('订阅链接返回内容过大，请勿超过 1 MB');
        }
        chunks.push(chunk);
      }
      text = Buffer.concat(chunks).toString('utf8');
    }
    const preview = planCustomSourceImport(text, existingSources, { validateSource, maxTotal });
    const shortPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return {
      sourceLabel: `${parsed.hostname}${shortPath}`.slice(0, 80),
      preview,
    };
  } catch (error) {
    stream?.destroy?.();
    if (/^(订阅链接|导入内容|JSON |未在 JSON|未识别到|无法拉取订阅链接)/.test(error.message || '')) throw error;
    if (error.code === 'ERR_BAD_RESPONSE' || /maxContentLength/i.test(String(error.message || ''))) {
      throw new Error('订阅链接返回内容过大，请勿超过 1 MB');
    }
    throw new Error(controller.signal.aborted || ['ECONNABORTED', 'ETIMEDOUT'].includes(error.code)
      ? '订阅链接拉取超时，请检查网络后重试'
      : '无法拉取订阅链接，请确认公网地址可访问');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  MAX_IMPORT_FILE_BYTES,
  MAX_CUSTOM_SOURCES,
  MAX_INVALID_DETAILS,
  normalizeUrlKey,
  parseCustomSourceText,
  planCustomSourceImport,
  commitCustomSourceImport,
  serializeCustomSourcesForExport,
  fetchCustomSourceListFromUrl,
};
