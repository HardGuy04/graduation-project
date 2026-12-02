-- Chạy bằng tài khoản quản trị (root), KHÔNG dùng clinic_app.
-- Luồng hóa đơn mới: bác sĩ lập hóa đơn (PENDING) → Admin duyệt (APPROVED) → bệnh nhân thấy & thanh toán.
-- Chỉ thêm, không xóa/ghi đè dữ liệu.
USE clinic;

-- ── 1. Bảng giá dịch vụ để bác sĩ chọn nhanh khoản mục hóa đơn ──────────────
CREATE TABLE IF NOT EXISTS `service_fee` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(255) NOT NULL,
  `price` decimal(12,2) NOT NULL DEFAULT '0.00',
  `category` varchar(100) DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_service_fee_name` (`name`),
  CONSTRAINT `ck_service_fee_price` CHECK ((`price` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ── 2. Hóa đơn: thêm vòng duyệt của Admin ─────────────────────────────────
-- status: PENDING (bác sĩ vừa lập) → APPROVED (admin duyệt) → REJECTED (admin từ chối, bác sĩ sửa rồi gửi lại)
-- payment_status chỉ quan tâm thanh toán (UNPAID/PAID/REFUNDED) — tách khỏi vòng duyệt.
ALTER TABLE `invoice`
  ADD COLUMN `status` enum('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'APPROVED' AFTER `appointment_id`,
  ADD COLUMN `approved_by` bigint unsigned DEFAULT NULL AFTER `payment_status`,
  ADD COLUMN `approved_at` datetime DEFAULT NULL AFTER `approved_by`,
  ADD COLUMN `rejected_reason` varchar(255) DEFAULT NULL AFTER `approved_at`,
  ADD COLUMN `submitted_by` bigint unsigned DEFAULT NULL AFTER `rejected_reason`,
  ADD COLUMN `submitted_at` datetime DEFAULT NULL AFTER `submitted_by`,
  ADD KEY `idx_invoice_status` (`status`, `created_at`),
  ADD KEY `idx_invoice_approved_by` (`approved_by`),
  ADD CONSTRAINT `fk_invoice_approved_by` FOREIGN KEY (`approved_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  ADD CONSTRAINT `fk_invoice_submitted_by` FOREIGN KEY (`submitted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

-- Hóa đơn cũ đã tồn tại (đã lập tay qua /admin/invoices) coi như đã duyệt để không mất dữ liệu.
UPDATE `invoice` SET `status` = 'APPROVED' WHERE `status` = 'PENDING';

-- ── 3. Dữ liệu mẫu bảng giá ────────────────────────────────────────────────
INSERT INTO `service_fee` (`name`, `price`, `category`) VALUES
  ('Phí khám tổng quát', 150000.00, 'Khám bệnh'),
  ('Phí khám chuyên khoa', 200000.00, 'Khám bệnh'),
  ('Khám theo dõi bệnh mạn', 120000.00, 'Khám bệnh'),
  ('Xét nghiệm máu tổng quát', 80000.00, 'Xét nghiệm'),
  ('Xét nghiệm nước tiểu', 50000.00, 'Xét nghiệm'),
  ('Xét nghiệm sinh học máu', 120000.00, 'Xét nghiệm'),
  ('Chụp X-quang', 180000.00, 'Chẩn đoán hình ảnh'),
  ('Siêu âm', 200000.00, 'Chẩn đoán hình ảnh'),
  ('Điện tim', 120000.00, 'Chẩn đoán hình ảnh'),
  ('Tiêm thuốc tại phòng khám', 30000.00, 'Thủ thuật'),
  ('Thay băng vết thương', 40000.00, 'Thủ thuật'),
  ('Đặt thuốc theo đơn', 10000.00, 'Thủ thuật'),
  ('Cấp phép nghỉ bệnh', 20000.00, 'Giấy tờ')
ON DUPLICATE KEY UPDATE `price` = VALUES(`price`), `category` = VALUES(`category`);
