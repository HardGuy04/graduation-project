-- BỎ PHẦN NẠP VÍ: bệnh nhân thanh toán hóa đơn trực tiếp qua VNPay hoặc tại quầy (tiền mặt).
-- Chạy bằng tài khoản quản trị (root), KHÔNG dùng clinic_app.
-- Cảnh báo: xoá vĩnh viễn bảng wallet + wallet_transaction và mọi số dư ví.
USE clinic;

-- 1. Hóa đơn đã trả bằng ví: đánh dấu lại thành thanh toán tại quầy (CASH) để không mất dấu vết.
UPDATE `invoice`
SET `payment_method` = 'CASH'
WHERE `payment_method` = 'WALLET';

-- 2. Sửa enum payment_method: bỏ 'WALLET', thêm 'VNPAY' (đã có từ migration 004).
ALTER TABLE `invoice`
  MODIFY `payment_method` enum('CASH','CARD','TRANSFER','VNPAY') DEFAULT NULL;

-- 3. Bỏ mục đích TOPUP trong payment_intent (chỉ còn thanh toán hóa đơn).
ALTER TABLE `payment_intent`
  MODIFY `purpose` enum('INVOICE') NOT NULL DEFAULT 'INVOICE';

-- 4. Xoá bảng ví (xoá bảng con trước vì có khoá ngoại).
DROP TABLE IF EXISTS `wallet_transaction`;
DROP TABLE IF EXISTS `wallet`;
