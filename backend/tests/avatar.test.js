// Kiểm thử tải ảnh đại diện: multipart thật (FormData), nhận dạng ảnh theo MAGIC BYTES
// (không tin tên file / Content-Type), giới hạn 2MB, thay ảnh thì xoá file cũ.
// Chạy: node --test tests/avatar.test.js (cần backend đang chạy)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { registerPatient, BASE } from './helpers.js';
import { AVATAR_DIR } from '../src/services/avatar.service.js';

let p;
const init = async () => { p ||= await registerPatient('avatar'); return p; };

// Dọn các file ảnh do chính test này tạo ra (tên bắt đầu bằng <userId>-)
after(() => {
  if (!p || !existsSync(AVATAR_DIR)) return;
  const prefix = `${p.user.id}-`;
  for (const f of readdirSync(AVATAR_DIR)) {
    if (f.startsWith(prefix)) rmSync(path.join(AVATAR_DIR, f), { force: true });
  }
});

// Ảnh PNG 1x1 hợp lệ (magic bytes 89 50 4E 47 ...)
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);

async function upload(token, { buffer, filename = 'a.png', type = 'image/png' }) {
  const fd = new FormData();
  fd.append('avatar', new Blob([buffer], { type }), filename);
  const res = await fetch(`${BASE}/api/auth/me/avatar`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd,
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body };
}

const localName = (url) => url.split('/uploads/avatars/')[1];

test('tải PNG hợp lệ → 200, lưu file trên đĩa, trả về avatarUrl', async () => {
  const { accessToken } = await init();
  const r = await upload(accessToken, { buffer: PNG_1x1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const url = r.body.data.avatarUrl;
  assert.match(url, /^http:\/\/localhost:\d+\/uploads\/avatars\/\d+-\d+-[0-9a-f]{12}\.png$/);
  assert.ok(existsSync(path.join(AVATAR_DIR, localName(url))), 'file phải tồn tại trên đĩa');
});

test('nhận dạng theo magic bytes: JPEG gửi kèm tên .png vẫn lưu thành .jpg', async () => {
  const { accessToken } = await init();
  const r = await upload(accessToken, { buffer: JPEG, filename: 'gia-mao.png', type: 'image/png' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.data.avatarUrl, /\.jpg$/);
});

test('tải ảnh mới → file cũ bị xoá khỏi đĩa', async () => {
  const { accessToken } = await init();
  const first = await upload(accessToken, { buffer: PNG_1x1 });
  const oldFile = path.join(AVATAR_DIR, localName(first.body.data.avatarUrl));
  assert.ok(existsSync(oldFile));

  const second = await upload(accessToken, { buffer: PNG_1x1 });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.data.avatarUrl, first.body.data.avatarUrl);
  assert.equal(existsSync(oldFile), false, 'ảnh cũ phải bị xoá');
  assert.ok(existsSync(path.join(AVATAR_DIR, localName(second.body.data.avatarUrl))));
});

test('file không phải ảnh (chỉ đổi đuôi) → 400 INVALID_INPUT', async () => {
  const { accessToken } = await init();
  const r = await upload(accessToken, { buffer: Buffer.from('day khong phai anh he he'), filename: 'gia.png' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'INVALID_INPUT');
});

test('file rỗng → 400; quá 2MB → 413 FILE_TOO_LARGE', async () => {
  const { accessToken } = await init();
  const empty = await upload(accessToken, { buffer: Buffer.alloc(0) });
  assert.equal(empty.status, 400);

  const big = Buffer.concat([PNG_1x1, Buffer.alloc(2 * 1024 * 1024)]);
  const r = await upload(accessToken, { buffer: big });
  assert.equal(r.status, 413);
  assert.equal(r.body.error.code, 'FILE_TOO_LARGE');
});

test('không gửi file / không có token → bị chặn', async () => {
  const { accessToken } = await init();
  const fd = new FormData();
  fd.append('khac', 'gia tri');
  const noFile = await fetch(`${BASE}/api/auth/me/avatar`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, body: fd,
  });
  assert.equal(noFile.status, 400);

  assert.equal((await upload('token.gia.mao', { buffer: PNG_1x1 })).status, 401);
});
