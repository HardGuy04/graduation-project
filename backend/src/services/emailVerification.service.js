// Mã OTP xác thực email khi tự đăng ký.
//
// Luồng: register() tạo users (email_verified_at = NULL) → gửi mã 6 số → /verify-email
// đánh dấu email_verified_at → đăng nhập được.
//
// Bảo mật:
//  - Chỉ lưu HMAC-SHA256(JWT_SECRET, user_id + ':' + mã), không lưu mã thô.
//  - Hạn dùng OTP_TTL_MINUTES (10 phút), tối đa OTP_MAX_ATTEMPTS (5) lần thử, sau đó hủy mã.
//  - Gửi lại: tối thiểu OTP_RESEND_SECONDS (60s) giữa hai lần, tối đa OTP_MAX_PER_HOUR (5)/giờ.
//  - Tiêu thụ mã bằng MỘT UPDATE có điều kiện + affectedRows (giống refresh token), chống
//    hai request đồng thời cùng dùng một mã.
import crypto from 'node:crypto';
import pool, { withTransaction } from '../config/db.js';
import env from '../config/env.js';
import AppError from '../utils/AppError.js';
import * as v from '../utils/validate.js';
import { sendMail } from './mail.service.js';

const CODE_LENGTH = 6;

const hashCode = (userId, code) => crypto
  .createHmac('sha256', env.JWT_SECRET)
  .update(`${userId}:${code}`)
  .digest('hex');

/** Sinh mã 6 số bằng CSPRNG (không dùng Math.random). */
const generateCode = () => String(crypto.randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, '0');

function otpEmailHtml(code, fullName) {
  return `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto">
  <h2 style="color:#0f766e">MediCare Hub</h2>
  <p>Xin chào ${fullName || 'bạn'},</p>
  <p>Mã xác thực email của bạn là:</p>
  <p style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#0f766e">${code}</p>
  <p>Mã có hiệu lực ${env.OTP_TTL_MINUTES} phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.</p>
</div>`;
}

/**
 * Tạo mã mới và gửi mail. Gọi trong transaction để dòng mã cũ bị hủy cùng lúc.
 * Trả mã thô để dev/test dùng; không bao giờ trả về client ở production.
 *
 * enforceIpLimit: đăng ký KHÔNG giới hạn theo IP (IP của cả phòng máy/NAT là một, và test suite
 * đăng ký vài chục tài khoản từ 127.0.0.1); /resend-otp thì CÓ, vì đó là chỗ dễ bị lạm dụng nhất.
 * Mỗi tài khoản vẫn bị giới hạn theo user_id ở mọi trường hợp.
 */
export async function issueCode(conn, user, { ip, enforceIpLimit = false, freshUser = false } = {}) {
  // freshUser (đăng ký mới): chưa có mã nào → bỏ qua kiểm tra/huỷ mã cũ.
  // Quan trọng: SELECT ... FOR UPDATE trên index rỗng chiếm GAP LOCK, và hai request đăng ký
  // đồng thời cùng chèn vào khoảng đó → DEADLOCK. Tài khoản mới không thể vượt giới hạn.
  if (!freshUser) {
    // Giới hạn tần suất: 60 giây giữa hai lần gửi
    const [[recent]] = await conn.query(
      `SELECT created_at FROM email_verification
        WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
      [user.id],
    );
    if (recent) {
      const [[age]] = await conn.query('SELECT TIMESTAMPDIFF(SECOND, ?, UTC_TIMESTAMP()) AS s', [recent.created_at]);
      if (age.s < env.OTP_RESEND_SECONDS) {
        throw new AppError(429, 'OTP_TOO_SOON', `Vui lòng đợi ${env.OTP_RESEND_SECONDS - age.s} giây rồi gửi lại mã`);
      }
    }
    // Giới hạn theo giờ (theo tài khoản, và theo IP khi enforceIpLimit)
    const [[perHour]] = await conn.query(
      `SELECT COUNT(*) AS n FROM email_verification
        WHERE created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR
          AND (user_id = ? ${enforceIpLimit && ip ? 'OR ip = ?' : ''})`,
      enforceIpLimit && ip ? [user.id, ip] : [user.id],
    );
    if (perHour.n >= env.OTP_MAX_PER_HOUR) {
      throw new AppError(429, 'OTP_LIMIT', 'Bạn đã yêu cầu gửi mã quá nhiều lần, vui lòng thử lại sau 1 giờ');
    }

    // Hủy các mã cũ còn hiệu lực của tài khoản này
    const [old] = await conn.query(
      'SELECT id FROM email_verification WHERE user_id = ? AND consumed_at IS NULL FOR UPDATE',
      [user.id],
    );
    if (old.length) {
      await conn.query('UPDATE email_verification SET consumed_at = UTC_TIMESTAMP() WHERE id IN (?)', [old.map((r) => r.id)]);
    }
  }

  const code = generateCode();
  await conn.query(
    `INSERT INTO email_verification (user_id, code_hash, ip, expires_at, created_at)
     VALUES (?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE, UTC_TIMESTAMP())`,
    [user.id, hashCode(user.id, code), ip || null, env.OTP_TTL_MINUTES],
  );

  return code;
}

/**
 * Gửi mã qua mail. Gọi SAU khi transaction commit: lỗi SMTP không được làm hỏng
 * tài khoản vừa tạo (người dùng vẫn có thể bấm "Gửi lại mã").
 * Trả true nếu đã gửi (hoặc đã log ở dev), false nếu gửi thất bại.
 */
/**
 * Gửi mã qua mail. Gọi SAU khi transaction commit: lỗi SMTP không được làm hỏng
 * tài khoản vừa tạo (người dùng vẫn có thể bấm "Gửi lại mã").
 * Trả true CHỈ khi mail thật sự được chuyển tới SMTP.
 */
export async function sendCode(user, code) {
  try {
    const info = await sendMail({
      to: user.email,
      subject: 'Mã xác thực email — MediCare Hub',
      text: `Xin chào ${user.fullName || 'bạn'},\n\nMã xác thực email của bạn là: ${code}\nMã có hiệu lực ${env.OTP_TTL_MINUTES} phút.\nNếu bạn không yêu cầu, hãy bỏ qua email này.\n\nMediCare Hub`,
      html: otpEmailHtml(code, user.fullName),
    });
    // messageId: SMTP đã nhận mail. Địa chỉ test trả { skipped: true }.
    return Boolean(info?.messageId || info?.skipped);
  } catch (err) {
    console.error(`[mail] Gửi mã tới ${user.email} thất bại: ${err.message}`);
    return false;
  }
}

/** Gửi (lại) mã cho tài khoản đã tồn tại nhưng chưa xác thực. */
export async function resend({ email: rawEmail, ip }) {
  const email = v.email(rawEmail);
  const [[user]] = await pool.query(
    'SELECT id, email, full_name AS fullName, email_verified_at FROM users WHERE email = ? LIMIT 1',
    [email],
  );
  // Không tiết lộ email có tồn tại hay không
  if (!user || user.email_verified_at) return { sent: true };

  const code = await withTransaction((conn) => issueCode(conn, user, { ip, enforceIpLimit: true }));
  const sent = await sendCode(user, code);
  return { sent };
}

/**
 * Kiểm tra mã và đánh dấu email đã xác thực.
 * Trả thông tin user để client có thể đăng nhập ngay.
 *
 * Lưu ý: các nhánh THẤT BẠI ghi thẳng bằng pool (không nằm trong transaction), vì
 * transaction sẽ rollback khi throw → số lần thử sai không được lưu và không bao giờ bị chặn.
 */
export async function verify({ email: rawEmail, code: rawCode }) {
  const email = v.email(rawEmail);
  if (typeof rawCode !== 'string' || !/^\d{6}$/.test(rawCode.trim())) {
    throw new AppError(400, 'INVALID_CODE', 'Mã xác thực phải gồm 6 chữ số');
  }
  const code = rawCode.trim();

  const [[user]] = await pool.query(
    'SELECT id, email, role, email_verified_at FROM users WHERE email = ? LIMIT 1',
    [email],
  );
  if (!user) throw new AppError(400, 'INVALID_CODE', 'Mã xác thực không đúng hoặc đã hết hạn');
  if (user.email_verified_at) throw new AppError(409, 'EMAIL_ALREADY_VERIFIED', 'Email này đã được xác thực, bạn có thể đăng nhập');

  const [[row]] = await pool.query(
    `SELECT id, code_hash, attempts, expires_at <= UTC_TIMESTAMP() AS expired FROM email_verification
      WHERE user_id = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1`,
    [user.id],
  );
  if (!row || row.expired) throw new AppError(400, 'INVALID_CODE', 'Mã xác thực không đúng hoặc đã hết hạn');

  if (row.attempts >= env.OTP_MAX_ATTEMPTS) {
    await pool.query('UPDATE email_verification SET consumed_at = UTC_TIMESTAMP() WHERE id = ? AND consumed_at IS NULL', [row.id]);
    throw new AppError(429, 'OTP_TOO_MANY_ATTEMPTS', 'Bạn đã nhập sai quá nhiều lần, vui lòng gửi lại mã mới');
  }

  if (hashCode(user.id, code) !== row.code_hash) {
    await pool.query('UPDATE email_verification SET attempts = attempts + 1 WHERE id = ? AND consumed_at IS NULL', [row.id]);
    throw new AppError(400, 'INVALID_CODE', 'Mã xác thực không đúng hoặc đã hết hạn');
  }

  // Đúng mã: tiêu thụ bằng UPDATE có điều kiện (chống dùng lại đồng thời)
  return withTransaction(async (conn) => {
    const [upd] = await conn.query(
      `UPDATE email_verification SET consumed_at = UTC_TIMESTAMP()
        WHERE id = ? AND consumed_at IS NULL AND attempts < ?`,
      [row.id, env.OTP_MAX_ATTEMPTS],
    );
    if (upd.affectedRows !== 1) throw new AppError(400, 'INVALID_CODE', 'Mã xác thực không đúng hoặc đã hết hạn');

    await conn.query('UPDATE users SET email_verified_at = UTC_TIMESTAMP() WHERE id = ? AND email_verified_at IS NULL', [user.id]);
    return { id: user.id, email: user.email, role: user.role };
  });
}
