const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCoverUrl } = require('./cover-url');

test('normalizeCoverUrl converts fqnovelpic/byteimg HEIC and signed novel-pic URLs to public JPEG', () => {
  assert.equal(
    normalizeCoverUrl('https://p3-reading-sign.fqnovelpic.com/novel-pic/abc123~tplv-81nmtwyey9-superreso-aifit:400:0.heic?lk3s=1&x-expires=1700000000'),
    'https://p3-novel.byteimg.com/novel-pic/abc123~tplv-shrink:640:0.image'
  );
  assert.equal(
    normalizeCoverUrl('https://p9-reading-sign.fqnovelpic.com/novel-pic/xyz789~tplv-shrink:640:0.jpeg?x-expires=1700000000&x-signature=deadbeef'),
    'https://p3-novel.byteimg.com/novel-pic/xyz789~tplv-shrink:640:0.image'
  );
  assert.equal(
    normalizeCoverUrl('//p3-novel.byteimg.com/novel-pic/proto~tplv-resize:300:0.heic'),
    'https://p3-novel.byteimg.com/novel-pic/proto~tplv-shrink:640:0.image'
  );
});

test('normalizeCoverUrl drops unknown HEIC URLs and keeps ordinary public image URLs', () => {
  assert.equal(normalizeCoverUrl('https://img.example/a.heic?x=1'), '');
  assert.equal(normalizeCoverUrl('https://p3-novel.byteimg.com/novel-pic/ok~tplv-shrink:640:0.image'), 'https://p3-novel.byteimg.com/novel-pic/ok~tplv-shrink:640:0.image');
  assert.equal(normalizeCoverUrl('https://cdn.example.com/poster.jpg'), 'https://cdn.example.com/poster.jpg');
  assert.equal(normalizeCoverUrl('javascript:alert(1)'), '');
  assert.equal(normalizeCoverUrl('http://127.0.0.1/private.jpg'), '');
  assert.equal(normalizeCoverUrl('http://192.168.1.2/private.jpg'), '');
  assert.equal(normalizeCoverUrl('http://[::1]/private.jpg'), '');
  assert.equal(normalizeCoverUrl(''), '');
});
