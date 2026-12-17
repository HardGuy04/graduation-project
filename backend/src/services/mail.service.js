// Gửi mail qua SMTP (nodemailer). Mã OTP không bao giờ được in ra console.
//
// Chọn provider bằng biến môi trường, không sửa code:
//   Resend : SMTP_HOST=smtp.resend.com   SMTP_PORT=587  SMTP_USER=resend      SMTP_PASS=<API key re_...>
//   Brevo  : SMTP_HOST=smtp-relay.brevo.com SMTP_PORT=587 SMTP_USER=<email>   SMTP_PASS=<SMTP key>
//   SendGrid: SMTP_HOST=smtp.sendgrid.net  SMTP_PORT=587  SMTP_USER=apikey    SMTP_PASS=<API key SG...>
import nodemailer from 'nodemailer';
import fs from 'node:fs/promises';
import path from 'node:path';
import env from '../config/env.js';

const enabled = Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);

// Miền email thử nghiệm (khớp tests/helpers.js và tests/cleanup.js): không phải người thật,
// nên không gửi mail để test suite chạy nhanh và không gửi thư rác.
const TEST_DOMAINS = ['@test.medicare.vn', '@example.com'];
const isTestAddress = (to) => TEST_DOMAINS.some((d) => String(to).toLowerCase().endsWith(d));

const transporter = enabled
  ? nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    })
  : null;

/** Gửi mail. Mã OTP không bao giờ được in ra console. */
export async function sendMail({ to, subject, text, html }) {
  // Địa chỉ thử nghiệm: không gửi thật, chỉ ghi vào file log riêng để test suite đọc được mã.
  // File này KHÔNG chứa mail của người dùng thật (chỉ ghi khi NODE_ENV != production và đúng miền test).
  if (isTestAddress(to)) {
    if (env.NODE_ENV !== 'production') {
      const line = JSON.stringify({ at: new Date().toISOString(), to, subject, text }) + '\n';
      await fs.appendFile(path.join(env.UPLOAD_DIR, 'dev-mail.log'), line, 'utf8').catch(() => {});
    }
    return { skipped: true };
  }

  if (!transporter) {
    // Không có SMTP: báo thiếu cấu hình nhưng KHÔNG in nội dung mail (chứa mã OTP).
    console.warn(`[mail] Chưa cấu hình SMTP nên không gửi được mail tới ${to}. Đặt SMTP_HOST/USER/PASS trong .env.`);
    return { dev: true };
  }
  return transporter.sendMail({ from: env.MAIL_FROM, to, subject, text, html });
}

/** Đọc mail của địa chỉ thử nghiệm (chỉ dùng cho kiểm thử). */
export async function readDevMailLog() {
  const file = path.join(env.UPLOAD_DIR, 'dev-mail.log');
  const raw = await fs.readFile(file, 'utf8').catch(() => '');
  return raw.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** Kiểm tra cấu hình SMTP lúc khởi động (không chặn server nếu mạng lỗi). */
export async function verifyMailer() {
  if (!transporter) return { enabled: false };
  try {
    await transporter.verify();
    return { enabled: true, verified: true };
  } catch (err) {
    console.warn(`[mail] Không kết nối được SMTP: ${err.message}`);
    return { enabled: true, verified: false };
  }
}

export const mailEnabled = enabled;
