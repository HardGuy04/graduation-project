# BÁO CÁO: LUỒNG HOẠT ĐỘNG VÀ KỸ THUẬT BACKEND

> **Dự án:** MediCare Hub — Hệ thống quản lý phòng khám ngoại trú  
> **Phạm vi:** Backend REST API, tương tác với MySQL, cổng thanh toán VNPay và hai dịch vụ AI Python  
> **Stack chính:** Node.js + Express 5 (ESM), MySQL 9.7.2, Python/FastAPI, Docker  
> **Nguồn tham chiếu:** `backend/src/**`, `backend/database/schema.sql`, `backend/database/migrations/*.sql`, `backend/tests/*.test.js`

---

## 1. Tổng quan kiến trúc backend

### 1.1. Vai trò của backend trong hệ thống

Backend là lớp trung tâm điều phối toàn bộ nghiệp vụ của phòng khám. Frontend (React/Vite) không truy cập trực tiếp cơ sở dữ liệu, cổng thanh toán hay mô hình AI mà chỉ gọi REST API tại `http://localhost:5000/api`. Backend đảm nhiệm:

- Xác thực danh tính, phân quyền theo vai trò `PATIENT`, `DOCTOR`, `ADMIN`.
- Kiểm tra và chuẩn hóa dữ liệu đầu vào trước khi chạm cơ sở dữ liệu.
- Thực thi các giao dịch nghiệp vụ có tính nguyên tử (đặt lịch, hủy lịch, lưu bệnh án, lập hóa đơn, thanh toán).
- Kiểm soát truy cập dữ liệu nhạy cảm theo từng vai trò.
- Kết nối tới hai dịch vụ AI độc lập và giao tiếp cổng thanh toán VNPay.
- Chạy các tác vụ nền: nhắc lịch hẹn và tự đóng lịch quá hạn.
- Cung cấp thống kê, báo cáo doanh thu và quản lý lương bác sĩ.

### 1.2. Mô hình phân tầng

Backend tổ chức theo mô hình phân tầng rõ ràng, mỗi tầng có trách nhiệm riêng:

| Tầng | Thư mục | Trách nhiệm chính |
|---|---|---|
| Cấu hình | `src/config/` | Nạp biến môi trường, khởi tạo connection pool, cấu hình địa chỉ dịch vụ AI và SMTP |
| Định tuyến | `src/routes/` | Khai báo endpoint, gắn middleware `authenticate`, `authorize`, `upload` |
| Middleware | `src/middlewares/` | Xác thực JWT, kiểm tra vai trò, upload ảnh, xử lý lỗi tập trung |
| Controller | `src/controllers/` | Đọc `req`, gọi service, đóng gói response HTTP |
| Service | `src/services/` | Chứa toàn bộ logic nghiệp vụ, validation và truy vấn SQL |
| Tiện ích | `src/utils/` | Validate, JWT, hằng số, định dạng response, `AppError`, tiện ích timezone |
| Khởi tạo | `src/app.js`, `src/server.js` | Cài đặt middleware toàn cục, lộ trình API, khởi động job nền và graceful shutdown |

Luồng xử lý tổng quát:

```text
Client → Express middleware → Router → Controller → Service → MySQL / AI / VNPay
                                      ↓
                              Response chuẩn:
                        { data } / { data, pagination } / { error: { code, message } }
```

Cách tổ chức này mang lại ba lợi ích rõ rệt: logic nghiệp vụ không bị trộn vào handler HTTP; có thể tái sử dụng service cho nhiều endpoint khác nhau; và khi cần viết test, test nhắm trực tiếp vào service hoặc API mà không phải dựng lại toàn bộ ứng dụng.

### 1.3. Cổng và các thành phần bên ngoài

| Thành phần | Địa chỉ mặc định | Vai trò |
|---|---|---|
| Backend API | `:5000` | REST API chính, phục vụ file avatar tại `/uploads/avatars` |
| Frontend | `:5173` | Ứng dụng React/Vite, được phép trong CORS |
| MySQL | `:3306` / `:3307` | Cơ sở dữ liệu `clinic`, chạy trong Docker, engine InnoDB |
| RECOMMEND_SYSTEM | `:8000` | CDSS: dự đoán bệnh và tra cứu phác đồ thuốc |
| AI_SERVICE_chatbot | `:8001` | Chatbot tư vấn, giải đáp thắc mắc theo vai trò |
| Resend/Brevo/SendGrid | SMTP | Gửi mã OTP xác thực email |
| VNPay sandbox | `sandbox.vnpayment.vn` | Tạo URL thanh toán và nhận callback IPN/Return |

---

## 2. Các luồng hoạt động chính của backend

### 2.1. Luồng đăng ký, xác thực email OTP và đăng nhập

#### 2.1.1. Đăng ký tài khoản bệnh nhân

1. Client gửi `POST /api/auth/register` với email, mật khẩu, họ tên, điện thoại và thông tin bệnh nhân.
2. `auth.service.register()` gọi `parseAccountInput()` và `parsePatientInput()` để chuẩn hóa email, username, mật khẩu, ngày sinh, giới tính và địa chỉ.
3. Trong một transaction, `insertPatientAccount()`:
   - Băm mật khẩu bằng `bcrypt.hash(..., 10)`.
   - Chèn dòng `users` với `role = 'PATIENT'` và `email_verified_at = NULL`.
   - Chèn dòng `patient` liên kết bằng `user_id`.
   - Gọi `issueCode(..., { freshUser: true })` để tạo mã OTP.
4. Transaction **commit trước khi gửi email**. Nếu SMTP lỗi, tài khoản vẫn tồn tại và người dùng có thể bấm “Gửi lại mã”.
5. API trả `202` với thông tin `verificationRequired: true`, **không trả access token và không trả mã OTP**.

Điểm đáng chú ý: hệ thống không thực hiện `SELECT` để kiểm tra email trùng trước khi insert. Unique index `uq_users_email` và `uq_users_username` đảm bảo tính duy nhất ở mức cơ sở dữ liệu; lỗi `ER_DUP_ENTRY` được dịch thành `409 EMAIL_TAKEN` hoặc `USERNAME_TAKEN`. Cách này tránh được race condition khi hai request đăng ký cùng email đến gần như đồng thời.

#### 2.1.2. Tạo, gửi và kiểm tra mã OTP

Mã OTP là chuỗi 6 chữ số được tạo bằng `crypto.randomInt()`, tức bộ sinh số ngẫu nhiên an toàn mật mã học của Node.js. Cơ sở dữ liệu **không lưu mã thô** mà lưu:

```text
HMAC_SHA256(JWT_SECRET, userId + ":" + code)
```

Cách lưu này giúp:

- Kẻ đọc được bảng `email_verification` cũng không biết mã OTP.
- Mã của user A không thể dùng cho user B vì `userId` nằm trong đầu vào hash.
- Không cần khóa riêng hay thuật toán băm chậm như bcrypt cho mã chỉ dùng một lần và có TTL ngắn.

Chính sách bảo mật của OTP:

| Tham số | Giá trị mặc định | Tác dụng |
|---|---|---|
| `OTP_TTL_MINUTES` | 10 phút | Mã hết hạn sau 10 phút |
| `OTP_MAX_ATTEMPTS` | 5 lần | Quá 5 lần nhập sai thì khóa mã, kể cả nhập đúng ở lần sau |
| `OTP_RESEND_SECONDS` | 60 giây | Chống gửi lại mã liên tục |
| `OTP_MAX_PER_HOUR` | 5 lần | Giới hạn số mã gửi trong một giờ |

Luồng `verify-email`:

1. Tra cứu bản ghi OTP mới nhất của user, kiểm tra `consumed_at`, `expires_at`, số lần thử.
2. So sánh hash của mã người dùng nhập với hash trong database.
3. Nếu sai, tăng `attempts` **bằng câu lệnh `UPDATE` riêng outside transaction** rồi ném lỗi. Việc này sửa lỗi từng gặp: nếu tăng `attempts` bên trong `withTransaction()`, ngoại lệ `INVALID_CODE` sẽ gây rollback và bộ đếm không bao giờ tăng.
4. Nếu đúng, dùng `UPDATE ... WHERE consumed_at IS NULL AND attempts < ?` và kiểm tra `affectedRows === 1` để đảm bảo mã chỉ tiêu thụ một lần dù có hai request đồng thời.
5. Cập nhật `users.email_verified_at = UTC_TIMESTAMP()`.

`resend-otp` luôn trả response thành công dù email không tồn tại, nhằm không lộ thông tin tài khoản. Ở môi trường production, backend bắt buộc phải có cấu hình SMTP, nếu thiếu thì dừng ngay lúc khởi động.

#### 2.1.3. Gửi mail qua SMTP

`mail.service.js` dùng `nodemailer` với cấu hình lấy hoàn toàn từ biến môi trường, nên có thể đổi provider mà không sửa code:

```text
Resend   : SMTP_HOST=smtp.resend.com        SMTP_PORT=587  SMTP_USER=resend   SMTP_PASS=<API key>
Brevo    : SMTP_HOST=smtp-relay.brevo.com   SMTP_PORT=587  SMTP_USER=<email>  SMTP_PASS=<SMTP key>
SendGrid : SMTP_HOST=smtp.sendgrid.net      SMTP_PORT=587  SMTP_USER=apikey   SMTP_PASS=<API key>
```

Mã OTP **không bao giờ được in ra console** và không nằm trong response API. Địa chỉ thuộc miền test (`@test.medicare.vn`, `@example.com`) được ghi vào `uploads/dev-mail.log` để test tự động đọc mã; log này chỉ tồn tại khi không phải production và không chứa email người dùng thật.

#### 2.1.4. Đăng nhập và phiên đăng nhập

```text
POST /api/auth/login
  → kiểm tra giới hạn 15 phút (tối đa 5 lần/account, 30 lần/IP)
  → truy user theo email hoặc username
  → bcrypt.compare(password, hash thật hoặc DUMMY_HASH)
  → kiểm tra trạng thái ACTIVE và email_verified_at
  → transaction: phát access token + refresh token
```

Hai kỹ thuật đáng chú ý:

- **DUMMY_HASH:** khi email không tồn tại, hệ thống vẫn so khớp với một hash bcrypt giả. Thời gian phản hồi vì thế gần như không khác trường hợp email đúng nhưng sai mật khẩu, làm suy yếu tấn công dò email bằng timing.
- **Thứ tự kiểm tra:** trạng thái khóa và email chưa xác thực chỉ được báo **sau khi mật khẩu đúng**. Người đoán mò không thể biết một email có tồn tại hay bị khóa hay không.

Access token là JWT HS256, thời hạn mặc định 15 phút, chỉ chứa `sub` và `role`. Refresh token là chuỗi ngẫu nhiên 32 byte, database chỉ giữ `SHA-256(token)`. Mỗi lần refresh dùng một `UPDATE ... WHERE used_at IS NULL AND revoked_at IS NULL`; nếu `affectedRows !== 1` mà token đã được dùng, toàn bộ `family_id` bị thu hồi — đây là cơ chế phát hiện tái sử dụng refresh token (reuse detection). Lỗi được ném **sau khi commit** để hành động thu hồi không bị rollback.

`authenticate` không tin hoàn toàn vào `role` trong JWT: middleware đọc lại user từ database theo `payload.sub`, kiểm tra `status = ACTIVE`, rồi gắn `req.user = { id, role, doctorId, patientId, adminId }`. Nhờ đó, tài khoản bị khóa mất quyền ngay cả khi token cũ vẫn còn hạn.

---

### 2.2. Luồng đặt lịch khám và khóa slot

Đây là luồng phức tạp nhất vì phải xử lý đồng thời nhiều request tranh chấp cùng một khung giờ.

#### 2.2.1. Kiểm tra đầu vào

`parseBooking()` đảm bảo:

- `doctorId`, `patientId`, `roomId` là số nguyên dương.
- `startAt`/`endAt` là ISO datetime có múi giờ, quy đổi sang UTC, chỉ tính đến phút.
- Thời gian bắt đầu không được ở quá khứ và không quá `MAX_DAYS_AHEAD` ngày.
- Một lượt khám không vượt quá `MAX_DURATION_MIN` phút.
- Với bệnh nhân, `patientId` **luôn lấy từ `req.user.patientId`**, tuyệt đối không đọc từ body. Điều này ngăn lỗi `patientId` âm/`undefined` từng xuất hiện và ngăn bệnh nhân đặt lịch cho người khác.

#### 2.2.2. Transaction và kiểm soát đồng thời

Toàn bộ thao tác nằm trong `withTransaction()`:

1. `SELECT ... FOR UPDATE` dòng bác sĩ, phòng (nếu có) và bệnh nhân để khóa các dòng này trong transaction.
2. `findCoveringSchedule()` tìm ca làm việc chứa khung giờ; nếu client không gửi `endAt`, thời gian kết thúc được suy từ `slot_duration` của ca.
3. `assertShiftNotFull()` đảm bảo ca chưa vượt sĩ số.
4. `assertNoOverlap()` kiểm tra chồng lấn theo ba chiều: bác sĩ, phòng và bệnh nhân.
5. Insert dòng `appointment`. Trạng thái là `CONFIRMED` nếu admin/lễ tân đặt hộ, `PENDING` nếu bệnh nhân tự đặt.
6. Ghi thông báo trong **cùng transaction** thông qua `notify(conn, ...)`.

Tầng cơ sở dữ liệu còn có hàng rào cuối cùng: hai cột sinh `active_doctor_slot` và `active_room_slot`:

```sql
active_doctor_slot GENERATED ALWAYS AS (
  IF(status IN ('CANCELLED','NO_SHOW'), NULL, CONCAT(doctor_id, '_', start_at))
) STORED
```

Hai cột này có `UNIQUE KEY`. MySQL cho phép nhiều giá trị `NULL`, nên khi lịch bị hủy hoặc `NO_SHOW`, slot tự động được trả lại; ngược lại, hai lịch hoạt động cùng bác sĩ cùng thời điểm sẽ bị database từ chối. Lỗi `ER_DUP_ENTRY` được `translateDbError()` đổi thành `409 SLOT_TAKEN` hoặc `ROOM_SLOT_TAKEN`.

Kết hợp `FOR UPDATE` (khóa logic trong transaction) và generated unique column (ràng buộc vật lý tại storage engine) giúp hệ thống vừa thân thiện với người dùng (thông báo lỗi rõ ràng) vừa không bao giờ lọt slot trùng dù có nhiều tiến trình API cùng chạy.

#### 2.2.3. Chuyển trạng thái và thông báo

Các chuyển trạng thái được thực hiện bằng `UPDATE ... WHERE status IN (...)`, kiểm tra `affectedRows`:

| Hành động | Endpoint | Từ trạng thái | Sang | Ai được phép |
|---|---|---|---|---|
| Xác nhận | `PATCH /api/appointments/:id/confirm` | `PENDING` | `CONFIRMED` | Admin |
| Check-in | `PATCH /api/appointments/:id/check-in` | `CONFIRMED` | `CHECKED_IN` | Admin, Doctor |
| Hủy | `PATCH /api/appointments/:id/cancel` | `PENDING`, `CONFIRMED` | `CANCELLED` | Admin, Patient |
| Vắng mặt | `PATCH /api/appointments/:id/no-show` | `CONFIRMED`, `CHECKED_IN` | `NO_SHOW` | Admin, Doctor |
| Đổi phòng | `PATCH /api/appointments/:id/room` | bất kỳ slot còn hoạt động | giữ nguyên | Admin |

`transition()` dùng scope theo vai trò nên bệnh nhân không thể hủy lịch của người khác; truy vấn outside scope trả `404` thay vì `403` để không lộ sự tồn tại của bản ghi. Mỗi chuyển trạng thái thành công đều ghi một thông báo cho bệnh nhân trong cùng transaction.

---

### 2.3. Luồng bệnh án và đơn thuốc

Bác sĩ chỉ có thể ghi bệnh án cho lịch hẹn **của chính mình** và đã ở trạng thái `CHECKED_IN`.

```text
POST /api/doctor/medical-records
  → FOR UPDATE dòng appointment (kiểm tra doctor_id + status)
  → INSERT medical_record
  → INSERT prescription + prescription_detail (nếu có)
  → UPDATE appointment SET status = 'DONE'
  → commit
```

`medical_record` không có cột `patient_id` riêng; mọi kiểm tra quyền đều đi qua `JOIN appointment`. Đây là thiết kế chuẩn hóa: một lịch khám có đúng một bệnh án (`UNIQUE uq_record_appointment`), tránh dữ liệu trùng lặp và đảm bảo quyền sở hữu luôn nhất quán với lịch hẹn.

Đơn thuốc được lưu theo cấu trúc `prescription` → `prescription_detail`. `writePrescription()` xóa chi tiết cũ rồi chèn lại toàn bộ danh sách trong transaction, nên thao tác “sửa đơn thuốc” là nguyên tử: không bao giờ để lại đơn đã xóa đầu nhưng chưa kịp ghi cuối.

Quyền đọc:

- Bệnh nhân: chỉ đọc bệnh án của chính mình.
- Bác sĩ: đọc lịch sử bệnh nhân từng có lịch khám với mình.
- Admin: quản lý hệ thống nhưng không can thiệp nội dung lâm sàng.

Sai phạm vi trả `404 MEDICAL_RECORD_NOT_FOUND`. Backend không log triệu chứng hay chẩn đoán ra console.

---

### 2.4. Luồng hóa đơn và vòng duyệt của admin

Sau migration `007_invoice_approval_flow.sql`, hóa đơn có hai trạng thái độc lập:

- `invoice.status`: `PENDING` → `APPROVED` hoặc `REJECTED` — vòng duyệt nghiệp vụ.
- `invoice.payment_status`: `UNPAID` → `PAID` — trạng thái thu tiền.

```text
Bác sĩ lập hóa đơn (PENDING)
        │
        ├─ Admin duyệt → APPROVED → bệnh nhân thấy, được trả VNPay/tại quầy
        │
        └─ Admin từ chối → REJECTED → bác sĩ sửa rồi gửi lại (PENDING)
```

Điểm quan trọng: `scopeOf()` của bệnh nhân luôn kèm điều kiện `i.status = 'APPROVED'`. Hóa đơn đang chờ duyệt hoặc bị từ chối là việc nội bộ giữa bác sĩ và lễ tân, không hiển thị cho bệnh nhân. `payWithVnpay()` cũng kiểm tra `status === 'APPROVED'` trước khi tạo giao dịch.

Bác sĩ chọn khoản mục từ bảng giá `service_fee`, backend quy đổi tiền về số nguyên “xu” trước khi tính tổng và lưu `DECIMAL(12,2)`. Cách này tránh sai số dấu phẩy động của JavaScript. `mysql2` trả `DECIMAL` dạng chuỗi và backend giữ nguyên chuỗi đó khi serialize response để không mất độ chính xác.

---

### 2.5. Luồng thanh toán VNPay

```text
Bệnh nhân bấm "Thanh toán"
  → POST /api/patient/invoices/:id/pay-vnpay
  → transaction: FOR UPDATE hóa đơn → kiểm tra APPROVED + UNPAID
  → INSERT payment_intent(status=PENDING, txn_ref duy nhất)
  → ký URL HMAC-SHA512 → trả paymentUrl cho frontend
  → trình duyệt chuyển tới VNPay
  → VNPay gọi IPN và/hoặc browser quay về Return URL
  → verify chữ ký → FOR UPDATE payment_intent
  → UPDATE có điều kiện status=PENDING → cập nhật invoice → gửi thông báo
```

Ký và xác thực chữ ký:

- Lấy các tham số bắt đầu bằng `vnp_`, bỏ `vnp_SecureHash`, bỏ giá trị rỗng.
- `encodeURIComponent`, thay `%20` bằng `+`, sắp xếp theo key, nối `key=value` bằng `&`.
- `HMAC-SHA512(VNPAY_HASH_SECRET, signData)`.
- So sánh chữ ký nhận được bằng `crypto.timingSafeEqual` để chống timing attack.

Các quyết định kỹ thuật đáng chú ý:

- **Idempotency:** cả Return URL và IPN đều đi qua hàm `settle()`. Câu `UPDATE ... WHERE status = 'PENDING'` với `affectedRows` đảm bảo callback gọi trùng không cộng tiền hai lần; IPN trả `RspCode: 02 — Order already confirmed`.
- **Đối soát số tiền:** `vnp_Amount` phải khớp `decimalToCents(intent.amount)`, nếu không trả `400 AMOUNT_MISMATCH`.
- **Múi giờ:** `vnp_CreateDate` và `vnp_ExpireDate` được tạo theo GMT+7 bằng hàm `vnpTime()`, đúng yêu cầu VNPay, trong khi database vẫn lưu UTC.
- **Giới hạn:** VNPay chỉ nhận giao dịch từ 10.000đ đến 50.000.000đ.
- **Mã ngân hàng:** chỉ gửi `VNBANK`/`INTCARD`; `VNPAYQR` chỉ là nhãn UI vì sandbox trả lỗi `code=76` nếu gửi mã này lên VNPay. Để trống `vnp_BankCode` sẽ để VNPay tự hiển thị trang chọn phương thức.
- **Xung đột thanh toán tại quầy:** nếu lễ tân thu tiền mặt trong lúc người bệnh đang ở trang VNPay, `settleInvoice()` ghi thông báo “đã thanh toán trước đó”, không ghi nhận thêm tiền.

---

### 2.6. Luồng tích hợp dịch vụ AI (CDSS và Chatbot)

Backend đóng vai trò **reverse proxy có kiểm soát**: frontend chỉ gọi API backend, backend mới gọi dịch vụ Python.

| Endpoint backend | Dịch vụ đích | Chức năng |
|---|---|---|
| `POST /api/ai/predict-disease` | `:8000/internal/predict-disease` | Gợi ý chẩn đoán theo triệu chứng |
| `GET /api/ai/medicines-by-disease` | `:8000/internal/medicines-by-disease` | Tra cứu phác đồ thuốc theo bệnh |
| `POST /api/chatbot/message` | `:8001/internal/chatbot` | Chatbot tư vấn theo vai trò |

Đặc điểm:

- Hai dịch vụ AI chạy song song, địa chỉ được cấu hình bằng `AI_RECOMMEND_URL` và `AI_CHATBOT_URL`.
- `X-Internal-Key` được dùng để xác thực nội bộ giống auth giữa các service.
- Mỗi lời gọi có `AbortController` + timeout: 15 giây cho dự đoán bệnh, 10 giây cho tra cứu thuốc và chatbot. Timeout được dịch thành `504 AI_TIMEOUT`, lỗi mạng thành `502 AI_UNAVAILABLE`, dịch vụ chưa sẵn sàng thành `503 AI_NOT_READY`.
- Endpoint CDSS chỉ dành cho bác sĩ/admin; chatbot dùng được cho mọi vai trò đã đăng nhập.
- Lỗi trả về theo format thống nhất của backend thay vì để lỗi Python lọt ra client.

Cách thiết kế này tách biệt runtime: backend Node.js không phải cài thư viện machine learning, còn mô hình Python (`scikit-learn`, `pandas`, `numpy`, `joblib`, FastAPI + uvicorn) được deploy và scale độc lập.

---

### 2.7. Các tác vụ nền

`server.js` khởi động hai job ngay sau khi API lắng nghe:

1. **`startReminderJob()`** — mỗi 10 phút chạy `INSERT ... SELECT` tạo thông báo nhắc cho các lịch `PENDING`/`CONFIRMED` trong vòng 24 giờ tới. Điều kiện `NOT EXISTS` và unique index `(appointment_id, type)` ngăn tạo thông báo trùng.
2. **`startAutoCloseJob()`** — mỗi 10 phút tự hủy lịch `PENDING` quá giờ hẹn và đánh dấu `NO_SHOW` cho lịch `CONFIRMED` không check-in, theo `APPT_AUTO_CLOSE_MINUTES`.

Hai timer đều gọi `.unref()`: chúng không giữ tiến trình Node sống. Khi nhận `SIGINT`/`SIGTERM`, `shutdown()` đóng server, đóng connection pool rồi `process.exit(0)` — graceful shutdown giúp không mất transaction đang dang dở.

---

### 2.8. Luồng thống kê, doanh thu và lương bác sĩ

`stats.service.js` cung cấp cho admin:

- Tổng quan: số bệnh nhân, bác sĩ active, lịch chờ, doanh thu tháng, hóa đơn chờ duyệt.
- Lượt khám theo ngày/tuần/tháng, theo bác sĩ, theo chuyên khoa.
- Doanh thu theo thời gian, theo phương thức thanh toán.
- Tỷ lệ hủy lịch.

Tất cả truy vấn dùng placeholder `?` và giới hạn khoảng thời gian tối đa 366 ngày. Các con số `COUNT`, `SUM` được tính trong SQL thay vì kéo toàn bộ dòng về JavaScript để tính — giảm băng thông và tận dụng index.

`Income.service.js` quản lý bảng `income` với khóa `(doctor_id, period_month)`. `upsert()` dùng `INSERT ... ON DUPLICATE KEY UPDATE` nên admin có thể lưu lương tháng nhiều lần mà không tạo bản ghi trùng. Bác sĩ chỉ xem được lương của chính mình.

---

## 3. Công nghệ sử dụng và tác dụng

### 3.1. Tổng hợp stack

| Công nghệ / thư viện | Phiên bản | Tác dụng trong dự án | Lợi ích cụ thể |
|---|---|---|---|
| **Node.js** | v24, ESM | Môi trường chạy backend API | Cùng ngôn ngữ với frontend, hệ sinh thái npm phong phú, ESM giúp import rõ ràng |
| **Express** | ^5.2.1 | Định tuyến REST và middleware | Nhẹ, dễ phân tầng route/controller/service |
| **mysql2/promise** | ^3.24.5 | Kết nối MySQL, prepared statement, transaction | Chống SQL injection, hỗ trợ pool và kiểu `DECIMAL` chính xác |
| **MySQL** | 9.7.2, InnoDB | Lưu trữ dữ liệu nghiệp vụ | `FOREIGN KEY`, `CHECK`, generated column, unique index, utf8mb4 |
| **Docker** | Desktop | Chạy MySQL cách ly | named volume giữ dữ liệu khi recreate container |
| **jsonwebtoken** | ^9.0.3 | Ký và xác thực access token JWT HS256 | Phiên stateless, tốc độ xác thực cao |
| **bcryptjs** | ^3.0.3 | Băm mật khẩu với 10 rounds | Chống lộ mật khẩu khi database bị đọc trộm |
| **Node `crypto`** | built-in | OTP, HMAC, SHA-256, HMAC-SHA512 VNPay, timingSafeEqual | CSPRNG và so sánh chống timing attack, không cần thêm dependency |
| **nodemailer** | ^10.6.6 | Gửi email OTP qua SMTP | Đổi provider chỉ bằng `.env` |
| **multer** | ^2.4.0 | Upload avatar vào memory | Kiểm soát file trước khi ghi đĩa |
| **helmet** | ^8.3.0 | Đặt header bảo mật HTTP | Giảm rủi ro XSS, clickjacking, MIME sniffing |
| **cors** | ^2.8.6 | Cho phép frontend gọi API | Cấu hình origin theo env, dev cho mọi cổng localhost |
| **morgan** | ^1.12.1 | Log method/URL/status | Không log body nên không lộ mật khẩu/bệnh án |
| **dotenv** | ^18.0.5 | Nạp cấu hình từ `.env` | Tách cấu hình khỏi source code |
| **nodemon** | ^3.1.14 | Auto-reload lúc dev | Tăng tốc độ phát triển |
| **Node test runner** | built-in | 134 test tự động | Không cần Jest/Vitest cho backend |
| **Python FastAPI + uvicorn** | — | Chạy 2 dịch vụ AI | API tự động sinh OpenAPI, hiệu năng bất đồng bộ |
| **scikit-learn / pandas / numpy / joblib** | — | Huấn luyện và nạp mô hình CDSS/chatbot | Tách bài toán ML khỏi API Node.js |
| **VNPay API v2.1.0** | sandbox | Thanh toán hóa đơn | Ký HMAC-SHA512, idempotent callback |
| **Resend / Brevo / SendGrid** | SMTP | Gửi email giao dịch | Uy tín cao, không cần tự nuôi mail server |

### 3.2. Kỹ thuật lập trình và tác dụng

| Kỹ thuật | Nơi áp dụng | Tác dụng |
|---|---|---|
| **Kiến trúc phân tầng** | `routes → controllers → services → db` | Tách HTTP khỏi nghiệp vụ, dễ test và bảo trì |
| **Transaction wrapper `withTransaction()`** | Đặt lịch, đăng ký, bệnh án, hóa đơn, thanh toán | Commit/rollback tự động, luôn `release()` connection trong `finally` |
| **Connection pool** | `config/db.js`, `connectionLimit = 10` | Tái sử dụng kết nối, chịu tải tốt hơn mở/đóng liên tục |
| **Prepared statement `?`** | Mọi câu SQL | Chống SQL injection mà không cần ORM |
| **`SELECT ... FOR UPDATE`** | Slot bác sĩ/phòng/bệnh nhân, hóa đơn, payment_intent | Khóa dòng, ngăn race condition giữa các request đồng thời |
| **Generated column + UNIQUE** | `active_doctor_slot`, `active_room_slot` | Ràng buộc slot ở tầng database, tự trả slot khi hủy |
| **Conditional update + `affectedRows`** | OTP, refresh token, payment_intent, appointment transition | Idempotency: thao tác chỉ có hiệu lực một lần |
| **Validation tập trung** | `utils/validate.js` | `id`, `money`, `isoDateTime`, `likePattern`, `pagination`… tạo một cửa kiểm tra dữ liệu duy nhất |
| **Quy đổi tiền về “xu”** | `decimalToCents()` + `DECIMAL(12,2)` | Tránh sai số `0.1 + 0.2` của floating point |
| **Timezone thống nhất UTC** | `dateStrings: true`, `timezone: 'Z'`, `SET time_zone = '+00:00'` | Tránh lệch ngày khi query theo `toISOString().slice(0,10)`; giờ phòng khám chỉ được tính khi hiển thị bằng `clinicOffsetMinutes` |
| **Phân quyền theo scope** | `authorize(...)`, scope trong service | Bệnh nhân không đọc hóa đơn chưa duyệt, không sửa bệnh án người khác |
| **Defense in depth cho xác thực** | DUMMY_HASH, family token reuse detection, brute-force table, JWT verify với whitelist alg | Giảm rủi ro dò email, trộm token, brute-force |
| **Magic-byte file detection** | `avatar.service.js` | Xác định JPG/PNG/WEBP/GIF bằng 4–12 byte đầu, không tin tên file hay `Content-Type` từ client |
| **Timeout bằng `AbortController`** | Service AI | API không bị treo khi dịch vụ Python chết |
| **Unref timer + graceful shutdown** | Job nền, `SIGINT/SIGTERM` | Tiến trình tắt sạch, không giữ timer vô nghĩa |
| **Response/error format thống nhất** | `utils/response.js`, `errorHandler.js` | Frontend xử lý `{ data }` và `{ error }` nhất quán |
| **Không log dữ liệu nhạy cảm** | `morgan`, errorHandler, mail.service | Không log body, SQL đã điền tham số, mã OTP hay nội dung bệnh án |
| **Migration SQL có phiên bản** | `database/migrations/001…008` | Thay đổi schema truy vết được, không ghi đè dữ liệu cũ |
| **Test tự động** | `backend/tests` | Kiểm tra ràng buộc DB, validation, magic bytes, OTP, VNPay, rollback |

### 3.3. Vì sao không dùng ORM

Dự án chọn `mysql2` viết SQL thuần thay vì Sequelize/Prisma vì các yêu cầu nghiệp vụ cần kiểm soát trực tiếp:

- `SELECT ... FOR UPDATE` để khóa dòng.
- Cột sinh `GENERATED ALWAYS AS ... STORED` và unique index để khóa slot.
- `CHECK`, `ENUM`, `ON DELETE SET NULL`, collation `utf8mb4_0900_ai_ci`.
- Câu lệnh idempotent với `affectedRows`.

ORM thường che các chi tiết này sau lớp trừu tượng, khiến vừa khó tối ưu vừa khó trình bày trong báo cáo đồ án. Viết SQL trực tiếp giúp nhóm chứng minh được hiểu biết về cơ sở dữ liệu và kiểm soát chính xác hành vi transaction.

---

## 4. Kiểm thử và độ tin cậy

Bộ test backend hiện có **134 test**, chạy bằng:

```bash
npm test
```

Các nhóm test chính:

- `validation.test.js`: tiền tệ, ngày tháng, ID, wildcard, phân trang, timezone.
- `database.test.js`: `CHECK`, `UNIQUE`, `FOREIGN KEY`, cột sinh, rollback, DECIMAL, time zone, hash mật khẩu/token.
- `emailVerification.test.js`: không trả OTP, email chưa xác thực bị chặn, mã dùng lại, quá 5 lần sai, gửi lại quá sớm.
- `avatar.test.js`: magic bytes, kích thước tối đa 2MB, xóa ảnh cũ, chặn file giả đuôi.
- `vnpay.test.js`: chữ ký, tham số, định dạng GMT+7, chặn `VNPAYQR`.
- Các test luồng nghiệp vụ cho xác thực, đặt lịch, bệnh án, hóa đơn và phân quyền.

Bộ test dùng `node --test --test-concurrency=1` để tránh các test cùng thao tác trên một database test chung gây deadlock.

---

## 5. Kết luận

Backend MediCare Hub được xây dựng như một REST API phân tầng, lấy MySQL làm nguồn chân lý và dùng các ràng buộc của database làm hàng rào cuối cùng cho tính đúng đắn dữ liệu. Các luồng trọng yếu — xác thực OTP, đặt lịch có khóa slot, bệnh án, duyệt hóa đơn, thanh toán VNPay và tích hợp AI — đều được thiết kế theo nguyên tắc **transaction, idempotency và phân quyền theo phạm vi**.

Việc tách dịch vụ AI sang Python/FastAPI, dùng middleware tập trung, validation tập trung và bộ test tự động giúp hệ thống vừa đáp ứng yêu cầu đồ án (thể hiện rõ công nghệ và kỹ thuật lập trình), vừa có nền tảng đủ chắc để mở rộng khi deploy thực tế.
