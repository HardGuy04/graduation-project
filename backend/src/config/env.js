// Nạp và kiểm tra biến môi trường MỘT lần; mọi module khác đọc cấu hình từ đây.
import 'dotenv/config';

// Thiếu cấu hình bắt buộc thì dừng ngay lúc khởi động, tránh chạy với giá trị mặc định nguy hiểm
const REQUIRED = ['DB_USER', 'DB_PASSWORD', 'DB_NAME', 'JWT_SECRET'];
const missing = REQUIRED.filter((k) => !process.env[k]);
if (missing.length) {
  throw new Error(`Thiếu biến môi trường bắt buộc: ${missing.join(', ')} (xem .env.example)`);
}
if (process.env.JWT_SECRET.length < 32) {
  console.warn('[env] JWT_SECRET ngắn hơn 32 ký tự — nên dùng chuỗi ngẫu nhiên dài hơn.');
}

const offset = process.env.CLINIC_UTC_OFFSET || '+07:00';
const m = /^([+-])(\d{2}):(\d{2})$/.exec(offset);
if (!m) throw new Error('CLINIC_UTC_OFFSET phải có dạng +HH:MM, ví dụ +07:00');

const env = Object.freeze({
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: Number(process.env.PORT || 5000),

  DB_HOST: process.env.DB_HOST || 'localhost',
  DB_PORT: Number(process.env.DB_PORT || 3306),
  DB_USER: process.env.DB_USER,
  DB_PASSWORD: process.env.DB_PASSWORD,
  DB_NAME: process.env.DB_NAME,

  JWT_SECRET: process.env.JWT_SECRET,
  ACCESS_TOKEN_TTL: process.env.ACCESS_TOKEN_TTL || '15m',
  REFRESH_TOKEN_DAYS: Number(process.env.REFRESH_TOKEN_DAYS || 30),

  CORS_ORIGIN: (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',').map((s) => s.trim()).filter(Boolean),

  // Giờ làm việc trong doctor_schedule là giờ địa phương; Việt Nam không có giờ mùa hè nên offset cố định là đủ
  CLINIC_UTC_OFFSET: offset,
  CLINIC_OFFSET_MINUTES: (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])),

  // Bật nhắc lịch tự động (đặt REMINDER_ENABLED=false khi chạy test)
  REMINDER_ENABLED: process.env.REMINDER_ENABLED !== 'false',

  // Quá giờ hẹn bấy nhiêu phút mà lịch vẫn PENDING → tự hủy; CONFIRMED chưa check-in → tự đánh dấu NO_SHOW. 0 = tắt.
  APPT_AUTO_CLOSE_MINUTES: Math.max(0, Number(process.env.APPT_AUTO_CLOSE_MINUTES ?? 30) || 0),

  // Ảnh đại diện lưu trên đĩa (đường dẫn tính từ thư mục backend), phục vụ tại API_PUBLIC_URL/uploads/avatars/...
  UPLOAD_DIR: process.env.UPLOAD_DIR || 'uploads',
  API_PUBLIC_URL: (process.env.API_PUBLIC_URL || `http://localhost:${process.env.PORT || 5000}`).replace(/\/$/, ''),

  FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:5173',

  // ── Dịch vụ AI (Python/FastAPI) — luồng: FE -> BE (:5000) -> AI service ──
  // Hai module AI chạy SONG SONG trên hai cổng khác nhau:
  //   AI_RECOMMEND_URL -> RECOMMEND_SYSTEM  (:8000) — CDSS: /internal/predict-disease,
  //                                                    /internal/medicines-by-disease
  //   AI_CHATBOT_URL   -> AI_SERVICE_chatbot (:8001) — chatbot tư vấn: /internal/chatbot
  // Cả hai cùng dùng chung AI_INTERNAL_KEY để xác thực nội bộ.
  AI_RECOMMEND_URL: (process.env.AI_RECOMMEND_URL || 'http://localhost:8000').replace(/\/$/, ''),
  AI_CHATBOT_URL: (process.env.AI_CHATBOT_URL || 'http://localhost:8001').replace(/\/$/, ''),
  // Biến cũ (AI_SERVICE_URL) giữ lại để tương thích — trỏ tới RECOMMEND_SYSTEM.
  AI_SERVICE_URL: (process.env.AI_SERVICE_URL || process.env.AI_RECOMMEND_URL || 'http://localhost:8000').replace(/\/$/, ''),
  AI_INTERNAL_KEY: process.env.AI_INTERNAL_KEY || 'dev-internal-secret-key-change-in-prod',

  VNPAY_TMN_CODE: process.env.VNPAY_TMN_CODE || '',
  VNPAY_HASH_SECRET: process.env.VNPAY_HASH_SECRET || '',
  VNPAY_RETURN_URL: process.env.VNPAY_RETURN_URL || `http://localhost:${process.env.PORT || 5000}/api/payments/vnpay/return`,
  // Cổng thanh toán: sandbox (môi trường test) hoặc production (thật).
  VNPAY_PAY_URL: process.env.VNPAY_PAY_URL || 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
});

export default env;
