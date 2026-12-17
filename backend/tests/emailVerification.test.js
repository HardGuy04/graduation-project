// Kiểm thử xác thực email bằng OTP: node --test tests/emailVerification.test.js (server phải đang chạy)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, testEmail, login, otpCodeFor, dbQuery, dbClose } from './helpers.js';

const PASSWORD = 'Test@12345';

/** Đăng ký nhưng KHÔNG xác thực, trả email + mã (đọc từ log mail của địa chỉ thử nghiệm). */
async function registerUnverified(tag, extra = {}) {
  const email = testEmail(tag);
  const r = await api('POST', '/api/auth/register', {
    body: { fullName: 'Lê Văn Kiểm Thử', email, phone: '0900000000', password: PASSWORD, ...extra },
  });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  const code = await otpCodeFor(email);
  return { email, code, body: r.body.data };
}

test('đăng ký → 202 yêu cầu xác thực, KHÔNG trả token và KHÔNG trả mã OTP', async () => {
  const r = await api('POST', '/api/auth/register', {
    body: { fullName: 'Lê Văn Kiểm Thử', email: testEmail('otp-reg'), phone: '0900000000', password: PASSWORD },
  });
  assert.equal(r.status, 202);
  assert.equal(r.body.data.verificationRequired, true);
  assert.ok(r.body.data.email);
  assert.equal(r.body.data.accessToken, undefined);
  assert.equal(r.body.data.refreshToken, undefined);
  assert.equal(r.body.data.user, undefined);
  assert.equal(r.body.data.devCode, undefined);
});

test('email chưa xác thực → đăng nhập bị chặn 403 EMAIL_NOT_VERIFIED', async () => {
  const { email } = await registerUnverified('otp-unverified');
  const r = await api('POST', '/api/auth/login', { body: { email, password: PASSWORD } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'EMAIL_NOT_VERIFIED');
});

test('mã sai → 400 INVALID_CODE; mã đúng → 200 và đăng nhập được', async () => {
  const { email, code } = await registerUnverified('otp-ok');
  const wrong = await api('POST', '/api/auth/verify-email', { body: { email, code: code === '000000' ? '111111' : '000000' } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error.code, 'INVALID_CODE');

  const ok = await api('POST', '/api/auth/verify-email', { body: { email, code } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.email, email);

  const session = await login(email, PASSWORD);
  assert.ok(session.accessToken && session.refreshToken);
  assert.ok(session.user.emailVerifiedAt);
});

test('mã đã dùng không thể dùng lại', async () => {
  const { email, code } = await registerUnverified('otp-reuse');
  assert.equal((await api('POST', '/api/auth/verify-email', { body: { email, code } })).status, 200);
  const again = await api('POST', '/api/auth/verify-email', { body: { email, code } });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'EMAIL_ALREADY_VERIFIED');
});

test('mã không hợp lệ về định dạng → 400', async () => {
  const { email } = await registerUnverified('otp-format');
  for (const code of ['', '12', 'abcdef', '1234567']) {
    const r = await api('POST', '/api/auth/verify-email', { body: { email, code } });
    assert.equal(r.status, 400, `mã "${code}" phải bị từ chối`);
  }
});

test('sai 5 lần → lần thứ 6 báo OTP_TOO_MANY_ATTEMPTS kể cả khi đúng mã', async () => {
  const { email, code } = await registerUnverified('otp-attempts');
  const bad = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i += 1) {
    const r = await api('POST', '/api/auth/verify-email', { body: { email, code: bad } });
    assert.equal(r.status, 400);
  }
  const blocked = await api('POST', '/api/auth/verify-email', { body: { email, code } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'OTP_TOO_MANY_ATTEMPTS');
});

test('gửi lại mã quá sớm → 429 OTP_TOO_SOON', async () => {
  const { email } = await registerUnverified('otp-cooldown');
  const r = await api('POST', '/api/auth/resend-otp', { body: { email } });
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'OTP_TOO_SOON');
});

test('gửi lại mã cho email không tồn tại → 200 (không lộ tài khoản)', async () => {
  const r = await api('POST', '/api/auth/resend-otp', { body: { email: testEmail('otp-ghost') } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.sent, true);
});

test('DB chỉ lưu hash của mã, không lưu mã thô', async () => {
  const { email, code } = await registerUnverified('otp-hash');
  const rows = await dbQuery(
    `SELECT ev.code_hash FROM email_verification ev JOIN users u ON u.id = ev.user_id
      WHERE u.email = ? ORDER BY ev.id DESC LIMIT 1`,
    [email],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code_hash.includes(code), false);
  assert.match(rows[0].code_hash, /^[0-9a-f]{64}$/);
  await dbClose();
});

test('đăng ký trùng email (chưa xác thực) → 409 EMAIL_TAKEN', async () => {
  const { email } = await registerUnverified('otp-dup');
  const r = await api('POST', '/api/auth/register', {
    body: { fullName: 'Trùng', email, password: PASSWORD },
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'EMAIL_TAKEN');
});
