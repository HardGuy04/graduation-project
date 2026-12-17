-- Chạy bằng tài khoản quản trị (root), KHÔNG dùng clinic_app.
-- Xác thực email khi tự đăng ký bằng mã OTP 6 số gửi qua mail.
-- Chỉ thêm, không xóa/ghi đè dữ liệu.
USE clinic;

-- ── 1. Cột đánh dấu email đã xác thực ──────────────────────────────────────────
ALTER TABLE `users`
  ADD COLUMN `email_verified_at` datetime DEFAULT NULL AFTER `status`,
  ADD KEY `idx_users_email_verified` (`email_verified_at`);

-- Tài khoản đã tồn tại (seed, admin tạo, dữ liệu cũ) coi như đã xác thực:
-- chỉ tài khoản TỰ ĐĂNG KÝ mới phải qua OTP.
UPDATE `users` SET `email_verified_at` = `created_at` WHERE `email_verified_at` IS NULL;

-- ── 2. Bảng mã xác thực ───────────────────────────────────────────────────────
-- code_hash = HMAC-SHA256(JWT_SECRET, user_id + ':' + mã) → KHÔNG lưu mã dạng thô.
-- Mỗi lần gửi lại tạo một dòng mới; dòng cũ bị đánh dấu consumed_at.
CREATE TABLE IF NOT EXISTS `email_verification` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `code_hash` char(64) NOT NULL,
  `attempts` tinyint unsigned NOT NULL DEFAULT '0',
  `ip` varchar(45) DEFAULT NULL,
  `expires_at` datetime NOT NULL,
  `consumed_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_email_verification_user` (`user_id`, `consumed_at`, `expires_at`),
  KEY `idx_email_verification_ip` (`ip`, `created_at`),
  CONSTRAINT `fk_email_verification_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
