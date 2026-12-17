// env.js nạp dotenv và kiểm tra cấu hình trước khi bất kỳ module nào dùng tới
import env from './config/env.js';
import app from './app.js';
import pool from './config/db.js';
import { startReminderJob } from './services/notification.service.js';
import { startAutoCloseJob } from './services/appointment.service.js';
import { verifyMailer, mailEnabled } from './services/mail.service.js';

const server = app.listen(env.PORT, () => {
  console.log(`MediCare Hub API — http://localhost:${env.PORT}`);
  startReminderJob();
  startAutoCloseJob();
  // Kiểm tra cấu hình mail ngay khi khởi động (không chặn server nếu mạng lỗi)
  if (!mailEnabled) console.warn('[mail] Chưa cấu hình SMTP — sẽ không gửi được mail OTP.');
  else verifyMailer().then((r) => console.log(r.verified ? '[mail] SMTP OK' : '[mail] SMTP chưa kết nối được — kiểm tra SMTP_* trong .env'));
});

function shutdown() {
  server.close(() => {
    pool.end().finally(() => process.exit(0));
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
