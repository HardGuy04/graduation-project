import * as authService from '../services/auth.service.js';
import * as emailVerification from '../services/emailVerification.service.js';
import { saveAvatar } from '../services/avatar.service.js';
import { body } from '../utils/validate.js';
import { ok, created, noContent } from '../utils/response.js';
import AppError from '../utils/AppError.js';

export async function register(req, res) {
  // 202 Accepted: tài khoản đã tạo nhưng cần xác thực email trước khi dùng
  res.status(202).json({ data: await authService.register(body(req), { ip: req.ip }) });
}

/** Xác thực email bằng mã OTP đã gửi. */
export async function verifyEmail(req, res) {
  ok(res, await emailVerification.verify(body(req)));
}

/** Gửi lại mã xác thực (giới hạn tần suất trong service). */
export async function resendOtp(req, res) {
  ok(res, await emailVerification.resend({ email: body(req).email, ip: req.ip }));
}

export async function login(req, res) {
  ok(res, await authService.login(body(req), req.ip));
}

export async function refresh(req, res) {
  ok(res, await authService.refresh(body(req)));
}

export async function logout(req, res) {
  await authService.logout(body(req));
  noContent(res);
}

export async function getMe(req, res) {
  const user = await authService.getUserProfile(req.user.id);
  if (!user) throw new AppError(404, 'NOT_FOUND', 'Không tìm thấy tài khoản');
  ok(res, user);
}

export async function updateMe(req, res) {
  ok(res, await authService.updateMe(req.user, body(req)));
}

export async function uploadAvatar(req, res) {
  await saveAvatar(req.user.id, req.file);
  ok(res, await authService.getUserProfile(req.user.id));
}

export async function changePassword(req, res) {
  ok(res, await authService.changePassword(req.user, body(req)));
}
