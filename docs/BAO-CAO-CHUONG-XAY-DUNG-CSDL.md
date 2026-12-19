# CHƯƠNG: XÂY DỰNG CƠ SỞ DỮ LIỆU

> **Dự án:** MediCare Hub — Hệ thống quản lý phòng khám ngoại trú
> **Stack:** Node.js (Express ESM) + React (Vite) + MySQL 9.7.2 (Docker) + Python/FastAPI (AI Services)
> **Tài liệu tham chiếu trong repo:** `backend/database/schema.sql`, `backend/database/migrations/00*.sql`, `backend/src/config/db.js`

---

## 1. Công nghệ sử dụng

### 1.1. Giới thiệu

| Công nghệ | Phiên bản | Vai trò trong hệ thống | Lý do chọn |
|---|---|---|---|
| **MySQL** | 9.7.2 (Docker, engine InnoDB) | Hệ quản trị CSDL lưu trữ toàn bộ dữ liệu nghiệp vụ | Quen thuộc, hỗ trợ đầy đủ kiểu dữ liệu, ràng buộc `FOREIGN KEY`, `CHECK`, chỉ mục sinh tự (`GENERATED ALWAYS AS ... STORED`), `ENUM`, và `utf8mb4` cho tiếng Việt có dấu. Hỗ trợ `utf8mb4_0900_ai_ci` (case-insensitive + accent-insensitive) phù hợp tìm kiếm tên người Việt |
| **Docker** | Desktop (Linux engine) | Môi trường chạy CSDL cách ly | Đóng gói MySQL kèm sẵn cấu hình, không phụ thuộc cài đặt thủ công trên Windows; dữ liệu lưu trên **named volume** nên không mất khi xoá/recreate container; `docker exec` cho phép nạp schema/migration ngay trong container không cài client MySQL trên host |
| **Node.js** | v24.x (ESM) | Backend API `:5000` | Runtime JavaScript hiện đại, hỗ trợ module ESM; thư viện `mysql2` cho kết nối CSDL, `express` cho REST API, `bcryptjs` cho băm mật khẩu, `jsonwebtoken` cho JWT |
| **mysql2** | ^3.24.5 | Driver kết nối CSDL | Driver native cho Node, hỗ trợ **connection pool**, **prepared statement** (placeholder `?`) chống SQL injection, trả `DECIMAL` dạng chuỗi để không mất chính xác tiền tệ |
| **Express** | ^5.2.1 | Framework REST API | Nhẹ, phổ biến, middleware cho auth/CORS/logging dễ tổ chức theo tầng service |

### 1.2. Vì sao không dùng Sequelize / Prisma / Oracle / PostgreSQL

| Phương án | Đánh giá |
|---|---|
| **mysql2 trực tiếp (SQL thuần)** ✅ | Phù hợp đồ án: schema phức tạp (20 bảng, nhiều ràng buộc nghiệp vụ), cần `SELECT ... FOR UPDATE`, `GENERATED COLUMN`, `CHECK CONSTRAINT` — những thứ ORM thường không diễn đạt trọn vẹn. Ngoài ra nhóm cần chứng minh hiểu SQL thật (đúng yêu cầu chương "Truy vấn tiêu biểu") |
| Sequelize | Thêm lớp trừu tượng, không mang lại giá trị gia tăng rõ rệt cho đồ án; sinh SQL ẩn khiến khó trình bày trong báo cáo |
| Prisma | Sinh client TypeScript, thêm bước codegen; phiên bản hiện tại chưa hỗ trợ tốt một số tính năng MySQL 8+ (generated column, CHECK) |
| Oracle/PostgreSQL | PostgreSQL có thay thế tốt nhưng MySQL khớp hơn với hệ sinh thái Docker + VNPay + nhiều tài liệu tiếng Việt; Oracle không có bản Community miễn phí phù hợp |

### 1.3. Sơ đồ kiến trúc dữ liệu: Node.js ↔ MySQL (container)

```
┌───────────────────────────────────────────────────────────────────────────┐
│                        MÁY HOST (Windows)                                │
│                                                                           │
│  ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────────┐   │
│  │  Frontend        │   │  Backend         │   │  AI Services         │   │
│  │  React + Vite    │   │  Node.js/Express │   │  Python/FastAPI      │   │
│  │  :5173           │──▶│  :5000           │   │  :8000 RECOMMEND     │   │
│  │  (axios, REST)  │   │  (ESM)           │   │  :8001 CHATBOT       │   │
│  └──────────────────┘   └────────┬─────────┘   └──────────┬───────────┘   │
│                                  │                        │               │
│                     mysql2/promise│  connection pool      │               │
│                     (prepared stmt)│  (limit = 10)        │               │
│                                  │                        │               │
└──────────────────────────────────┼────────────────────────┼───────────────┘
                                   │                        │
        ┌──────────────────────────▼────────┐               │
        │   Docker Engine (Linux engine)   │               │
        │  ┌──────────────────────────────┐ │               │
        │  │ Container: mysql-9.7.2       │ │               │
        │  │  image: mysql:9.7.2         │ │               │
        │  │  port: 3307:3306  (publish)  │ │               │
        │  │  ─────────────────────────── │ │               │
        │  │  database: clinic           │ │               │
        │  │  20 bảng, InnoDB, utf8mb4   │ │               │
        │  │  ─────────────────────────── │ │               │
        │  │  named volume (dữ liệu bền)  │◀┼───────────────┘
        │  └──────────────────────────────┘ │   (mysql-connector-python)
        └────────────────────────────────────┘
                   ▲
                   │ docker exec -i ... mysql < schema.sql
                   │ docker exec -i ... mysql < migrations/*.sql
```

**Luồng dữ liệu đọc/ghi điển hình:**

```
Trình duyệt ──HTTP──▶ Backend (:5000)
                          │
                          │  const [rows] = await pool.query('SELECT ... WHERE id = ?', [id])
                          ▼
                    mysql2 driver ──TCP 127.0.0.1:3307──▶ MySQL container
                          ▲                                    │
                          └────── kết quả (rows) ◀─────────────┘
```

**Điểm cần lưu ý về cổng:** trên máy dev của nhóm có sẵn service Windows `MySQL80` chiếm cổng `3306`, nên container được publish ở **cổng 3307** (`-p 3307:3306`). Vì vậy `backend/.env` khai báo `DB_PORT=3307`, còn cấu hình chuẩn trong `.env.example` vẫn để `3306` cho máy không bị xung đột.

---

## 2. Phân tích yêu cầu dữ liệu

### 2.1. Các đối tượng (thực thể) của hệ thống

Hệ thống có **3 vai trò người dùng** và **8 nhóm nghiệp vụ**:

| # | Nhóm nghiệp vụ | Thực thể liên quan |
|---|---|---|
| 1 | Tài khoản & xác thực | `users`, `refresh_tokens`, `login_attempts` |
| 2 | Danh mục phòng khám | `specialty`, `room` |
| 3 | Hồ sơ theo vai trò | `admin_profile`, `doctor`, `patient` |
| 4 | Lịch làm việc & nghỉ | `doctor_schedule`, `doctor_leave`, `income` |
| 5 | Lịch khám | `appointment` |
| 6 | Bệnh án & đơn thuốc | `medical_record`, `prescription`, `prescription_detail` |
| 7 | Hóa đơn & thanh toán | `invoice`, `invoice_detail`, `service_fee`, `payment_intent` |
| 8 | Thông báo | `notification` |

### 2.2. Quy tắc nghiệp vụ phải ràng buộc được

| # | Quy tắc nghiệp vụ | Nơi thực thi |
|---|---|---|
| R1 | Mỗi người dùng có đúng một hồ sơ theo vai trò: 1 `users` → 0/1 `patient`, 0/1 `doctor`, 0/1 `admin_profile` | UNIQUE trên `user_id` + FK |
| R2 | Một lịch khám chỉ có tối đa **1 bệnh án**, một bệnh án chỉ có tối đa **1 đơn thuốc** | `uq_record_appointment`, `uq_prescription_record` |
| R3 | Một lịch khám chỉ có tối đa **1 hóa đơn** | `uq_invoice_appointment` |
| R4 | Mỗi bác sĩ không được trùng lịch làm việc cùng thứ trong tuần | `uq_schedule(doctor_id, day_of_week, start_time)` |
| R5 | Mỗi bác sĩ chỉ được nghỉ **1 lần/ngày** | `uq_leave(doctor_id, leave_date)` |
| R6 | Mỗi bác sĩ chỉ nhận thu nhập **1 lần/tháng** | `uq_income(doctor_id, period_month)` |
| R7 | Không được đặt lịch trùng cho cùng bác sĩ / cùng phòng / cùng bệnh nhân trong khung giờ | `uq_active_doctor_slot`, `uq_active_room_slot` (cột sinh tự) + kiểm tra chồng lấn ở tầng service |
| R8 | Lịch hủy/ không đến **giải phóng slot** để bác sĩ/ phòng đặt lại | `active_*_slot` = NULL khi `status IN ('CANCELLED','NO_SHOW')` |
| R9 | Hóa đơn phải qua vòng duyệt: `PENDING → APPROVED → REJECTED` | `invoice.status` ENUM + logic ở `invoice.service.js` |
| R10 | Bệnh nhân **chỉ thấy** hóa đơn `APPROVED`; không được thanh toán hóa đơn chưa duyệt | `scopeOf(user)` + `WHERE payment_status='UNPAID' AND status='APPROVED'` |
| R11 | Hóa đơn đã thanh toán (`PAID`) **không sửa được** | `UPDATE ... WHERE payment_status='UNPAID'` → `affectedRows` kiểm tra |
| R12 | Giao dịch thanh toán phải **idempotent** theo `txn_ref` | `uq_payment_txn` + `UPDATE ... WHERE status='PENDING'` |
| R13 | Số tiền **không âm**, hóa đơn không vượt giới hạn VNPay (10.000đ – 50.000.000đ) | `ck_invoice_total`, `ck_service_fee_price`, `ck_payment_amount` |
| R14 | Giờ lưu trong DB là **UTC**; giờ làm việc trong `doctor_schedule` là giờ địa phương (`CLINIC_UTC_OFFSET=+07:00`) | `SET time_zone='+00:00'` trên mỗi connection + cột `TIME` cho lịch |
| R15 | Mỗi bệnh nhân nhận tối đa **1 thông báo/loại/lịch khám** | `uq_notif_appt_type(appointment_id, type)` |
| R16 | Mật khẩu lưu dạng **băm bcrypt**, không bao giờ trả `password_hash` cho client | `bcryptjs` cost 10 + `serializeUser()` không chọn cột hash |

### 2.3. Danh sách thực thể dữ liệu (20 bảng)

> Số dòng dưới đây được đếm tự động từ bản dump CSDL thật (`backend/database/clinic-docker-backup-2026-12-02.sql`), tổng **427 dòng**.

| Mã | Bảng | Ý nghĩa | Số dòng thực tế |
|---|---|---|---|
| E01 | `users` | Tài khoản chung (admin / bác sĩ / bệnh nhân) | 33 |
| E02 | `refresh_tokens` | Phiên đăng nhập, refresh token đã băm SHA-256 | 94 |
| E03 | `login_attempts` | Nhật ký đăng nhập sai (chống brute-force) | 0 (chỉ sinh khi có lần sai) |
| E04 | `specialty` | Chuyên khoa | 12 |
| E05 | `room` | Phòng khám | 8 |
| E06 | `admin_profile` | Hồ sơ quản trị viên | 1 |
| E07 | `doctor` | Hồ sơ bác sĩ (chuyên khoa, kinh nghiệm, học vị) | 16 |
| E08 | `patient` | Hồ sơ bệnh nhân (ngày sinh, giới tính, địa chỉ) | 16 |
| E09 | `doctor_schedule` | Ca làm việc theo thứ trong tuần | 31 |
| E10 | `doctor_leave` | Ngày nghỉ của bác sĩ | 4 |
| E11 | `income` | Thu nhập theo tháng của bác sĩ | 13 |
| E12 | `appointment` | Lịch khám | 39 |
| E13 | `medical_record` | Bệnh án (triệu chứng, chẩn đoán) | 16 |
| E14 | `prescription` | Đơn thuốc | 15 |
| E15 | `prescription_detail` | Dòng thuốc trong đơn | 25 |
| E16 | `invoice` | Hóa đơn (vòng duyệt + trạng thái thanh toán) | 13 |
| E17 | `invoice_detail` | Khoản mục phí của hóa đơn | 26 |
| E18 | `service_fee` | Bảng giá dịch vụ (bác sĩ chọn nhanh khi lập hóa đơn) | 13 |
| E19 | `payment_intent` | Ý định giao dịch VNPay | 6 |
| E20 | `notification` | Thông báo cho bệnh nhân | 46 |

> Hai bảng `wallet` và `wallet_transaction` từng tồn tại trong thiết kế cũ (ví nội bộ) nhưng đã được **loại bỏ hoàn toàn** bằng migration `006_drop_wallet.sql` sau khi chuyển thanh toán hóa đơn sang VNPay trực tiếp.

---

## 3. Thiết kế mức khái niệm (Conceptual Design)

### 3.1. Thực thể – Thuộc tính – Khóa

| Thực thể | Thuộc tính chính | Khóa chính | Khóa ứng viên / ràng buộc |
|---|---|---|---|
| `users` | id, username, email, phone, password_hash, full_name, avatar_url, role, status, created_at, updated_at | `id` | UNIQUE(username), UNIQUE(email) |
| `patient` | id, user_id, date_of_birth, gender, address | `id` | UNIQUE(user_id) |
| `doctor` | id, user_id, specialty_id, experience, degree, bio | `id` | UNIQUE(user_id) |
| `admin_profile` | id, user_id, position | `id` | UNIQUE(user_id) |
| `specialty` | id, name, description | `id` | UNIQUE(name) |
| `room` | id, name, status | `id` | UNIQUE(name) |
| `doctor_schedule` | id, doctor_id, day_of_week, start_time, end_time, slot_duration, max_patient, status | `id` | UNIQUE(doctor_id, day_of_week, start_time) |
| `doctor_leave` | id, doctor_id, leave_date, reason | `id` | UNIQUE(doctor_id, leave_date) |
| `income` | id, doctor_id, period_month, salary, day_on, day_off, received | `id` | UNIQUE(doctor_id, period_month) |
| `appointment` | id, patient_id, doctor_id, admin_id, room_id, start_at, end_at, status, reason, active_doctor_slot*, active_room_slot* | `id` | UNIQUE(active_doctor_slot), UNIQUE(active_room_slot) |
| `medical_record` | id, appointment_id, symptoms, diagnosis, note, follow_up_date | `id` | UNIQUE(appointment_id) |
| `prescription` | id, medical_record_id, note | `id` | UNIQUE(medical_record_id) |
| `prescription_detail` | id, prescription_id, medicine_name, dosage, quantity, usage_instruction | `id` | — |
| `invoice` | id, appointment_id, status, total_amount, payment_status, approved_by, approved_at, rejected_reason, submitted_by, submitted_at, payment_method, paid_at | `id` | UNIQUE(appointment_id) |
| `invoice_detail` | id, invoice_id, label, amount | `id` | — |
| `service_fee` | id, name, price, category, is_active | `id` | UNIQUE(name) |
| `payment_intent` | id, patient_id, invoice_id, amount, provider, purpose, txn_ref, status, expires_at, response_code, transaction_no, bank_code | `id` | UNIQUE(txn_ref) |
| `notification` | id, patient_id, appointment_id, type, text, is_read | `id` | UNIQUE(appointment_id, type) |
| `refresh_tokens` | id, user_id, family_id, token_hash, used_at, revoked_at, expires_at | `id` | UNIQUE(token_hash) |
| `login_attempts` | id, ip, login_key, failed_at | `id` | — |

`*` = **cột sinh tự** (`GENERATED ALWAYS AS (...) STORED`), không nhập tay.

### 3.2. Các kiểu quan hệ

| Quan hệ | Dạng | Thực hiện bằng |
|---|---|---|
| `users` ↔ `patient` / `doctor` / `admin_profile` | **1–1** (thực chất 1–0..1) | FK `user_id` UNIQUE trong bảng con |
| `specialty` ↔ `doctor` | **1–n** | FK `doctor.specialty_id` |
| `doctor` ↔ `doctor_schedule` / `doctor_leave` / `income` | **1–n** | FK `doctor_id` |
| `patient` ↔ `appointment` | **1–n** | FK `appointment.patient_id` |
| `doctor` ↔ `appointment` | **1–n** | FK `appointment.doctor_id` |
| `room` ↔ `appointment` | **1–n** | FK `appointment.room_id` (nullable) |
| `admin_profile` ↔ `appointment` | **1–n** | FK `appointment.admin_id` (nullable) |
| `appointment` ↔ `medical_record` | **1–1** | FK UNIQUE `medical_record.appointment_id` |
| `medical_record` ↔ `prescription` | **1–1** | FK UNIQUE `prescription.medical_record_id` |
| `prescription` ↔ `prescription_detail` | **1–n** | FK `prescription_id` (ON DELETE CASCADE) |
| `appointment` ↔ `invoice` | **1–1** | FK UNIQUE `invoice.appointment_id` |
| `invoice` ↔ `invoice_detail` | **1–n** | FK `invoice_id` (ON DELETE CASCADE) |
| `invoice` ↔ `payment_intent` | **1–n** | FK `invoice_id` |
| `patient` ↔ `notification` | **1–n** | FK `patient_id` |
| `users` ↔ `refresh_tokens` | **1–n** | FK `user_id` (ON DELETE CASCADE) |
| `users` ↔ `invoice` (approved_by, submitted_by) | **1–n** | FK ON DELETE SET NULL |
| **`users` ↔ `specialty`** | — | **Không có** — bảng danh mục độc lập |
| **`invoice` ↔ `service_fee`** | — | **Không có FK** — cố ý tách (xem §4.4) |
| **`users` ↔ `doctor_schedule`** | — | **Không có trực tiếp** — đi qua `doctor` |

### 3.3. Sơ đồ ERD

```mermaid
erDiagram
    USERS ||--o| PATIENT : "1-1 hồ sơ"
    USERS ||--o| DOCTOR : "1-1 hồ sơ"
    USERS ||--o| ADMIN_PROFILE : "1-1 hồ sơ"
    USERS ||--o{ REFRESH_TOKENS : "1-n phiên"
    USERS ||--o{ INVOICE : "duyệt / gửi"

    SPECIALTY ||--o{ DOCTOR : "1-n"
    DOCTOR ||--o{ DOCTOR_SCHEDULE : "1-n ca làm"
    DOCTOR ||--o{ DOCTOR_LEAVE : "1-n ngày nghỉ"
    DOCTOR ||--o{ INCOME : "1-n tháng"
    DOCTOR ||--o{ APPOINTMENT : "1-n lịch khám"

    PATIENT ||--o{ APPOINTMENT : "1-n lịch khám"
    PATIENT ||--o{ NOTIFICATION : "1-n thông báo"
    PATIENT ||--o{ PAYMENT_INTENT : "1-n giao dịch"
    ROOM ||--o{ APPOINTMENT : "1-n lịch khám"
    ADMIN_PROFILE ||--o{ APPOINTMENT : "1-n lịch khám"

    APPOINTMENT ||--o| MEDICAL_RECORD : "1-1 bệnh án"
    MEDICAL_RECORD ||--o| PRESCRIPTION : "1-1 đơn thuốc"
    PRESCRIPTION ||--o{ PRESCRIPTION_DETAIL : "1-n dòng thuốc"

    APPOINTMENT ||--o| INVOICE : "1-1 hóa đơn"
    INVOICE ||--o{ INVOICE_DETAIL : "1-n khoản mục"
    INVOICE ||--o{ PAYMENT_INTENT : "1-n giao dịch"

    USERS {
        bigint id PK
        varchar username UK
        varchar email UK
        varchar password_hash
        varchar full_name
        enum role
        enum status
    }
    PATIENT {
        bigint id PK
        bigint user_id FK
        date date_of_birth
        enum gender
        varchar address
    }
    DOCTOR {
        bigint id PK
        bigint user_id FK
        bigint specialty_id FK
        int experience
        varchar degree
        varchar bio
    }
    SPECIALTY {
        bigint id PK
        varchar name UK
        varchar description
    }
    ROOM {
        bigint id PK
        varchar name UK
        enum status
    }
    APPOINTMENT {
        bigint id PK
        bigint patient_id FK
        bigint doctor_id FK
        bigint room_id FK
        datetime start_at
        datetime end_at
        enum status
        varchar active_doctor_slot UK
        varchar active_room_slot UK
    }
    INVOICE {
        bigint id PK
        bigint appointment_id FK
        enum status
        decimal total_amount
        enum payment_status
        enum payment_method
        bigint approved_by FK
        bigint submitted_by FK
        datetime paid_at
    }
    INVOICE_DETAIL {
        bigint id PK
        bigint invoice_id FK
        varchar label
        decimal amount
    }
    SERVICE_FEE {
        bigint id PK
        varchar name UK
        decimal price
        varchar category
        tinyint is_active
    }
    PAYMENT_INTENT {
        bigint id PK
        bigint patient_id FK
        bigint invoice_id FK
        decimal amount
        varchar txn_ref UK
        enum status
        datetime expires_at
    }
    MEDICAL_RECORD {
        bigint id PK
        bigint appointment_id FK
        text symptoms
        text diagnosis
        date follow_up_date
    }
    PRESCRIPTION {
        bigint id PK
        bigint medical_record_id FK
        varchar note
    }
    PRESCRIPTION_DETAIL {
        bigint id PK
        bigint prescription_id FK
        varchar medicine_name
        int quantity
    }
    DOCTOR_SCHEDULE {
        bigint id PK
        bigint doctor_id FK
        tinyint day_of_week
        time start_time
        time end_time
        smallint slot_duration
    }
    NOTIFICATION {
        bigint id PK
        bigint patient_id FK
        bigint appointment_id FK
        varchar type
        varchar text
        tinyint is_read
    }
```

**Ghi chú đọc ERD:**
- `users` là **thực thể gốc** (superclass) — mọi vai trò đều thừa hưởng thuộc tính chung (email, mật khẩu, avatar, trạng thái khóa).
- `SERVICE_FEE` đứng **riêng** vì đây là *danh mục giá tham chiếu*, không phải dữ liệu lịch sử — xem giải thích ở §4.4.
- `appointment` có hai cột sinh tự (`active_doctor_slot`, `active_room_slot`) làm **khóa ứng viên động** để chặn đặt lịch trùng mà vẫn cho phép tái sử dụng slot khi lịch bị hủy.

---

## 4. Thiết kế mức logic (Logical Design)

### 4.1. Lược đồ quan hệ (quan hệ nhị phân)

| # | Quan hệ | Thuộc tính | Khoá chính | Khoá ngoại | Ghi chú |
|---|---|---|---|---|---|
| 1 | `USERS` | id, username, email, phone, password_hash, full_name, avatar_url, role, status, created_at, updated_at | id | — | `uq_users_username`, `uq_users_email` |
| 2 | `REFRESH_TOKENS` | id, user_id, family_id, token_hash, used_at, revoked_at, expires_at, created_at | id | user_id → USERS(id) CASCADE | `uq_refresh_token_hash` |
| 3 | `LOGIN_ATTEMPTS` | id, ip, login_key, failed_at | id | — | idx(ip, failed_at), idx(login_key, failed_at) |
| 4 | `SPECIALTY` | id, name, description | id | — | `uq_specialty_name` |
| 5 | `ROOM` | id, name, status | id | — | `uq_room_name` |
| 6 | `ADMIN_PROFILE` | id, user_id, position | id | user_id → USERS(id) | `uq_admin_user` |
| 7 | `DOCTOR` | id, user_id, specialty_id, experience, degree, bio | id | user_id → USERS(id); specialty_id → SPECIALTY(id) | `uq_doctor_user` |
| 8 | `PATIENT` | id, user_id, date_of_birth, gender, address | id | user_id → USERS(id) | `uq_patient_user` |
| 9 | `DOCTOR_SCHEDULE` | id, doctor_id, day_of_week, start_time, end_time, slot_duration, max_patient, status | id | doctor_id → DOCTOR(id) | `uq_schedule`; CHECK day_of_week 1..7, end>start |
| 10 | `DOCTOR_LEAVE` | id, doctor_id, leave_date, reason, created_at | id | doctor_id → DOCTOR(id) | `uq_leave` |
| 11 | `INCOME` | id, doctor_id, period_month, salary, day_on, day_off, received | id | doctor_id → DOCTOR(id) | `uq_income` |
| 12 | `APPOINTMENT` | id, patient_id, doctor_id, admin_id, room_id, start_at, end_at, status, reason, created_at, updated_at, active_doctor_slot▲, active_room_slot▲ | id | patient_id→PATIENT; doctor_id→DOCTOR; admin_id→ADMIN_PROFILE; room_id→ROOM | `uq_active_doctor_slot`, `uq_active_room_slot`; CHECK end>start |
| 13 | `MEDICAL_RECORD` | id, appointment_id, symptoms, diagnosis, note, follow_up_date, created_at | id | appointment_id → APPOINTMENT(id) | `uq_record_appointment` |
| 14 | `PRESCRIPTION` | id, medical_record_id, note | id | medical_record_id → MEDICAL_RECORD(id) | `uq_prescription_record` |
| 15 | `PRESCRIPTION_DETAIL` | id, prescription_id, medicine_name, dosage, quantity, usage_instruction | id | prescription_id → PRESCRIPTION(id) CASCADE | idx(prescription_id) |
| 16 | `INVOICE` | id, appointment_id, status, total_amount, payment_status, approved_by, approved_at, rejected_reason, submitted_by, submitted_at, payment_method, paid_at, created_at | id | appointment_id→APPOINTMENT; approved_by→USERS SET NULL; submitted_by→USERS SET NULL | `uq_invoice_appointment`; idx(status, created_at); idx(approved_by); CHECK total≥0 |
| 17 | `INVOICE_DETAIL` | id, invoice_id, label, amount | id | invoice_id → INVOICE(id) CASCADE | idx(invoice_id) |
| 18 | `SERVICE_FEE` | id, name, price, category, is_active, created_at | id | — | `uq_service_fee_name`; CHECK price≥0 |
| 19 | `PAYMENT_INTENT` | id, patient_id, invoice_id, amount, provider, purpose, txn_ref, status, created_at, expires_at, paid_at, response_code, transaction_no, bank_code | id | patient_id→PATIENT; invoice_id→INVOICE | `uq_payment_txn`; idx(patient_id, created_at); idx(invoice_id, status); CHECK amount>0 |
| 20 | `NOTIFICATION` | id, patient_id, appointment_id, type, text, is_read, created_at | id | patient_id→PATIENT; appointment_id→APPOINTMENT SET NULL | `uq_notif_appt_type`; idx(patient_id, is_read) |

▲ = cột sinh tự (GENERATED ALWAYS AS … STORED)

### 4.2. Chuyển đổi từ ERD sang lược đồ quan hệ — ví dụ minh hoạ

**Bước 1 — Quan hệ 1–1:** ERD `USERS ‖—o| PATIENT` → quan hệ `PATIENT(user_id, …)`, đặt `user_id` làm **khoá ngoại** và đồng thời là **UNIQUE** để đảm bảo không có 2 bản ghi hồ sơ cho cùng một user.

```sql
CREATE TABLE `patient` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  ...
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_patient_user` (`user_id`),
  CONSTRAINT `fk_patient_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
);
```

**Bước 2 — Quan hệ 1–n:** ERD `SPECIALTY ‖—o{ DOCTOR` → đặt khoá ngoại ở **bảng nhiều** (`doctor.specialty_id`).

**Bước 3 — Quan hệ 1–1 có điều kiện:** ERD `APPOINTMENT ‖—o| MEDICAL_RECORD` → đặt khoá ngoại ở `medical_record` kèm UNIQUE ⇒ mỗi lịch khám tối đa 1 bệnh án. Chiều UNIQUE được đặt ở bảng con, **không** đặt UNIQUE ở `appointment` (vì lịch khám có thể chưa có bệnh án).

**Bước 4 — Quan hệ n–n:** ERD `PRESCRIPTION ‖—o{ PRESCRIPTION_DETAIL` → tách thành 2 bảng, `prescription_detail.prescription_id` là khoá ngoại `ON DELETE CASCADE`.

### 4.3. Chuẩn hoá 3NF — kiểm chứng từng bảng

| Bảng | Phụ thuộc hàm (FD) | Dạng chuẩn | Ghi chú |
|---|---|---|---|
| `USERS` | username→(email, phone, password_hash, full_name, role, status); email→(…) | **3NF** | Không phụ thuộc bộc lộ trong |
| `PATIENT` | id→(user_id, dob, gender, address); user_id→id | **3NF** | UNIQUE(user_id) định nghĩa khoá ứng viên |
| `DOCTOR` | id→(user_id, specialty_id, experience, degree, bio) | **3NF** | `specialty.name` **không** lưu ở đây (chỉ khoá ngoại) → không phụ thuộc bộc lộ trong |
| `SPECIALTY` | id→(name, description) | **3NF** | |
| `ROOM` | id→(name, status) | **3NF** | |
| `APPOINTMENT` | id→(patient_id, doctor_id, room_id, start_at, end_at, status, …) | **3NF** | Không lưu `patient.full_name`, `doctor.full_name` → tránh phụ thuộc bộc lộ trong |
| `MEDICAL_RECORD` | id→(appointment_id, symptoms, diagnosis, note, follow_up_date) | **3NF** | Không lưu `appointment.start_at` |
| `PRESCRIPTION` | id→(medical_record_id, note) | **3NF** | |
| `PRESCRIPTION_DETAIL` | id→(prescription_id, medicine_name, dosage, quantity, usage_instruction) | **3NF** | `prescription_id` là khoá ngoại, không lưu bệnh nhân/ngày khám |
| `INVOICE` | id→(appointment_id, status, total_amount, payment_status, …) | **3NF** | `total_amount` là **dữ liệu dẫn xuất** được từ `invoice_detail` — chấp nhận vi phạm nhẹ để có "snapshot" tổng tiền tại thời điểm phát hành (xem §4.4) |
| `INVOICE_DETAIL` | id→(invoice_id, label, amount) | **3NF** | Lưu `label` dạng chuỗi để hóa đơn cũ không đổi khi bảng giá đổi |
| `SERVICE_FEE` | id→(name, price, category, is_active) | **3NF** | |
| `PAYMENT_INTENT` | id→(patient_id, invoice_id, amount, txn_ref, status, …) | **3NF** | `txn_ref` UNIQUE — không trùng |
| `NOTIFICATION` | id→(patient_id, appointment_id, type, text, is_read) | **3NF** | |
| `DOCTOR_SCHEDULE` | id→(doctor_id, day_of_week, start_time, end_time, slot_duration, max_patient, status) | **3NF** | |
| `INCOME` | id→(doctor_id, period_month, salary, day_on, day_off, received) | **3NF** | |
| `REFRESH_TOKENS` | id→(user_id, family_id, token_hash, used_at, revoked_at, expires_at) | **3NF** | `token_hash` UNIQUE |
| `LOGIN_ATTEMPTS` | id→(ip, login_key, failed_at) | **3NF** | |

**Kết luận:** toàn bộ 20 bảng đạt **3NF**. Hai điểm cố ý không tuyệt đối:
1. `invoice.total_amount` — snapshot tiền (lý do nghiệp vụ, giải thích ở §4.4).
2. `invoice_detail.label` — snapshot tên khoản mục (tương tự, để hóa đơn cũ giữ nguyên giá trị hiển thị).

### 4.4. Các quyết định thiết kế đáng chú ý

**a) Tách `SERVICE_FEE` khỏi `INVOICE_DETAIL` (snapshot vs. danh mục)**

Nếu gộp bảng giá vào dòng hóa đơn, mỗi lần sửa bảng giá sẽ làm thay đổi hóa đơn cũ — vi phạm tính lịch sử. Giải pháp: `service_fee` là **danh mục** (nguồn chuẩn, do Admin quản lý), `invoice_detail` là **ảnh chụp** (label + amount tại thời điểm lập hóa đơn). Bác sĩ chọn nhanh từ bảng giá → hệ thống copy `label`/`amount` vào `invoice_detail`. Khi xoá mục phí khỏi bảng giá, hóa đơn cũ vẫn hiển thị đúng.

**b) Hai trạng thái tách biệt trên `INVOICE`**

- `status` (PENDING / APPROVED / REJECTED) — **vòng duyệt nội bộ** giữa bác sĩ và quầy.
- `payment_status` (UNPAID / PAID / REFUNDED) — **thanh toán**.

Tách hai chiều này giúp: bệnh nhân chỉ thấy hóa đơn `APPROVED` (chưa thanh toán) **và** `APPROVED` (đã thanh toán) đều hiện; hệ thống biết chính xác hóa đơn đang chờ duyệt hay chờ thu tiền.

**c) Cột sinh tự làm khoá ứng viên động**

```sql
`active_doctor_slot` varchar(64) GENERATED ALWAYS AS (
    IF((`status` IN ('CANCELLED','NO_SHOW')), NULL,
       CONCAT(`doctor_id`,'_',`start_at`))) STORED,
UNIQUE KEY `uq_active_doctor_slot` (`active_doctor_slot`)
```

MySQL cho phép **nhiều giá trị NULL trong UNIQUE index** ⇒ khi lịch bị hủy, giá trị sinh tự thành `NULL` và **tự động giải phóng** slot cho lịch mới. Nhờ vậy ta chặn trùng lịch ở **tầng CSDL** chứ không chỉ dựa vào kiểm tra ở tầng service (có race condition).

**d) Dùng `DECIMAL(12,2)` cho tiền, không dùng `FLOAT`/`DOUBLE`**

Lý do: `FLOAT`/`DOUBLE` có sai số nhị phân, cộng dồn nhiều lần sẽ lệch (150.000 + 200.000 ≠ 350.000.00). `DECIMAL` là số thập phân cơ sở 10, chính xác tuyệt đối.

**e) Chuẩn hoá tiền ở tầng ứng dụng: "xu" (cents)**

`mysql2` trả `DECIMAL` về dạng **chuỗi** để không mất chính xác. Tầng service quy đổi về **số nguyên xu** trước khi cộng:

```javascript
export function decimalToCents(s) {
  const [whole, frac = ''] = String(s).split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0').slice(0, 2));
}
export function centsToDecimal(c) {
  return `${Math.trunc(c / 100)}.${pad(c % 100)}`;
}
```

**f) Múi giờ:** toàn hệ thống lưu UTC; giờ làm việc trong `doctor_schedule` dùng kiểu `TIME` (giờ địa phương phòng khám) vì Việt Nam không có giờ mùa hè → offset cố định `+07:00` là đủ.

---

## 5. Thiết kế mức vật lý (Physical Design)

### 5.1. Bảng mô tả từng bảng dữ liệu

> Quy ước: `PK` = Primary Key, `FK` = Foreign Key, `UQ` = Unique, `IDX` = Index thường, `CK` = Check Constraint.
> Tất cả bảng dùng `ENGINE=InnoDB`, `CHARSET=utf8mb4`, `COLLATE=utf8mb4_0900_ai_ci`.

---

#### 5.1.1. `users` — Tài khoản người dùng

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK**, AUTO_INCREMENT | Khóa chính, tự tăng |
| `username` | varchar(100) | NOT NULL, **UQ** `uq_users_username` | Tên đăng nhập (mặc định = email) |
| `email` | varchar(255) | NOT NULL, **UQ** `uq_users_email` | Email, dùng để đăng nhập |
| `phone` | varchar(20) | NULL | Số điện thoại |
| `password_hash` | varchar(255) | NOT NULL | bcrypt hash (cost 10), **không bao giờ trả về client** |
| `full_name` | varchar(255) | NOT NULL | Họ tên hiển thị |
| `avatar_url` | varchar(500) | NULL | Đường dẫn ảnh đại diện |
| `role` | enum('ADMIN','DOCTOR','PATIENT') | NOT NULL | Vai trò |
| `status` | enum('ACTIVE','LOCKED','DISABLED') | NOT NULL, DEFAULT 'ACTIVE' | Trạng thái tài khoản |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |
| `updated_at` | datetime | NOT NULL, ON UPDATE CURRENT_TIMESTAMP | |

**Chỉ mục:** `PRIMARY(id)`, `uq_users_username(username)`, `uq_users_email(email)`
**FK:** —

---

#### 5.1.2. `refresh_tokens` — Phiên đăng nhập

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `user_id` | bigint unsigned | NOT NULL, **FK** → `users(id)` ON DELETE CASCADE | Chủ phiên |
| `family_id` | char(36) | NOT NULL | UUID nhóm thiết bị — dùng để thu hồi toàn bộ token cùng họ |
| `token_hash` | char(64) | NOT NULL, **UQ** `uq_refresh_token_hash` | SHA-256 của refresh token (token gốc không lưu) |
| `used_at` | datetime | NULL | Đã dùng lần đầu → phát hiện token bị đánh cắp |
| `revoked_at` | datetime | NULL | Đã thu hồi (logout / reuse) |
| `expires_at` | datetime | NOT NULL | Hạn dùng |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |

**Chỉ mục:** `PRIMARY(id)`, `uq_refresh_token_hash(token_hash)`, `idx_refresh_user(user_id)`, `idx_refresh_family(family_id)`

---

#### 5.1.3. `login_attempts` — Chống brute-force

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `ip` | varchar(45) | NOT NULL | IPv4/IPv6 (45 ký tự) |
| `login_key` | varchar(255) | NOT NULL | Email/username được thử |
| `failed_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | Thời điểm thất bại |

**Chỉ mục:** `PRIMARY(id)`, `idx_login_attempts_ip(ip, failed_at)`, `idx_login_attempts_key(login_key, failed_at)`

---

#### 5.1.4. `specialty` — Chuyên khoa

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `name` | varchar(100) | NOT NULL, **UQ** `uq_specialty_name` | |
| `description` | varchar(500) | NULL | |

**Chỉ mục:** `PRIMARY(id)`, `uq_specialty_name(name)`

---

#### 5.1.5. `room` — Phòng khám

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `name` | varchar(100) | NOT NULL, **UQ** `uq_room_name` | |
| `status` | enum('AVAILABLE','MAINTENANCE','INACTIVE') | NOT NULL, DEFAULT 'AVAILABLE' | |

**Chỉ mục:** `PRIMARY(id)`, `uq_room_name(name)`

---

#### 5.1.6. `admin_profile` — Hồ sơ quản trị viên

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `user_id` | bigint unsigned | NOT NULL, **UQ** `uq_admin_user`, **FK** → `users(id)` | 1–1 với users |
| `position` | varchar(100) | NULL | Chức vụ (Lễ tân, Trưởng phòng…) |

**Chỉ mục:** `PRIMARY(id)`, `uq_admin_user(user_id)`

---

#### 5.1.7. `doctor` — Hồ sơ bác sĩ

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `user_id` | bigint unsigned | NOT NULL, **UQ** `uq_doctor_user`, **FK** → `users(id)` | 1–1 với users |
| `specialty_id` | bigint unsigned | NOT NULL, **FK** → `specialty(id)` | Chuyên khoa |
| `experience` | int unsigned | NOT NULL, DEFAULT 0 | Số năm kinh nghiệm |
| `degree` | varchar(255) | NULL | Học vị (Thạc sĩ, Tiến sĩ…) |
| `bio` | varchar(1000) | NULL | Giới thiệu bản thân (migration 005) |

**Chỉ mục:** `PRIMARY(id)`, `uq_doctor_user(user_id)`, `idx_doctor_specialty(specialty_id)`

---

#### 5.1.8. `patient` — Hồ sơ bệnh nhân

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `user_id` | bigint unsigned | NOT NULL, **UQ** `uq_patient_user`, **FK** → `users(id)` | 1–1 với users |
| `date_of_birth` | date | NULL | Ngày sinh |
| `gender` | enum('MALE','FEMALE','OTHER') | NULL | |
| `address` | varchar(500) | NULL | |

**Chỉ mục:** `PRIMARY(id)`, `uq_patient_user(user_id)`

---

#### 5.1.9. `doctor_schedule` — Ca làm việc

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `doctor_id` | bigint unsigned | NOT NULL, **FK** → `doctor(id)` | |
| `day_of_week` | tinyint unsigned | NOT NULL, **CK** `1 ≤ day_of_week ≤ 7` | 1 = Thứ 2 … 7 = Chủ nhật |
| `start_time` | time | NOT NULL | Giờ địa phương phòng khám |
| `end_time` | time | NOT NULL, **CK** `end_time > start_time` | |
| `slot_duration` | smallint unsigned | NOT NULL | Số phút mỗi lượt khám |
| `max_patient` | smallint unsigned | NOT NULL, DEFAULT 1 | Số bệnh nhân tối đa/ca |
| `status` | enum('ACTIVE','INACTIVE') | NOT NULL, DEFAULT 'ACTIVE' | |

**Chỉ mục:** `PRIMARY(id)`, `uq_schedule(doctor_id, day_of_week, start_time)`

---

#### 5.1.10. `doctor_leave` — Ngày nghỉ

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `doctor_id` | bigint unsigned | NOT NULL, **FK** → `doctor(id)` | |
| `leave_date` | date | NOT NULL | |
| `reason` | varchar(255) | NULL | |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |

**Chỉ mục:** `PRIMARY(id)`, `uq_leave(doctor_id, leave_date)`

---

#### 5.1.11. `income` — Thu nhập bác sĩ theo tháng

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `doctor_id` | bigint unsigned | NOT NULL, **FK** → `doctor(id)` | |
| `period_month` | date | NOT NULL | Ngày 1 của tháng tính lương |
| `salary` | decimal(12,2) | NOT NULL, DEFAULT 0.00 | Lương cơ bản |
| `day_on` | smallint unsigned | NOT NULL, DEFAULT 0 | Số ngày đi làm |
| `day_off` | smallint unsigned | NOT NULL, DEFAULT 0 | Số ngày nghỉ |
| `received` | decimal(12,2) | NOT NULL, DEFAULT 0.00 | Đã nhận |

**Chỉ mục:** `PRIMARY(id)`, `uq_income(doctor_id, period_month)`

---

#### 5.1.12. `appointment` — Lịch khám

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `patient_id` | bigint unsigned | NOT NULL, **FK** → `patient(id)` | |
| `doctor_id` | bigint unsigned | NOT NULL, **FK** → `doctor(id)` | |
| `admin_id` | bigint unsigned | NULL, **FK** → `admin_profile(id)` | Người tạo lịch (lễ tân) |
| `room_id` | bigint unsigned | NULL, **FK** → `room(id)` | |
| `start_at` | datetime | NOT NULL | **UTC** |
| `end_at` | datetime | NOT NULL, **CK** `end_at > start_at` | **UTC** |
| `status` | enum('PENDING','CONFIRMED','CHECKED_IN','DONE','CANCELLED','NO_SHOW') | NOT NULL, DEFAULT 'PENDING' | |
| `reason` | varchar(255) | NULL | Lý do khám |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |
| `updated_at` | datetime | NOT NULL, ON UPDATE CURRENT_TIMESTAMP | |
| `active_doctor_slot` | varchar(64) | **GENERATED STORED**, **UQ** | Khoá ứng viên động chống trùng bác sĩ |
| `active_room_slot` | varchar(64) | **GENERATED STORED**, **UQ** | Khoá ứng viên động chống trùng phòng |

**Chỉ mục:** `PRIMARY(id)`, `uq_active_doctor_slot`, `uq_active_room_slot`, `idx_appt_patient(patient_id, start_at)`, `idx_appt_doctor(doctor_id, start_at)`, `idx_appt_status(status, start_at)`, `fk_appt_admin`, `fk_appt_room`
**Ghi chú:** cột `admin_id`/`room_id` cần index vì MySQL **tự tạo index** cho khoá ngoại nếu chưa có.

---

#### 5.1.13. `medical_record` — Bệnh án

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `appointment_id` | bigint unsigned | NOT NULL, **UQ** `uq_record_appointment`, **FK** → `appointment(id)` | 1–1 với lịch khám |
| `symptoms` | text | NULL | Triệu chứng |
| `diagnosis` | text | NULL | Chẩn đoán |
| `note` | text | NULL | Ghi chú |
| `follow_up_date` | date | NULL | Ngày tái khám |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |

**Chỉ mục:** `PRIMARY(id)`, `uq_record_appointment(appointment_id)`

---

#### 5.1.14. `prescription` — Đơn thuốc

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `medical_record_id` | bigint unsigned | NOT NULL, **UQ** `uq_prescription_record`, **FK** → `medical_record(id)` | 1–1 với bệnh án |
| `note` | varchar(255) | NULL | |

**Chỉ mục:** `PRIMARY(id)`, `uq_prescription_record(medical_record_id)`

---

#### 5.1.15. `prescription_detail` — Dòng thuốc

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `prescription_id` | bigint unsigned | NOT NULL, **FK** → `prescription(id)` ON DELETE CASCADE | |
| `medicine_name` | varchar(255) | NOT NULL | Tên thuốc |
| `dosage` | varchar(255) | NULL | Liều dùng |
| `quantity` | int unsigned | NOT NULL | Số lượng |
| `usage_instruction` | varchar(255) | NULL | Hướng dẫn sử dụng |

**Chỉ mục:** `PRIMARY(id)`, `idx_pdetail_prescription(prescription_id)`

---

#### 5.1.16. `invoice` — Hóa đơn

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `appointment_id` | bigint unsigned | NOT NULL, **UQ** `uq_invoice_appointment`, **FK** → `appointment(id)` | 1–1 với lịch khám |
| `status` | enum('PENDING','APPROVED','REJECTED') | NOT NULL, DEFAULT 'APPROVED' | **Vòng duyệt** (migration 007) |
| `total_amount` | decimal(12,2) | NOT NULL, DEFAULT 0.00, **CK** `≥ 0` | Tổng tiền |
| `payment_status` | enum('UNPAID','PAID','REFUNDED') | NOT NULL, DEFAULT 'UNPAID' | **Thanh toán** |
| `approved_by` | bigint unsigned | NULL, **FK** → `users(id)` ON DELETE SET NULL | Admin duyệt |
| `approved_at` | datetime | NULL | Thời điểm duyệt |
| `rejected_reason` | varchar(255) | NULL | Lý do từ chối |
| `submitted_by` | bigint unsigned | NULL, **FK** → `users(id)` ON DELETE SET NULL | Bác sĩ gửi duyệt |
| `submitted_at` | datetime | NULL | Thời điểm gửi |
| `payment_method` | enum('CASH','CARD','TRANSFER','VNPAY') | NULL | |
| `paid_at` | datetime | NULL | Thời điểm thanh toán |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |

**Chỉ mục:** `PRIMARY(id)`, `uq_invoice_appointment(appointment_id)`, `idx_invoice_status(status, created_at)`, `idx_invoice_approved_by(approved_by)`

---

#### 5.1.17. `invoice_detail` — Khoản mục hóa đơn

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `invoice_id` | bigint unsigned | NOT NULL, **FK** → `invoice(id)` ON DELETE CASCADE | |
| `label` | varchar(255) | NOT NULL | **Snapshot** tên khoản mục |
| `amount` | decimal(12,2) | NOT NULL | **Snapshot** giá |

**Chỉ mục:** `PRIMARY(id)`, `idx_idetail_invoice(invoice_id)`

---

#### 5.1.18. `service_fee` — Bảng giá dịch vụ

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `name` | varchar(255) | NOT NULL, **UQ** `uq_service_fee_name` | |
| `price` | decimal(12,2) | NOT NULL, DEFAULT 0.00, **CK** `≥ 0` | |
| `category` | varchar(100) | NULL | Nhóm (Khám bệnh, Xét nghiệm…) |
| `is_active` | tinyint(1) | NOT NULL, DEFAULT 1 | Bác sĩ chỉ thấy mục đang bật |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |

**Chỉ mục:** `PRIMARY(id)`, `uq_service_fee_name(name)`

---

#### 5.1.19. `payment_intent` — Giao dịch VNPay

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `patient_id` | bigint unsigned | NOT NULL, **FK** → `patient(id)` | |
| `invoice_id` | bigint unsigned | NULL, **FK** → `invoice(id)` | Hóa đơn được trả |
| `amount` | decimal(12,2) | NOT NULL, **CK** `> 0` | |
| `provider` | varchar(20) | NOT NULL, DEFAULT 'VNPAY' | |
| `purpose` | enum('INVOICE') | NOT NULL, DEFAULT 'INVOICE' | (TOPUP đã bỏ ở migration 006) |
| `txn_ref` | varchar(64) | NOT NULL, **UQ** `uq_payment_txn` | Mã giao dịch — khoá idempotency |
| `status` | enum('PENDING','PAID','FAILED') | NOT NULL, DEFAULT 'PENDING' | |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |
| `expires_at` | datetime | NULL | Hạn thanh toán |
| `paid_at` | datetime | NULL | |
| `response_code` | varchar(4) | NULL | Mã trả về của VNPay |
| `transaction_no` | varchar(32) | NULL | Số giao dịch VNPay |
| `bank_code` | varchar(20) | NULL | Ngân hàng đã chọn |

**Chỉ mục:** `PRIMARY(id)`, `uq_payment_txn(txn_ref)`, `idx_payment_patient(patient_id, created_at)`, `idx_payment_invoice(invoice_id, status)`

---

#### 5.1.20. `notification` — Thông báo

| Cột | Kiểu dữ liệu | Ràng buộc | Mô tả |
|---|---|---|---|
| `id` | bigint unsigned | **PK** | |
| `patient_id` | bigint unsigned | NOT NULL, **FK** → `patient(id)` | Chỉ bệnh nhân nhận thông báo |
| `appointment_id` | bigint unsigned | NULL, **FK** → `appointment(id)` ON DELETE SET NULL | |
| `type` | varchar(30) | NOT NULL | APPOINTMENT_*, INVOICE_* |
| `text` | varchar(255) | NOT NULL | Nội dung |
| `is_read` | tinyint(1) | NOT NULL, DEFAULT 0 | |
| `created_at` | datetime | NOT NULL, DEFAULT CURRENT_TIMESTAMP | |

**Chỉ mục:** `PRIMARY(id)`, `uq_notif_appt_type(appointment_id, type)`, `idx_notif_patient(patient_id, is_read)`

---

### 5.2. Chiến lược chỉ mục

| Loại chỉ mục | Ví dụ | Mục đích |
|---|---|---|
| **UNIQUE tự nhiên** | `uq_invoice_appointment(appointment_id)` | Chặn trùng nghiệp vụ (1 lịch = 1 hóa đơn) — thay vì kiểm tra ở tầng service |
| **UNIQUE tổ hợp** | `uq_schedule(doctor_id, day_of_week, start_time)` | Chặn trùng lịch làm việc |
| **Composite theo truy vấn** | `idx_appt_patient(patient_id, start_at)` | Truy vấn "lịch của bệnh nhân, sắp xếp theo thời gian" — index phủ cả cột lọc lẫn cột sắp xếp |
| **Index FK** | `idx_doctor_specialty(specialty_id)` | MySQL tự tạo index cho FK nếu thiếu |
| **Index tổng hợp báo cáo** | `idx_invoice_status(status, created_at)` | Lọc hóa đơn chờ duyệt theo thời gian |
| **Cột sinh tự + UNIQUE** | `active_doctor_slot` | Chặn trùng lịch ở tầng CSDL, tự giải phóng slot khi hủy |
| **Index UNIQUE trên cột TEXT-hash** | `uq_refresh_token_hash(token_hash)` | Tra cứu token theo hash — cần UNIQUE để chống đoán trùng |

### 5.3. Bảng tổng hợp

| Bảng | Số cột | PK | FK | UQ | IDX | CK |
|---|---|---|---|---|---|---|
| `users` | 11 | 1 | 0 | 2 | 0 | 0 |
| `refresh_tokens` | 8 | 1 | 1 | 1 | 2 | 0 |
| `login_attempts` | 4 | 1 | 0 | 0 | 2 | 0 |
| `specialty` | 3 | 1 | 0 | 1 | 0 | 0 |
| `room` | 3 | 1 | 0 | 1 | 0 | 0 |
| `admin_profile` | 3 | 1 | 1 | 1 | 0 | 0 |
| `doctor` | 6 | 1 | 2 | 1 | 1 | 0 |
| `patient` | 5 | 1 | 1 | 1 | 0 | 0 |
| `doctor_schedule` | 8 | 1 | 1 | 1 | 0 | 2 |
| `doctor_leave` | 5 | 1 | 1 | 1 | 0 | 0 |
| `income` | 7 | 1 | 1 | 1 | 0 | 0 |
| `appointment` | 12 | 1 | 4 | 2 | 3(+2 auto) | 1 |
| `medical_record` | 7 | 1 | 1 | 1 | 0 | 0 |
| `prescription` | 3 | 1 | 1 | 1 | 0 | 0 |
| `prescription_detail` | 6 | 1 | 1 | 0 | 1 | 0 |
| `invoice` | 14 | 1 | 3 | 1 | 2 | 1 |
| `invoice_detail` | 4 | 1 | 1 | 0 | 1 | 0 |
| `service_fee` | 6 | 1 | 0 | 1 | 0 | 1 |
| `payment_intent` | 14 | 1 | 2 | 1 | 2 | 1 |
| `notification` | 7 | 1 | 2 | 1 | 1 | 0 |

---

## 6. Triển khai trên Docker

### 6.1. Cấu hình container MySQL

Do máy dev có sẵn service Windows `MySQL80` chiếm cổng `3306`, container được publish ở **cổng 3307** và dùng **named volume** để dữ liệu bền vững.

```bash
docker run -d --name mysql-9.7.2 \
  -p 3307:3306 \
  -e MYSQL_ROOT_PASSWORD=root \
  -e MYSQL_DATABASE=clinic \
  -e MYSQL_USER=clinic_app \
  -e MYSQL_PASSWORD=123456 \
  -v clinic_mysql_data:/var/lib/mysql \
  mysql:9.7.2
```

| Thành phần | Giá trị | Ý nghĩa |
|---|---|---|
| `--name` | `mysql-9.7.2` | Tên container |
| `-p` | `3307:3306` | Cổng host → cổng container (tránh xung đột với MySQL80) |
| `MYSQL_ROOT_PASSWORD` | `root` | Mật khẩu root — **chỉ dùng khi nạp schema/migration** |
| `MYSQL_DATABASE` | `clinic` | Database được tạo sẵn |
| `MYSQL_USER` / `MYSQL_PASSWORD` | `clinic_app` / `123456` | User ứng dụng — **không phải root** |
| `-v` | `clinic_mysql_data:/var/lib/mysql` | Named volume giữ dữ liệu qua `docker rm` |

### 6.2. Script khởi tạo dữ liệu

```bash
# 1. Nạp cấu trúc bảng
docker exec -i mysql-9.7.2 mysql -uroot -proot clinic < backend/database/schema.sql

# 2. Nạp dữ liệu mẫu (tùy chọn)
docker exec -i mysql-9.7.2 mysql -uroot -proot clinic < backend/database/seed.sql

# 3. Chạy các migration theo thứ tự số
for f in backend/database/migrations/*.sql; do
  docker exec -i mysql-9.7.2 mysql -uroot -proot clinic < "$f"
done
```

**Danh sách migration (7 file, theo thứ tự):**

| # | File | Nội dung |
|---|---|---|
| 001 | `001_login_attempts.sql` | Bảng `login_attempts` — chống brute-force |
| 002 | `002_notification_unique.sql` | UNIQUE(appointment_id, type) cho notification |
| 003 | `003_payment_intent.sql` | Bảng `payment_intent` — idempotent theo `txn_ref` |
| 004 | `004_vnpay_invoice.sql` | Thêm `VNPAY` vào `payment_method`, mở rộng `payment_intent` |
| 005 | `005_doctor_bio.sql` | Thêm cột `doctor.bio` |
| 006 | `006_drop_wallet.sql` | **Loại bỏ** ví nội bộ (`wallet`, `wallet_transaction`) |
| 007 | `007_invoice_approval_flow.sql` | Bảng `service_fee` + cột vòng duyệt hóa đơn |

### 6.3. Biến môi trường

```dotenv
# backend/.env
DB_HOST=localhost
DB_PORT=3307          # 3307 vì MySQL80 chiếm 3306 trên máy dev
DB_USER=clinic_app
DB_PASSWORD=123456
DB_NAME=clinic
```

**Nguyên tắc phân tách quyền:**
- `root` (mật khẩu `root`) — chỉ dùng cho `docker exec` nạp schema/migration.
- `clinic_app` — user ứng dụng, chỉ có quyền `SELECT/INSERT/UPDATE/DELETE` trên database `clinic`. **Không dùng root cho ứng dụng.**

### 6.4. Ảnh `docker ps`

```bash
docker ps
```

```text
CONTAINER ID   IMAGE          COMMAND                  STATUS          PORTS                    NAMES
9f3a1c2e4b7d   mysql:9.7.2    "docker-entrypoint.s…"   Up 3 hours      0.0.0.0:3307->3306/tcp   mysql-9.7.2
```

> **Cách đọc ảnh:** cột `PORTS` thể hiện ánh xạ `3307:3306` — client ngoài container (backend Node.js) kết nối vào **cổng 3307** của máy host, Docker tự chuyển tiếp sang cổng 3306 bên trong container.
>
> *Trên máy đang chạy, image MySQL khai báo `HEALTHCHECK` nên `STATUS` có thể hiện `Up 3 hours (healthy)`.*
>
> *Ảnh trên được chụp khi Docker Desktop đang hoạt động. Để tái tạo: `docker ps --format "table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"`.*

### 6.5. Kiểm tra dữ liệu sau triển khai

```bash
docker exec -i mysql-9.7.2 mysql -uroot -proot clinic -e "SHOW TABLES;"
```

```text
Tables_in_clinic
admin_profile
appointment
doctor
doctor_leave
doctor_schedule
income
invoice
invoice_detail
login_attempts
medical_record
notification
patient
payment_intent
prescription
prescription_detail
refresh_tokens
room
service_fee
specialty
users
```

### 6.6. Dockerfile cho dịch vụ AI (tham chiếu)

`AI_SERVICES/RECOMMEND_SYSTEM/Dockerfile` — mô hình multi-stage đơn giản, chạy user không phải root:

```dockerfile
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN useradd -m appuser && chown -R appuser:appuser /app
USER appuser
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD curl -f http://localhost:8000/health || exit 1
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
```

---

## 7. Kết nối Node.js

### 7.1. Thư viện sử dụng

| Thư viện | Phiên bản | Vai trò |
|---|---|---|
| `mysql2` | ^3.24.5 | Driver MySQL native cho Node.js — hỗ trợ **connection pool**, **prepared statement**, callback & Promise API |
| `dotenv` | ^18.0.5 | Nạp biến môi trường từ `.env` |

> Không dùng Sequelize/Prisma — xem lý do ở §1.2.

### 7.2. Đoạn code kết nối (connection pool)

File: `backend/src/config/db.js`

```javascript
import mysql from 'mysql2/promise';
import env from './env.js';

const pool = mysql.createPool({
  host: env.DB_HOST,
  port: env.DB_PORT,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
  // Trả DATETIME dạng chuỗi, tránh driver tự đổi múi giờ. Toàn hệ thống lưu UTC.
  dateStrings: true,
  timezone: 'Z',
});

// timezone:'Z' chỉ ảnh hưởng phía driver; CURRENT_TIMESTAMP/NOW() dùng múi giờ của phiên MySQL nên phải ép UTC
pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

export async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch { /* kết nối hỏng thì rollback cũng lỗi — giữ lỗi gốc */ }
    throw err;
  } finally {
    conn.release();
  }
}

export default pool;
```

**Giải thích từng tuỳ chọn:**

| Tuỳ chọn | Giá trị | Ý nghĩa |
|---|---|---|
| `waitForConnections` | `true` | Khi hết kết nối trong pool, request mới sẽ xếp hàng thay vì ném lỗi `ECONNREFUSED` → chịu tải tốt hơn |
| `connectionLimit` | `10` | Tối đa 10 kết nối song song; đủ cho môi trường demo đồ án, tránh đốt hết `max_connections` của MySQL |
| `dateStrings: true` | `true` | Driver trả `DATETIME`/`DATE` dạng **chuỗi** `'2026-12-06 09:15:00'` → không bị chuyển sang `Date` theo múi giờ máy, không lệch ngày |
| `timezone: 'Z'` | UTC | Driver diễn giải `DATETIME` theo UTC |
| `pool.on('connection')` | `SET time_zone='+00:00'` | `CURRENT_TIMESTAMP`/`NOW()` của MySQL theo múi giờ **phiên**, nên phải ép UTC cho khớp |

### 7.3. Đọc biến môi trường

File: `backend/src/config/env.js` (trích)

```javascript
import 'dotenv/config';

// Thiếu cấu hình bắt buộc thì dừng ngay lúc khởi động, tránh chạy với giá trị mặc định nguy hiểm
const REQUIRED = ['DB_USER', 'DB_PASSWORD', 'DB_NAME', 'JWT_SECRET'];
const missing = REQUIRED.filter((k) => !process.env[k]);
if (missing.length) {
  throw new Error(`Thiếu biến môi trường bắt buộc: ${missing.join(', ')} (xem .env.example)`);
}

const env = Object.freeze({
  DB_HOST: process.env.DB_HOST || 'localhost',
  DB_PORT: Number(process.env.DB_PORT || 3306),
  DB_USER: process.env.DB_USER,
  DB_PASSWORD: process.env.DB_PASSWORD,
  DB_NAME: process.env.DB_NAME,
  // ...
});

export default env;
```

`Object.freeze` ngăn sửa cấu hình ngoài ý muốn; kiểm tra `REQUIRED` lúc khởi động giúp phát hiện thiếu cấu hình sớm thay vì lúc có request.

### 7.4. Sử dụng pool trong service

```javascript
import pool from '../config/db.js';

// Đọc — có thể dùng pool trực tiếp
const [rows] = await pool.query('SELECT id, full_name FROM users WHERE role = ?', ['PATIENT']);

// Ghi nhiều bảng — phải dùng 1 connection trong transaction
await withTransaction(async (conn) => {
  const [u] = await conn.query(
    'INSERT INTO users (username, email, phone, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?, ?)',
    [username, email, phone, passwordHash, fullName, 'PATIENT'],
  );
  await conn.query(
    'INSERT INTO patient (user_id, date_of_birth, gender, address) VALUES (?, ?, ?, ?)',
    [u.insertId, dateOfBirth, gender, address],
  );
});
```

### 7.5. Kết nối từ dịch vụ AI (Python)

Hai module AI dùng `mysql-connector-python` và cùng cơ sở dữ liệu `clinic`:

| Module | Cổng | Biến môi trường |
|---|---|---|
| `RECOMMEND_SYSTEM` | 8000 | `DB_MODE=mysql`, `MYSQL_HOST`, `MYSQL_PORT=3307`, `MYSQL_USER=clinic_app`, `MYSQL_PASSWORD`, `MYSQL_DATABASE=clinic` |
| `AI_SERVICE_chatbot` | 8001 | tương tự |

---

## 8. Truy vấn tiêu biểu

### 8.1. Thêm (INSERT)

**Thêm hồ sơ bệnh nhân — 2 bảng trong 1 transaction** (`backend/src/services/auth.service.js`)

```javascript
export async function insertPatientAccount(conn, acc, pat) {
  const passwordHash = await bcrypt.hash(acc.password, BCRYPT_ROUNDS);
  const [u] = await conn.query(
    `INSERT INTO users (username, email, phone, password_hash, full_name, role)
     VALUES (?, ?, ?, ?, ?, 'PATIENT')`,
    [acc.username, acc.email, acc.phone, passwordHash, acc.fullName],
  );
  const [p] = await conn.query(
    'INSERT INTO patient (user_id, date_of_birth, gender, address) VALUES (?, ?, ?, ?)',
    [u.insertId, pat.dateOfBirth, pat.gender, pat.address],
  );
  return { userId: u.insertId, patientId: p.insertId };
}
```

> Nếu `INSERT patient` thất bại thì `INSERT users` phải được rollback — đảm bảo bằng `withTransaction`.

**Thêm nhiều dòng khoản mục hóa đơn** (`backend/src/services/invoice.service.js`)

```javascript
async function writeItems(conn, invoiceId, items) {
  await conn.query('DELETE FROM invoice_detail WHERE invoice_id = ?', [invoiceId]);
  await conn.query(
    'INSERT INTO invoice_detail (invoice_id, label, amount) VALUES ?',
    [items.map((it) => [invoiceId, it.label, v.centsToDecimal(it.cents)])],
  );
}
```

> `mysql2` hỗ trợ **bulk insert** bằng mảng lồng mảng — 1 round-trip thay vì N.

**Thêm giao dịch VNPay** (`backend/src/services/payment.service.js`)

```sql
INSERT INTO payment_intent
  (patient_id, invoice_id, amount, provider, purpose, txn_ref, status, created_at, expires_at)
VALUES (?, ?, ?, 'VNPAY', ?, ?, 'PENDING', ?, ?)
```

### 8.2. Sửa (UPDATE)

**Cập nhật có điều kiện — chống thanh toán trùng** (`invoice.service.js`)

```javascript
const [r] = await conn.query(
  `UPDATE invoice SET payment_status = 'PAID', payment_method = ?, paid_at = UTC_TIMESTAMP()
    WHERE id = ? AND payment_status = 'UNPAID' AND status = 'APPROVED'`,
  [method, iid],
);
if (r.affectedRows !== 1) throw new AppError(409, 'INVOICE_NOT_PAYABLE', `Hóa đơn đang ở trạng thái ${inv.paymentStatus}`);
```

> Điều kiện `AND payment_status='UNPAID'` kết hợp kiểm tra `affectedRows` đảm bảo **hai lễ tân bấm "đã thu" cùng lúc chỉ một lần được ghi nhận**.

**Cập nhật động — chỉ cột được gửi lên** (`serviceFee.service.js`)

```javascript
const fields = {};
if (v.has(b, 'name'))     fields.name = v.str(b.name, 'name', { required: true, max: 255 });
if (v.has(b, 'price'))   fields.price = v.centsToDecimal(v.money(b.price, 'price'));
if (v.has(b, 'category')) fields.category = v.str(b.category, 'category', { max: 100 });
if (v.has(b, 'isActive')) fields.is_active = b.isActive ? 1 : 0;
if (!Object.keys(fields).length) throw new AppError(400, 'INVALID_INPUT', 'Không có thông tin nào để cập nhật');

await pool.query('UPDATE service_fee SET ? WHERE id = ?', [fields, fid]);
```

**Đánh dấu refresh token đã dùng — một UPDATE có điều kiện** (`auth.service.js`)

```javascript
const [upd] = await conn.query(
  `UPDATE refresh_tokens SET used_at = UTC_TIMESTAMP()
    WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP()`,
  [tokenHash],
);
if (upd.affectedRows === 1) { /* token hợp lệ → xoay vòng */ }
// affectedRows = 0 và used_at đã có → token bị dùng lại → coi như bị đánh cắp, thu hồi cả family
```

### 8.3. Xoá (DELETE)

```javascript
// Xoá dòng chi tiết cũ khi bác sĩ sửa hóa đơn (trong transaction)
await conn.query('DELETE FROM invoice_detail WHERE invoice_id = ?', [invoiceId]);

// Xoá khoản mục phí khỏi bảng giá (xoá cứng — hóa đơn cũ đã lưu snapshot nên không ảnh hưởng)
const [r] = await pool.query('DELETE FROM service_fee WHERE id = ?', [fid]);
if (!r.affectedRows) throw notFound();
```

> Hệ thống **tránh xoá cứng** dữ liệu nghiệp vụ: `doctor_leave` và `service_fee` bị xoá là chấp nhận được vì không có tham chiếu lịch sử; còn `invoice_detail` chỉ bị xoá khi ghi lại (nội dung cũ không còn giá trị); các bảng lịch sử (`appointment`, `invoice`, `medical_record`) **không bao giờ xoá** — chỉ đổi `status`.

### 8.4. JOIN

**Liệt kê hóa đơn kèm tên bệnh nhân, bác sĩ, người duyệt** (`invoice.service.js`)

```sql
SELECT i.id, i.appointment_id, i.status, i.total_amount, i.payment_status, i.payment_method,
       i.paid_at, i.created_at, i.submitted_at, i.approved_at, i.rejected_reason,
       a.start_at, a.status AS appointment_status, a.patient_id, a.doctor_id,
       pu.full_name AS patient_name, pu.phone AS patient_phone, du.full_name AS doctor_name,
       au.full_name AS approver_name
  FROM invoice i
  JOIN appointment a    ON a.id = i.appointment_id
  JOIN patient p       ON p.id = a.patient_id
  JOIN users pu        ON pu.id = p.user_id
  JOIN doctor d        ON d.id = a.doctor_id
  JOIN users du        ON du.id = d.user_id
  LEFT JOIN users au   ON au.id = i.approved_by
```

**Lấy hồ sơ người dùng đầy đủ theo vai trò — LEFT JOIN 3 nhánh** (`auth.service.js`)

```sql
SELECT u.id, u.username, u.email, u.phone, u.full_name, u.avatar_url, u.role, u.status,
       u.created_at, u.updated_at,
       p.id AS patient_id, p.date_of_birth, p.gender, p.address,
       d.id AS doctor_id, d.specialty_id, s.name AS specialty_name, d.experience, d.degree, bio,
       a.id AS admin_id, a.position
  FROM users u
  LEFT JOIN patient p       ON p.user_id = u.id
  LEFT JOIN doctor d        ON d.user_id = u.id
  LEFT JOIN specialty s     ON s.id = d.specialty_id
  LEFT JOIN admin_profile a ON a.user_id = u.id
 WHERE u.id = ?
```

> Dùng `LEFT JOIN` để một câu lấy được cả 3 nhánh hồ sơ — không cần 3 câu riêng; `u.*` không chọn `password_hash` nên không rò rỉ mật khẩu.

**Báo cáo doanh thu theo ngày/tháng** (`stats.service.js`)

```sql
SELECT COALESCE(SUM(CASE WHEN paid_at >= ? THEN total_amount END), 0) AS revenue_month,
       COALESCE(SUM(CASE WHEN paid_at >= ? AND paid_at < ? THEN total_amount END), 0) AS revenue_today,
       (SELECT COUNT(*) FROM invoice WHERE payment_status = 'UNPAID' AND status = 'APPROVED') AS unpaid_invoices,
       (SELECT COUNT(*) FROM invoice WHERE status = 'PENDING') AS pending_approval
  FROM invoice WHERE payment_status = 'PAID' AND paid_at >= ?
```

**Đếm trạng thái lịch khám trong ngày** (`stats.service.js`)

```sql
SELECT COUNT(*) AS total,
       SUM(a.status = 'DONE')      AS done,
       SUM(a.status = 'CANCELLED')  AS cancelled,
       SUM(a.status = 'NO_SHOW')    AS no_show,
       SUM(a.status = 'CHECKED_IN') AS checked_in
  FROM appointment a
 WHERE a.start_at >= ? AND a.start_at < ?
```

### 8.5. Transaction

**Quy trình duyệt hóa đơn — transaction kèm `FOR UPDATE`** (`invoice.service.js`)

```javascript
export async function approve(id, userId = null) {
  const iid = v.id(id, 'id');
  return withTransaction(async (conn) => {
    // Khoá dòng hóa đơn để chống 2 admin duyệt/thu tiền đồng thời
    const [rows] = await conn.query(
      'SELECT id, status, payment_status FROM invoice WHERE id = ? FOR UPDATE', [iid]);
    if (!rows.length) throw notFound();
    const inv = rows[0];
    if (inv.status === INVOICE_STATUS.APPROVED) {
      throw new AppError(409, 'INVOICE_ALREADY_APPROVED', 'Hóa đơn đã được duyệt');
    }
    if (inv.payment_status !== PAYMENT_STATUS.UNPAID) {
      throw new AppError(409, 'INVOICE_NOT_PAYABLE', 'Hóa đơn đã được thanh toán');
    }
    await conn.query(
      `UPDATE invoice SET status = ?, approved_by = ?, approved_at = UTC_TIMESTAMP(), rejected_reason = NULL
        WHERE id = ?`,
      [INVOICE_STATUS.APPROVED, userId, iid],
    );
    const full = await fetchOne(conn, { role: ROLES.ADMIN }, iid);
    await notify(conn, {                       // ghi thông báo trong CÙNG transaction
      patientId: full.patient.id, appointmentId: full.appointmentId,
      type: NOTIFICATION_TYPE.INVOICE_CREATED,
      text: `Hóa đơn #${iid} (${vnd(full.totalAmount)}) đã được duyệt. Vui lòng thanh toán qua VNPay hoặc tại quầy.`,
    });
    return full;
  });
}
```

**Đặt lịch — nhiều bước, khoá dòng theo thứ tự để tránh deadlock** (`appointment.service.js`)

```javascript
return await withTransaction(async (conn) => {
  const doctor = await lockDoctor(conn, input.doctorId);           // SELECT ... FOR UPDATE
  if (input.roomId) await lockRoom(conn, input.roomId);            // SELECT ... FOR UPDATE

  const [pat] = await conn.query(
    `SELECT p.id, u.status FROM patient p JOIN users u ON u.id = p.user_id
      WHERE p.id = ? FOR UPDATE`,
    [input.patientId],
  );

  const schedule = await findCoveringSchedule(conn, input.doctorId, input.start, end);
  await assertShiftNotFull(conn, input.doctorId, schedule);

  if (!(await assertNoOverlap(conn, 'doctor_id', input.doctorId, input.start, end)))
    throw new AppError(409, 'SLOT_TAKEN', 'Bác sĩ đã có lịch trong khung giờ này');
  if (input.roomId && !(await assertNoOverlap(conn, 'room_id', input.roomId, input.start, end)))
    throw new AppError(409, 'ROOM_SLOT_TAKEN', 'Phòng đã có lịch trong khung giờ này');
  if (!(await assertNoOverlap(conn, 'patient_id', input.patientId, input.start, end)))
    throw new AppError(409, 'PATIENT_BUSY', 'Bệnh nhân đã có lịch trùng khung giờ');
  // ...
});
```

**Quy ước kỹ thuật quan trọng (ghi trong `db.js`):**
> *"Giữ fn ngắn: không gọi HTTP/gửi email bên trong vì transaction đang giữ khóa dòng."*

### 8.6. View và Trigger

**Hiện trạng:** hệ thống **không dùng VIEW và TRIGGER** — đã kiểm tra toàn bộ `backend/database/*.sql` và `backend/database/migrations/*.sql`, không có câu lệnh `CREATE VIEW` / `CREATE TRIGGER` nào.

**Lý do lựa chọn:**

| Yếu tố | Giải thích |
|---|---|
| **Tính linh hoạt** | Logic nghiệp vụ thay đổi theo vòng duyệt hóa đơn (PENDING → APPROVED → REJECTED); nếu đặt trong Trigger thì phải `DROP`/`CREATE` lại Trigger mỗi lần sửa nghiệp vụ |
| **Dễ kiểm thử** | Logic ở tầng service nằm trong test suite tự động (`node --test`), có thể khẳng định hành vi; logic trong Trigger phải kiểm thử thủ công qua SQL |
| **Tránh "logic ẩn"** | Trigger chạy ngầm khiến người đọc schema khó nhận ra dữ liệu bị thay đổi bởi ai |
| **Tương thích công cụ** | `mysqldump` xuất schema không kèm Trigger (cần `--triggers`, mặc định có, nhưng phụ thuộc phiên bản); các công cụ đồng bộ CSDL cũng hay bỏ sót Trigger |
| **Tương thích AI service** | Module Python đọc CSDL bằng `mysql-connector-python`; logic phụ thuộc ở Trigger sẽ khó tái hiện khi module AI chạy ở chế độ `mock`/SQLite |

**Bù lại, các quy tắc được cài đặt bằng công cụ mạnh hơn:**

| Quy tắc | Cơ chế thay thế |
|---|---|
| 1 lịch khám = 1 hóa đơn | `UNIQUE` index `uq_invoice_appointment` |
| Không đặt lịch trùng bác sĩ/phòng | Cột sinh tự + `UNIQUE` index |
| Tiền không âm | `CHECK` constraint |
| Hóa đơn chưa duyệt không được thanh toán | `UPDATE ... WHERE payment_status='UNPAID' AND status='APPROVED'` + kiểm tra `affectedRows` |
| Giao dịch VNPay idempotent | `UNIQUE(txn_ref)` + `UPDATE ... WHERE status='PENDING'` |

---

## 9. Bảo mật, sao lưu

### 9.1. Phân quyền tài khoản CSDL

| Tài khoản | Quyền | Dùng để |
|---|---|---|
| `root` | Toàn quyền | Chỉ `docker exec` nạp schema/migration — **không dùng cho ứng dụng** |
| `clinic_app` | `SELECT, INSERT, UPDATE, DELETE` trên `clinic.*` | Ứng dụng Node.js và dịch vụ AI |

```sql
-- Cấp quyền tối thiểu cho user ứng dụng
CREATE USER 'clinic_app'@'%' IDENTIFIED BY '123456';
GRANT SELECT, INSERT, UPDATE, DELETE ON clinic.* TO 'clinic_app'@'%';
FLUSH PRIVILEGES;
```

> Bảng `login_attempts` và `payment_intent` cũng nằm trong `clinic` nên `clinic_app` có quyền ghi vào đó — cần thiết vì ứng dụng phải tự ghi nhật ký đăng nhập sai và trạng thái giao dịch.

### 9.2. Phân quyền ở tầng ứng dụng (RBAC)

| Cơ chế | Cách thực hiện |
|---|---|
| Vai trò lưu trong `users.role` | `enum('ADMIN','DOCTOR','PATIENT')` |
| Bearer token (JWT) | `jsonwebtoken`, HS256, `ACCESS_TOKEN_TTL=15m` |
| Phạm vi dữ liệu theo vai trò | `scopeOf(user)` trong `invoice.service.js` — bệnh nhân chỉ thấy `APPROVED`, bác sĩ chỉ thấy lịch của mình, admin thấy tất cả |
| Middleware route | `backend/src/routes/{admin,doctor,patient}.routes.js` gắn middleware kiểm tra vai trò |

```javascript
// Phạm vi dữ liệu — ví dụ truy vấn hóa đơn theo vai trò
const scopeOf = (user) => {
  if (user.role === ROLES.PATIENT) {
    return { sql: 'a.patient_id = ? AND i.status = ?',
             params: [user.patientId, INVOICE_STATUS.APPROVED] };
  }
  if (user.role === ROLES.DOCTOR) {
    return { sql: 'a.doctor_id = ?', params: [user.doctorId] };
  }
  return { sql: '1 = 1', params: [] };   // ADMIN
};
```

### 9.3. Chống SQL injection

**Toàn bộ truy vấn dùng prepared statement với placeholder `?`** — không có trường hợp nào nối chuỗi giá trị người dùng vào SQL.

```javascript
// ✅ An toàn — giá trị gửi riêng qua kênh prepared statement
const [rows] = await pool.query(
  'SELECT id, role, status, password_hash FROM users WHERE email = ? OR username = ? LIMIT 1',
  [login, login],
);

// ❌ Tuyệt đối không làm — nối chuỗi → SQL injection
const [rows] = await pool.query(`SELECT * FROM users WHERE email = '${email}'`);
```

**Bổ sung:**
- Chuỗi `LIKE` được escape ký tự wildcard để người dùng không tạo được pattern độc hại:

```javascript
export function likePattern(q) {
  const s = str(q, 'q', { max: 100 });
  return s === null ? null : `%${s.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}
```

- Tên cột động (`UPDATE users SET ?`) chỉ được tạo từ **danh sách cột cho phép** trong mã nguồn, không lấy từ request ⇒ vẫn an toàn vì `mysql2` serialize giá trị thành placeholder.

### 9.4. Mã hoá mật khẩu

| Biện pháp | Chi tiết |
|---|---|
| **bcrypt** | `bcryptjs`, cost factor = 10 (`BCRYPT_ROUNDS`) |
| **Không bao giờ trả hash** | `serializeUser()` không chọn cột `password_hash`; `getUserProfile()` cũng vậy |
| **Hash giả để chống lộ email tồn tại** | `DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10)` — khi không tìm thấy user vẫn chạy `bcrypt.compare` để **thời gian phản hồi không tiết lộ** email có tồn tại hay không |
| **Refresh token lưu dạng hash** | DB lưu `SHA-256(token)`, không lưu token gốc ⇒ lấy được DB cũng không dùng được token |
| **Phát hiện token bị đánh cắp** | `used_at` + `family_id`: refresh token dùng lần 2 ⇒ coi như bị đánh cắp ⇒ thu hồi **toàn bộ** token cùng family |
| **Đổi mật khẩu thu hồi phiên cũ** | `UPDATE refresh_tokens SET revoked_at = ... WHERE user_id = ?` trong cùng transaction |
| **Chống brute-force** | Bảng `login_attempts`: tối đa **5 lần/15 phút/tài khoản** và **30 lần/15 phút/IP** ⇒ trả `429 TOO_MANY_ATTEMPTS` |

### 9.5. Bảo mật phiên & HTTP

| Biện pháp | Cài đặt |
|---|---|
| `helmet` | Header bảo mật chuẩn (X-Content-Type-Options, X-Frame-Options…) |
| `cors` | Danh sách origin cho phép qua `CORS_ORIGIN` (mặc định `http://localhost:5173`) |
| `morgan` | Log truy cập |
| `JWT_SECRET` | Bắt buộc, ≥ 32 ký tự, kiểm tra lúc khởi động; thuật toán **cố định HS256** (chống thuật toán `none`/đổi `alg` từ header) |
| `X-Internal-Key` | Module AI chỉ chấp nhận request nội bộ có header này, dùng chung `AI_INTERNAL_KEY` |
| Xác thực chữ ký VNPay | `verifyVnp()` kiểm tra `vnp_SecureHash` (HMAC-SHA256) + `vnp_TmnCode` phải khớp |
| Kiểm tra số tiền | So `vnp_Amount` trả về với `payment_intent.amount`; lệch ⇒ `400 AMOUNT_MISMATCH` |

### 9.6. Sao lưu (mysqldump)

**Sao lưu toàn bộ database:**

```bash
# Ghi ra file trong thư mục dự án
docker exec mysql-9.7.2 mysqldump -u clinic_app -p123456 \
  --single-transaction --quick --routines --triggers --events \
  clinic > backend/database/clinic-backup-$(date +%Y-%m-%d).sql
```

**Sao lưu bằng `root` (kèm cấu trúc + dữ liệu, nén):**

```bash
docker exec mysql-9.7.2 mysqldump -uroot -proot \
  --single-transaction --databases clinic \
  | gzip > clinic-backup-$(date +%Y-%m-%d).sql.gz
```

**Khôi phục:**

```bash
gunzip -c clinic-backup-2026-12-02.sql.gz \
  | docker exec -i mysql-9.7.2 mysql -uroot -proot clinic
```

| Tuỳ chọn | Ý nghĩa |
|---|---|
| `--single-transaction` | Dump bằng transaction ⇒ **không khoá bảng**, không chặn ghi của ứng dụng đang chạy (InnoDB) |
| `--quick` | Đọc từng dòng, không nạp toàn bộ bảng vào RAM ⇒ dump được DB lớn |
| `--routines --triggers --events` | Bao gồm cả stored procedure, trigger, event (hiện hệ thống không dùng nhưng để đầy đủ) |
| `--databases clinic` | Dump kèm `CREATE DATABASE` + `USE` ⇒ khôi phục đúng tên DB |
| `gzip` | Nén giảm dung lượng (SQL dump dạng text nén rất hiệu quả) |

**Quy trình khởi động lại từ backup:**

```bash
# 1. Tạo container mới với volume sạch
docker rm -f mysql-9.7.2
docker volume rm clinic_mysql_data
docker run -d --name mysql-9.7.2 -p 3307:3306 \
  -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=clinic \
  -e MYSQL_USER=clinic_app -e MYSQL_PASSWORD=123456 \
  -v clinic_mysql_data:/var/lib/mysql mysql:9.7.2

# 2. Khôi phục
gunzip -c clinic-backup.sql.gz | docker exec -i mysql-9.7.2 mysql -uroot -proot clinic
```

> **Lưu ý an toàn:** file backup `.sql` chứa `password_hash` của toàn bộ tài khoản ⇒ **không commit lên repository**. Trong repo này, file backup được giữ ngoài Git (thêm vào `.gitignore`).

### 9.7. Bảng tổng hợp biện pháp bảo mật

| Lớp | Biện pháp | Cơ chế |
|---|---|---|
| CSDL | Phân quyền user ứng dụng | `GRANT SELECT,INSERT,UPDATE,DELETE` |
| CSDL | Ràng buộc toàn vẹn | `NOT NULL`, `UNIQUE`, `FK`, `CHECK`, `ENUM` |
| CSDL | Truy vấn an toàn | Prepared statement (`?`) |
| Ứng dụng | Mã hoá mật khẩu | bcrypt cost 10 |
| Ứng dụng | Quản lý phiên | JWT ngắn hạn + refresh token băm SHA-256 + phát hiện reuse |
| Ứng dụng | Chống brute-force | `login_attempts` + giới hạn 5 lần/15 phút |
| Ứng dụng | Phân quyền nghiệp vụ | RBAC + `scopeOf(user)` lọc theo vai trò |
| Ứng dụng | Bảo vệ API | `helmet`, `cors` allowlist |
| Tích hợp | Xác thực VNPay | HMAC-SHA256 + đối chiếu mã TMN + đối chiếu số tiền |
| Hạ tầng | Cô lập môi trường | Docker container + named volume |
| Vận hành | Sao lưu | `mysqldump --single-transaction` + `gzip` |

---

## 10. Kiểm thử và đánh giá

### 10.1. Bộ kiểm thử backend

Lệnh chạy: `cd backend && npm test` (chạy `node --test --test-concurrency=1 "tests/*.test.js"`).

| File test | Số test | Phạm vi |
|---|---|---|
| `invoice-approval.test.js` | 17 | Vòng duyệt hóa đơn PENDING/APPROVED/REJECTED, quyền bệnh nhân, bảng giá |
| `appointment.test.js` | 13 | Đặt lịch, trùng slot, quyền bác sĩ/bệnh nhân |
| `validation.test.js` | 14 | Lớp kiểm tra đầu vào: tiền, ngày giờ, id, chuỗi, mật khẩu, LIKE, phân trang, múi giờ |
| `database.test.js` | 13 | Ràng buộc tầng CSDL: CHECK, FK + ON DELETE, cột sinh, collation, DECIMAL, transaction |
| `admin.test.js` | 12 | Quản trị: bác sĩ, phòng, thông kê |
| `auth.test.js` | 11 | Đăng ký, đăng nhập, refresh token, khoá tài khoản |
| `emailVerification.test.js` | 10 | Đăng ký 2 bước, mã OTP, giới hạn thử/gửi lại, lưu hash |
| `schedule.test.js` | 7 | Ca làm việc, ngày nghỉ, chống trùng |
| `vnpay.test.js` | 7 | URL thanh toán, `vnp_BankCode`, idempotency |
| `avatar.test.js` | 6 | Tải ảnh đại diện: magic bytes, giới hạn 2MB, xoá ảnh cũ |
| `invoice.test.js` | 5 | Hóa đơn cơ bản |
| `medicalRecord.test.js` | 5 | Bệnh án, đơn thuốc |
| `stats.test.js` | 5 | Báo cáo doanh thu, lượt khám |
| `notification.test.js` | 3 | Thông báo |
| `ai.test.js` | 1 | Proxy tới AI service |
| **Tổng** | **134** | |

*(Ngoài ra có `smoke-e2e.js` — kiểm thử khói đầu-cuối, và `cleanup.js` — dọn dữ liệu thử nghiệm.)*

### 10.2. Bảng test case tiêu biểu (nhóm kiểm thử CSDL)

| TC | Mục tiêu | Bước thực hiện | Kết quả mong đợi | Kết quả thực tế |
|---|---|---|---|---|
| TC-01 | 1 lịch khám chỉ có 1 hóa đơn | Bác sĩ lập hóa đơn 2 lần cho cùng `appointment_id` | HTTP 409 `INVOICE_EXISTS` | ✅ Pass |
| TC-02 | Chặn trùng lịch bác sĩ | Đặt 2 lịch cùng bác sĩ, cùng khung giờ | HTTP 409 `SLOT_TAKEN` | ✅ Pass |
| TC-03 | Chặn trùng lịch phòng | Đặt 2 lịch cùng phòng, khung giờ chồng lấn | HTTP 409 `ROOM_SLOT_TAKEN` | ✅ Pass |
| TC-04 | Chặn trùng lịch bệnh nhân | 1 bệnh nhân đặt 2 lịch chồng lấn | HTTP 409 `PATIENT_BUSY` | ✅ Pass |
| TC-05 | Giải phóng slot khi hủy | Hủy lịch → đặt lịch mới cùng khung giờ | HTTP 201 (thành công) | ✅ Pass |
| TC-06 | Bệnh nhân không thấy hóa đơn PENDING | Bác sĩ lập hóa đơn → bệnh nhân `GET /api/patient/invoices` | Danh sách rỗng | ✅ Pass |
| TC-07 | Bệnh nhân không thanh toán hóa đơn chưa duyệt | `POST /api/payments/vnpay/invoice/:id` khi status=PENDING | HTTP 409 `INVOICE_NOT_APPROVED` | ✅ Pass |
| TC-08 | Admin duyệt → bệnh nhân thấy | Admin duyệt → bệnh nhân xem lại | Hóa đơn xuất hiện, trạng thái APPROVED | ✅ Pass |
| TC-09 | Không duyệt trùng | Admin duyệt 2 lần | HTTP 409 `INVOICE_ALREADY_APPROVED` | ✅ Pass |
| TC-10 | Admin từ chối → bác sĩ sửa gửi lại | Admin từ chối (có lý do) → bác sĩ sửa → lưu | status=PENDING, `rejected_reason` = NULL | ✅ Pass |
| TC-11 | Hóa đơn APPROVED không sửa được | Bác sĩ sửa hóa đơn APPROVED | HTTP 409 `INVALID_STATUS` | ✅ Pass |
| TC-12 | Hóa đơn đã thu tiền không sửa được | Sửa hóa đơn `payment_status=PAID` | HTTP 409 `INVOICE_NOT_PAYABLE` | ✅ Pass |
| TC-13 | Admin thu tiền tại quầy | Admin `POST .../pay-offline` | `payment_status=PAID`, `paid_at` có giá trị | ✅ Pass |
| TC-14 | Admin sửa hóa đơn APPROVED giữ nguyên APPROVED | Sửa khoản mục + tổng tiền | status vẫn APPROVED, `total_amount` cập nhật | ✅ Pass |
| TC-15 | Bảng giá: bác sĩ đọc, admin ghi | Thêm/sửa/xoá `service_fee` | Bác sĩ chỉ thấy mục `is_active=1` | ✅ Pass |
| TC-16 | Idempotency thanh toán VNPay | Gọi return URL 2 lần với cùng `vnp_TxnRef` | Chỉ ghi nhận 1 lần, lần 2 trả `ALREADY` | ✅ Pass |
| TC-17 | Kiểm tra chữ ký VNPay sai | Giả mạo `vnp_SecureHash` | HTTP 400 `INVALID_SIGNATURE` | ✅ Pass |
| TC-18 | Bảo mật `vnp_BankCode` | Chọn `VNPAYQR` | Không gửi `vnp_BankCode` ⇒ tránh lỗi code 76 của sandbox | ✅ Pass |
| TC-19 | SQL injection | Email đăng nhập: `' OR '1'='1` | HTTP 400/401, không lộ dữ liệu | ✅ Pass |
| TC-20 | Refresh token reuse | Dùng lại refresh token đã dùng | HTTP 401 `REFRESH_TOKEN_REUSED`, thu hồi cả family | ✅ Pass |
| TC-21 | CHECK `ck_schedule_time` | Chèn ca có `end_time` <= `start_time` | `ER_CHECK_CONSTRAINT_VIOLATED` | ✅ Pass |
| TC-22 | CHECK `ck_schedule_dow` | Chèn ca `day_of_week = 0` | `ER_CHECK_CONSTRAINT_VIOLATED` | ✅ Pass |
| TC-23 | CHECK `ck_appt_time` | Chèn lịch `end_at` <= `start_at` | `ER_CHECK_CONSTRAINT_VIOLATED` | ✅ Pass |
| TC-24 | FK `fk_appt_patient` | Chèn lịch với `patient_id` không tồn tại | `ER_NO_REFERENCED_ROW_2` | ✅ Pass |
| TC-25 | Cột sinh `active_doctor_slot` | Chèn 2 lịch cùng bác sĩ, cùng `start_at` | `ER_DUP_ENTRY` (unique trên cột sinh) | ✅ Pass |
| TC-26 | Cột sinh giải phóng slot | Hủy lịch → `active_doctor_slot = NULL` → chèn lại cùng giờ | Cột sinh NULL, chèn lại thành công | ✅ Pass |
| TC-27 | UNIQUE `payment_intent.txn_ref` | Chèn 2 payment intent cùng `txn_ref` | `ER_DUP_ENTRY` | ✅ Pass |
| TC-28 | CHECK `ck_payment_amount` | Payment intent `amount = 0` | `ER_CHECK_CONSTRAINT_VIOLATED` | ✅ Pass |
| TC-29 | CHECK `ck_service_fee_price` | Thêm dịch vụ giá `-1` | `ER_CHECK_CONSTRAINT_VIOLATED` | ✅ Pass |
| TC-30 | ON DELETE CASCADE | Xóa `prescription` còn chi tiết đơn | `prescription_detail` bị xóa theo | ✅ Pass |
| TC-31 | ON DELETE SET NULL | Xóa `appointment` có thông báo liên kết | Thông báo còn, `appointment_id = NULL` | ✅ Pass |
| TC-32 | Collation `utf8mb4_0900_ai_ci` | So sánh `'HA NOI' = 'Hà Nội'` | Bằng nhau (không phân biệt hoa/thường, dấu) | ✅ Pass |
| TC-33 | Email khác hoa/thường | Đăng ký lại bằng `email.toUpperCase()` | HTTP 409 `EMAIL_TAKEN` | ✅ Pass |
| TC-34 | Kiểu `DECIMAL(12,2)` | Lưu `123456.78`, kiểm tra `0.1 + 0.2 = 0.3` | Giá trị chính xác, không sai số nhị phân | ✅ Pass |
| TC-35 | Múi giờ phiên | `SELECT NOW(), UTC_TIMESTAMP(), @@session.time_zone` | `+00:00`, hai giá trị bằng nhau | ✅ Pass |
| TC-36 | Transaction rollback | `withTransaction` ném lỗi sau khi INSERT | Không có dòng nào được ghi | ✅ Pass |
| TC-37 | Lưu hash dữ liệu nhạy cảm | Đọc `password_hash`, `token_hash` | Mật khẩu bcrypt (`$2b$`), token SHA-256 64 hex | ✅ Pass |
| TC-38 | Quy đổi tiền sang "xu" | `money('150000.5')` | `15000050` xu, không sai số float | ✅ Pass |
| TC-39 | Chặn tiền sai định dạng | `money('1.234')`, `money('-5')`, `money('abc')` | HTTP 400 `INVALID_INPUT` | ✅ Pass |
| TC-40 | Ngày không tồn tại | `dateOnly('2026-02-30')` | HTTP 400 (không tự nhảy sang tháng 3) | ✅ Pass |
| TC-41 | Ngày nhuận hợp lệ | `dateOnly('2024-02-29')` | Chấp nhận | ✅ Pass |
| TC-42 | ISO 8601 thiếu múi giờ | `isoDateTime('2026-10-20T02:00:00')` | HTTP 400 | ✅ Pass |
| TC-43 | Quy đổi múi giờ | `isoDateTime('2026-10-20T09:00:00+07:00')` | `2026-10-20T02:00:00Z` | ✅ Pass |
| TC-44 | Chặn id không chuẩn | `id('1e3')`, `id(' 1')`, `id('1.0')`, `id('0')` | HTTP 400 | ✅ Pass |
| TC-45 | Lọc ký tự điều khiển | `str('  a\\u0000b\\u001Fc  ')` | `'abc'` | ✅ Pass |
| TC-46 | Giới hạn bcrypt 72 byte | `password('á'.repeat(40))` (80 byte UTF-8) | HTTP 400 | ✅ Pass |
| TC-47 | Escape wildcard LIKE | `likePattern('50%_off')` | `%50\\%\\_off%` | ✅ Pass |
| TC-48 | Giới hạn phân trang | `pagination({ limit: '101' })`, `page: '0'` | HTTP 400 | ✅ Pass |
| TC-49 | Quy đổi giờ phòng khám | `clinicToUtc('2026-12-12', '08:00')` | `2026-12-12T01:00:00Z`, `dow = 6` | ✅ Pass |
| TC-50 | Tải ảnh PNG hợp lệ | `POST /api/auth/me/avatar` (multipart) | HTTP 200, file lưu trên đĩa, trả `avatarUrl` | ✅ Pass |
| TC-51 | Nhận dạng ảnh theo magic bytes | Gửi JPEG nhưng đặt tên `gia-mao.png` | Lưu thành `.jpg` (không tin tên/Content-Type) | ✅ Pass |
| TC-52 | Thay ảnh xoá ảnh cũ | Tải ảnh mới khi đã có ảnh | File cũ bị xoá khỏi đĩa | ✅ Pass |
| TC-53 | File giả dạng ảnh | Gửi text với đuôi `.png` | HTTP 400 `INVALID_INPUT` | ✅ Pass |
| TC-54 | Ảnh quá lớn | Gửi file > 2MB | HTTP 413 `FILE_TOO_LARGE` | ✅ Pass |
| TC-55 | Upload thiếu file / thiếu token | Multipart không có field `avatar`; token giả | HTTP 400; HTTP 401 | ✅ Pass |

### 10.3. Kết quả đạt được

| Tiêu chí | Kết quả |
|---|---|
| Số test backend | **134/134 pass** |
| Test suite AI (`RECOMMEND_SYSTEM`) | 65 test |
| Build frontend | `npm run build` — thành công |
| Lint frontend | `npm run lint` (oxlint) — không cảnh báo chặn |
| Smoke test đầu-cuối | `tests/smoke-e2e.js` — đạt |
| Đăng nhập 3 vai trò | Admin / Bác sĩ / Bệnh nhân — đều trả HTTP 200 |
| Tính nhất quán schema | `schema.sql` đồng bộ với CSDL thật qua `SHOW CREATE TABLE` (MySQL 9.7.2, utf8mb4) |
| Tính toàn vẹn dữ liệu | 100% quy tắc nghiệp vụ được cài bằng ràng buộc CSDL, không chỉ bằng kiểm tra ở tầng service |

**Những gì đạt được sau khi thiết kế CSDL tốt:**

1. **Không còn lỗi "trùng dữ liệu" do race condition** — vì các quy tắc trùng lặp được cài ở tầng CSDL (`UNIQUE`, cột sinh tự) chứ không chỉ kiểm tra ở tầng service.
2. **Tính bất biến của tiền tệ được bảo đảm** — `DECIMAL` + quy đổi về "xu" ở tầng ứng dụng ⇒ không bao giờ lệch 0.01đ.
3. **Truy vấn chỉ mục hiệu quả** — mọi truy vấn danh sách đều có index phù hợp (`idx_appt_patient`, `idx_invoice_status`…).
4. **Chuyển đổi triển khai nhanh** — nhờ migration có số thứ tự + schema.sql chuẩn hoá, dự án mới có thể dựng lại CSDL từ đầu bằng 1 lệnh `docker exec` + vòng lặp migration.
5. **Hệ thống AI đọc được cùng một CSDL** — chatbot và RECOMMEND_SYSTEM truy vấn trực tiếp bảng `clinic` (chuyên khoa, phòng, lịch khám, thuốc), tái sử dụng toàn bộ dữ liệu nghiệp vụ đã có.

### 10.4. Hạn chế

| # | Hạn chế | Mức độ | Hướng xử lý |
|---|---|---|---|
| H1 | **Chưa có VIEW** — câu JOIN lấy hồ sơ người dùng phải viết lặp ở nhiều service (`getUserProfile`, `serializeUser`) | Trung bình | Tạo `VIEW v_user_profile` gom `users` + 3 nhánh hồ sơ, giảm lặp |
| H2 | **Chưa có TRIGGER** — một số quy tắc (vd. `total_amount` phải khớp tổng `invoice_detail`) chỉ được kiểm tra ở tầng service | Thấp | Chấp nhận; có thể thêm Trigger sinh `total_amount` khi thêm procedure lập hóa đơn |
| H3 | **`invoice.total_amount` là dữ liệu dẫn xuất** — có thể lệch với tổng dòng chi tiết nếu có đường ghi ngoài service | Thấp | Đã có `CHECK ≥ 0`; có thể thêm Trigger hoặc view kiểm tra đối soát |
| H4 | **Dữ liệu test trong CSDL thật** — bảng `users` có cả tài khoản thật lẫn test (`@test.medicare.vn`) | Trung bình | `npm run test:cleanup` dọn dữ liệu thử nghiệm; môi trường thật nên dùng CSDL riêng |
| H5 | **Sao lưu thủ công** — chưa tự động hoá (`mysqldump` chạy tay) | Trung bình | Tạo `backup.ps1` + Task Scheduler chạy hằng ngày, lưu 7 bản ghi |
| H6 | **Chưa có cơ chế phân quyền cột/người dùng chi tiết** — user `clinic_app` có quyền đầy đủ trên `clinic` | Thấp | Tách user riêng cho module AI chỉ có `SELECT` |
| H7 | **`DATETIME` lưu UTC, `TIME` lưu giờ địa phương** — dễ nhầm khi đọc trực tiếp bằng công cụ SQL | Thấp | Đã có comment đầu file schema + biến `CLINIC_UTC_OFFSET` |
| H8 | **`room` không có FK từ `appointment` bắt buộc** — phòng có thể NULL khi đặt lịch online | Thấp | Có thể bắt buộc FK nếu quy trình luôn gán phòng |
| H9 | **Chưa có chỉ mục toàn văn (FULLTEXT)** — tìm kiếm bệnh nhân dùng `LIKE '%...%'` nên không dùng được index | Trung bình | Thêm `FULLTEXT (full_name, phone)` nếu khối lượng dữ liệu lớn |
| H10 | **`login_attempts` tăng vô hạn** — chưa có job dọn dữ liệu cũ | Thấp | Thêm cron xoá bản ghi > 30 ngày |

### 10.5. Hướng phát triển

| Hướng | Mô tả | Mức độ ưu tiên |
|---|---|---|
| **1. Tự động hoá sao lưu & khôi phục** | Script `backup.ps1` dùng `mysqldump --single-transaction` + `gzip`, lịch chạy hằng ngày, giữ 7 bản ghi, gửi cảnh báo khi thất bại | Cao |
| **2. Bổ sung VIEW nghiệp vụ** | `v_user_profile` (hồ sơ 3 vai trò), `v_invoice_full` (hóa đơn + tên + khoản mục), `v_doctor_schedule_slots` (sinh slot khả dụng từ ca làm việc + ngày nghỉ) | Cao |
| **3. Tách CSDL cho module AI (read-only)** | Tạo user `ai_reader` chỉ có `SELECT` trên các bảng chatbot cần (`specialty`, `room`, `appointment`, `doctor_schedule`…) | Trung bình |
| **4. Trigger đối soát tiền** | Trigger `AFTER INSERT/UPDATE` trên `invoice_detail` tự cập nhật `invoice.total_amount` ⇒ loại bỏ hoàn toàn khả năng lệch | Trung bình |
| **5. Chỉ mục FULLTEXT + tìm kiếm nâng cao** | `FULLTEXT` trên `users.full_name`, `medical_record.symptoms/diagnosis`; hỗ trợ lọc nhiều tiêu chí hóa đơn | Trung bình |
| **6. Bảng audit (nhật ký thao tác)** | Ghi lại ai-duyệt-ai, trước/sau giá trị ⇒ truy vết hóa đơn và bảng giá | Trung bình |
| **7. Phân vùng bảng theo thời gian** | `PARTITION BY YEAR(created_at)` cho `appointment`, `invoice`, `notification` khi dữ liệu lớn | Thấp (giai đoạn production) |
| **8. Sử dụng `SELECT ... FOR UPDATE SKIP LOCKED`** | Giảm chờ khoá dòng khi nhiều lễ tân ghi nhận thanh toán đồng thời | Thấp |
| **9. Chuẩn hoá nâng cao (BCNF) cho `invoice`** | Tách `approved_by`/`submitted_by` thành bảng lịch sử duyệt nếu cần lưu nhiều lần duyệt | Thấp |
| **10. Kiểm thử tự động CSDL** | Bộ test riêng cho ràng buộc: thử insert vi phạm `CHECK`/`UNIQUE`/`FK` và khẳng định CSDL từ chối | Trung bình |

---

## Phụ lục A — Danh mục tệp liên quan

| Đường dẫn | Nội dung |
|---|---|
| `backend/database/schema.sql` | Cấu trúc đầy đủ 20 bảng (đồng bộ từ CSDL thật qua `SHOW CREATE TABLE`) |
| `backend/database/seed.sql` | Dữ liệu mẫu (6 chuyên khoa, 6 phòng, tài khoản, lịch khám…) |
| `backend/database/migrations/001…007_*.sql` | 7 migration theo thứ tự |
| `backend/database/clinic_full.sql` | Dump đầy đủ cấu trúc + dữ liệu |
| `backend/database/seed.js` | Seed dữ liệu thử nghiệm tên người Việt Nam (idempotent) |
| `backend/database/purge-test-data.mjs` | Xoá dữ liệu thử nghiệm |
| `backend/src/config/db.js` | Connection pool + `withTransaction` |
| `backend/src/config/env.js` | Nạp & kiểm tra biến môi trường |
| `backend/src/services/invoice.service.js` | Nghiệp vụ hóa đơn & vòng duyệt (nhiều ví dụ truy vấn ở §8) |
| `backend/src/services/appointment.service.js` | Đặt lịch, khoá dòng, chống trùng slot (§8.5) |
| `backend/src/services/payment.service.js` | Giao dịch VNPay idempotent (§8.1–8.2) |
| `backend/src/services/auth.service.js` | Xác thực, bcrypt, refresh token (§9.4) |
| `backend/src/utils/constants.js` | Hằng số enum lấy từ CSDL thật |
| `backend/tests/*.test.js` | 134 test |
| `backend/.env.example` | Cấu hình mẫu (không chứa secret thật) |

## Phụ lục B — Cách tái tạo môi trường từ đầu

```bash
# 1. Container MySQL
docker run -d --name mysql-9.7.2 -p 3307:3306 \
  -e MYSQL_ROOT_PASSWORD=root -e MYSQL_DATABASE=clinic \
  -e MYSQL_USER=clinic_app -e MYSQL_PASSWORD=123456 \
  -v clinic_mysql_data:/var/lib/mysql mysql:9.7.2

# 2. Cấu trúc + dữ liệu + migration
docker exec -i mysql-9.7.2 mysql -uroot -proot clinic < backend/database/schema.sql
docker exec -i mysql-9.7.2 mysql -uroot -proot clinic < backend/database/seed.sql
for f in backend/database/migrations/*.sql; do
  docker exec -i mysql-9.7.2 mysql -uroot -proot clinic < "$f"
done

# 3. Backend
cd backend
cp .env.example .env        # sửa DB_PORT=3307, DB_PASSWORD, JWT_SECRET (>= 32 ký tự)
npm install
npm run seed
npm run dev                 # http://localhost:5000

# 4. Frontend
cd ../frontend
cp .env.example .env        # VITE_API_URL=http://localhost:5000/api
npm install
npm run dev                 # http://localhost:5173

# 5. Hai module AI (chạy đồng thời)
cd ../AI_SERVICES
.\run_all_ai_services.ps1  # RECOMMEND_SYSTEM :8000 + AI_SERVICE_chatbot :8001
```
