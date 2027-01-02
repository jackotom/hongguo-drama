import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { transformSync } from 'esbuild';
import { createTranslator, formatMessage } from '../../i18n/translator.mjs';

const json = name => JSON.parse(fs.readFileSync(new URL(`../../i18n/${name}`, import.meta.url), 'utf8'));
const translators = {
  'zh-CN': (value, values) => formatMessage(value, values),
  'zh-TW': createTranslator(json('zh-TW.json'), json('templates.zh-TW.json')),
  en: createTranslator(json('en.json'), json('templates.json'), { nested: true }),
  vi: createTranslator(json('vi.json'), json('templates.vi.json'), { nested: true }),
};
const source = fs.readFileSync(new URL('../PlayerDialogs.jsx', import.meta.url), 'utf8');
const compiled = transformSync(source, { loader: 'jsx', format: 'cjs' }).code;
const loadDialog = (t) => {
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', compiled)(
    mod, mod.exports,
    name => name === 'react' ? React : name === '../i18n' ? { t, useLanguage() {} } : { Layers: 'i', Trash2: 'i' },
  );
  return mod.exports.default;
};

const text = node => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) + (node.type === 'p' ? '\n' : '') : typeof node === 'string' ? node : '';

// The dictionary keys cover the whole message, so the dialog must translate it before splitting into lines.
test('all library confirm dialogs translate cleanly across zh-CN, zh-TW, en and vi while preserving paragraphs', () => {
  const cases = [
    {
      title: '删除本地文件',
      okText: '删除文件',
      message: '将删除《A》已下载的 3 个文件，释放 1 MB。\n剧集仍保留在列表中，之后可以随时在线播放或重新下载。',
      paragraphs: 2,
    },
    {
      title: '永久移除剧库记录',
      okText: '永久移除',
      message: '将永久移除《A》的剧库记录，不能通过恢复列表找回。同时清理本剧播放缓存。本地下载视频文件不会删除；以后可重新搜索添加。',
      paragraphs: 1,
    },
    {
      title: '删除全部本地文件',
      okText: '全部删除',
      message: '将删除所有已下载的剧集文件（包括已从剧库移除但保留的视频），共 3 个文件、1 MB。\n剧集列表与分集信息会保留，之后仍可在线播放或重新下载。',
      paragraphs: 2,
    },
    {
      title: '清空全部剧库记录',
      okText: '确认清空',
      message: '将永久移除剧库中的全部 3 部短剧记录，不能通过恢复列表找回，同时清理播放缓存。\n本地已下载的视频文件不会删除；以后可重新搜索添加。',
      paragraphs: 2,
    },
    {
      title: '开启看完自动删除',
      okText: '开启自动删除',
      message: '看完一集后，将永久删除该集已下载的视频、在线播放缓存和转码缓存。需要时可重新下载。',
      paragraphs: 1,
    },
    {
      title: '开启看完自动删除',
      okText: '开启自动删除',
      message: '大集结束后，将永久删除本组已播完的原集下载文件、在线播放缓存和转码缓存。跳过的原集保留。',
      paragraphs: 1,
    },
  ];

  for (const [lang, t] of Object.entries(translators)) {
    const PlayerDialogs = loadDialog(t);
    for (const c of cases) {
      const shown = text(PlayerDialogs({ confirmAsk: { title: c.title, message: c.message, okText: c.okText } }));
      if (lang === 'en' || lang === 'vi') {
        assert.doesNotMatch(shown, /[\u4e00-\u9fff]/, `${lang} leaked Chinese in "${c.title}": ${shown}`);
      }
      const lines = shown.split('\n').filter(Boolean);
      assert.equal(lines.length >= c.paragraphs, true, `${lang} lost paragraph break in "${c.title}": ${shown}`);
    }
  }
});

test('ReleaseCalendar date range translates cleanly across all four languages (#340/#341)', () => {
  const sample = ' · 2026-12-01 至 2027-01-02';
  assert.equal(translators['zh-CN'](sample), ' · 2026-12-01 至 2027-01-02');
  assert.equal(translators['zh-TW'](sample), ' · 2026-12-01 至 2027-01-02');
  assert.equal(translators.en(sample), ' · 2026-12-01 to 2027-01-02');
  assert.equal(translators.vi(sample), ' · 2026-12-01 đến 2027-01-02');
});
