import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { transformSync } from 'esbuild';
import { createTranslator } from '../../i18n/translator.mjs';

const json = name => JSON.parse(fs.readFileSync(new URL(`../../i18n/${name}`, import.meta.url), 'utf8'));
const t = createTranslator(json('en.json'), json('templates.json'), { nested: true });
const source = fs.readFileSync(new URL('../PlayerDialogs.jsx', import.meta.url), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', 'require', transformSync(source, { loader: 'jsx', format: 'cjs' }).code)(
  mod, mod.exports,
  name => name === 'react' ? React : name === '../i18n' ? { t, useLanguage() {} } : { Layers: 'i', Trash2: 'i' },
);

const text = node => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) + (node.type === 'p' ? '\n' : '') : typeof node === 'string' ? node : '';

// The dictionary keys cover the whole message, so the dialog must translate it before splitting into lines.
test('multi-line confirm messages are translated and keep their paragraphs', () => {
  for (const message of [
    '将删除《A》已下载的 3 个文件，释放 1 MB。\n剧集仍保留在列表中，之后可以随时在线播放或重新下载。',
    '将删除所有已下载的剧集文件（包括已从剧库移除但保留的视频），共 3 个文件、1 MB。\n剧集列表与分集信息会保留，之后仍可在线播放或重新下载。',
    '将永久移除剧库中的全部 3 部短剧记录，不能通过恢复列表找回，同时清理播放缓存。\n本地已下载的视频文件不会删除；以后可重新搜索添加。',
  ]) {
    const shown = text(mod.exports.default({ confirmAsk: { title: '删除本地文件', message, okText: '删除文件' } }));
    assert.doesNotMatch(shown, /[\u4e00-\u9fff]/);
    assert.equal(shown.split('\n').filter(Boolean).length >= 2, true, shown);
  }
});
