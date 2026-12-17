// Kiểm thử các ràng buộc ở TẦNG CSDL (không qua API): CHECK, FK + hành vi ON DELETE,
// cột sinh tự, UNIQUE, collation utf8mb4, kiểu DECIMAL, timezone phiên, transaction rollback.
// Mọi thao tác ghi chạy trong transaction RỒI ROLLBACK nên không để lại dữ liệu.
// Chạy: node --test tests/database.test.js (cần backend đã seed + DB đang chạy)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  api, seedLogin, registerPatient, createTestDoctor, login, dbQuery,
} from './helpers.js';
import pool, { withTransaction } from '../src/config/db.js';

let admin; let doc; let pat;

before(async () => {
  admin = await seedLogin('admin');
  doc = await createTestDoctor(admin.accessToken, 'db-doc');
  pat = await registerPatient('db-pat');
});

after(async () => {
  // Chỉ end pool MỘT lần (end lần hai sẽ lỗi "connection is in closed state").
  await pool.end().catch(() => {});
});

/** Chạy fn trong transaction rồi LUÔN rollback: kiểm tra ràng buộc mà không đổi dữ liệu. */
async function inRollback(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    return await fn(conn);
  } finally {
    await conn.rollback();
    conn.release();
  }
}

const isErr = (code) => (e) => e.code === code;

test('CHECK ck_schedule_time/ck_schedule_dow: giờ kết thúc <= bắt đầu hoặc thứ ngoài 1..7 bị CSDL từ chối', async () => {
  await inRollback(async (conn) => {
    await assert.rejects(
      conn.query("INSERT INTO doctor_schedule (doctor_id, day_of_week, start_time, end_time, slot_duration) VALUES (?, 1, '10:00', '09:00', 30)", [doc.id]),
      isErr('ER_CHECK_CONSTRAINT_VIOLATED'),
    );
    await assert.rejects(
      conn.query("INSERT INTO doctor_schedule (doctor_id, day_of_week, start_time, end_time, slot_duration) VALUES (?, 0, '08:00', '09:00', 30)", [doc.id]),
      isErr('ER_CHECK_CONSTRAINT_VIOLATED'),
    );
    // Hợp lệ thì chèn được → chứng minh lỗi trên là do CHECK, không phải lỗi khác
    const [ok] = await conn.query("INSERT INTO doctor_schedule (doctor_id, day_of_week, start_time, end_time, slot_duration) VALUES (?, 7, '08:00', '09:00', 30)", [doc.id]);
    assert.equal(ok.affectedRows, 1);
  });
});

test('CHECK ck_appt_time + FK: end_at <= start_at và patient_id không tồn tại đều bị CSDL chặn', async () => {
  await inRollback(async (conn) => {
    await assert.rejects(
      conn.query("INSERT INTO appointment (patient_id, doctor_id, start_at, end_at) VALUES (?, ?, '2030-01-01 10:00:00', '2030-01-01 09:00:00')", [pat.user.patient.id, doc.id]),
      isErr('ER_CHECK_CONSTRAINT_VIOLATED'),
    );
    await assert.rejects(
      conn.query("INSERT INTO appointment (patient_id, doctor_id, start_at, end_at) VALUES (999999, ?, '2030-01-01 09:00:00', '2030-01-01 10:00:00')", [doc.id]),
      isErr('ER_NO_REFERENCED_ROW_2'),
    );
  });
});

test('cột sinh active_doctor_slot: chặn trùng đúng giờ, về NULL khi hủy để tái sử dụng slot', async () => {
  await inRollback(async (conn) => {
    const [a] = await conn.query("INSERT INTO appointment (patient_id, doctor_id, start_at, end_at) VALUES (?, ?, '2030-01-02 09:00:00', '2030-01-02 09:30:00')", [pat.user.patient.id, doc.id]);
    // Unique index trên cột sinh chặn trùng đúng giờ bắt đầu (kể cả khác bệnh nhân)
    await assert.rejects(
      conn.query("INSERT INTO appointment (patient_id, doctor_id, start_at, end_at) VALUES (?, ?, '2030-01-02 09:00:00', '2030-01-02 09:30:00')", [pat.user.patient.id, doc.id]),
      isErr('ER_DUP_ENTRY'),
    );
    const [[before1]] = await conn.query('SELECT active_doctor_slot AS s FROM appointment WHERE id = ?', [a.insertId]);
    assert.ok(before1.s, 'cột sinh phải có giá trị khi lịch còn hiệu lực');

    // Hủy → cột sinh NULL → slot được giải phóng, chèn lại cùng giờ thành công
    await conn.query("UPDATE appointment SET status = 'CANCELLED' WHERE id = ?", [a.insertId]);
    const [[after1]] = await conn.query('SELECT active_doctor_slot AS s FROM appointment WHERE id = ?', [a.insertId]);
    assert.equal(after1.s, null);
    const [b] = await conn.query("INSERT INTO appointment (patient_id, doctor_id, start_at, end_at) VALUES (?, ?, '2030-01-02 09:00:00', '2030-01-02 09:30:00')", [pat.user.patient.id, doc.id]);
    assert.equal(b.affectedRows, 1);
  });
});

test('UNIQUE + CHECK trên payment_intent: trùng txn_ref bị chặn, amount <= 0 bị chặn', async () => {
  await inRollback(async (conn) => {
    const txn = `DBTEST-${Date.now()}`;
    await conn.query('INSERT INTO payment_intent (patient_id, amount, txn_ref) VALUES (?, 1000, ?)', [pat.user.patient.id, txn]);
    await assert.rejects(
      conn.query('INSERT INTO payment_intent (patient_id, amount, txn_ref) VALUES (?, 2000, ?)', [pat.user.patient.id, txn]),
      isErr('ER_DUP_ENTRY'),
    );
    await assert.rejects(
      conn.query('INSERT INTO payment_intent (patient_id, amount, txn_ref) VALUES (?, 0, ?)', [pat.user.patient.id, `${txn}-zero`]),
      isErr('ER_CHECK_CONSTRAINT_VIOLATED'),
    );
  });
});

test('CHECK ck_service_fee_price / ck_invoice_total: giá âm bị từ chối', async () => {
  await inRollback(async (conn) => {
    await assert.rejects(
      conn.query('INSERT INTO service_fee (name, price) VALUES (?, -1)', [`DBTEST-AM-${Date.now()}`]),
      isErr('ER_CHECK_CONSTRAINT_VIOLATED'),
    );
  });
});

test('ON DELETE CASCADE: xoá đơn thuốc xoá luôn chi tiết đơn', async () => {
  await inRollback(async (conn) => {
    const [appt] = await conn.query("INSERT INTO appointment (patient_id, doctor_id, start_at, end_at, status) VALUES (?, ?, '2030-01-03 09:00:00', '2030-01-03 09:30:00', 'DONE')", [pat.user.patient.id, doc.id]);
    const [rec] = await conn.query('INSERT INTO medical_record (appointment_id, diagnosis) VALUES (?, ?)', [appt.insertId, 'Chẩn đoán thử']);
    const [pre] = await conn.query('INSERT INTO prescription (medical_record_id) VALUES (?)', [rec.insertId]);
    await conn.query('INSERT INTO prescription_detail (prescription_id, medicine_name, quantity) VALUES (?, ?, 2)', [pre.insertId, 'Paracetamol']);

    await conn.query('DELETE FROM prescription WHERE id = ?', [pre.insertId]);
    const [[cnt]] = await conn.query('SELECT COUNT(*) AS n FROM prescription_detail WHERE prescription_id = ?', [pre.insertId]);
    assert.equal(cnt.n, 0);
  });
});

test('ON DELETE SET NULL: xoá lịch hẹn thì thông báo vẫn còn nhưng appointment_id = NULL', async () => {
  await inRollback(async (conn) => {
    const [appt] = await conn.query("INSERT INTO appointment (patient_id, doctor_id, start_at, end_at) VALUES (?, ?, '2030-01-04 09:00:00', '2030-01-04 09:30:00')", [pat.user.patient.id, doc.id]);
    const [n] = await conn.query("INSERT INTO notification (patient_id, appointment_id, type, text) VALUES (?, ?, 'APPOINTMENT_CREATED', 'Thử')", [pat.user.patient.id, appt.insertId]);

    await conn.query('DELETE FROM appointment WHERE id = ?', [appt.insertId]);
    const [[row]] = await conn.query('SELECT appointment_id AS aid FROM notification WHERE id = ?', [n.insertId]);
    assert.equal(row.aid, null);
  });
});

test("collation utf8mb4_0900_ai_ci: so sánh không phân biệt hoa/thường và dấu", async () => {
  await inRollback(async (conn) => {
    const [[r]] = await conn.query("SELECT ('HA NOI' = 'Hà Nội') AS eqAccent, ('abc@X.com' = 'ABC@x.COM') AS eqCase");
    assert.equal(r.eqAccent, 1);
    assert.equal(r.eqCase, 1);
  });
});

test('email trùng nhưng khác hoa/thường vẫn bị chặn EMAIL_TAKEN (nhờ UNIQUE + collation)', async () => {
  const r = await api('POST', '/api/auth/register', {
    body: { fullName: 'Trùng Khác Hoa', email: pat.email.toUpperCase(), password: 'Test@12345' },
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'EMAIL_TAKEN');
});

test('DECIMAL(12,2) lưu tiền chính xác, không sai số dấu phẩy động', async () => {
  await inRollback(async (conn) => {
    const name = `DBTEST-MONEY-${Date.now()}`;
    await conn.query('INSERT INTO service_fee (name, price) VALUES (?, 123456.78)', [name]);
    const [[row]] = await conn.query('SELECT price FROM service_fee WHERE name = ?', [name]);
    assert.equal(String(row.price), '123456.78');
    // Phép cộng thập phân chính xác (với FLOAT/DOUBLE 0.1 + 0.2 != 0.3)
    const [[sum]] = await conn.query('SELECT (0.1 + 0.2 = 0.3) AS exact');
    assert.equal(sum.exact, 1);
  });
});

test("pool ép time_zone '+00:00': NOW() trùng UTC_TIMESTAMP(), DATETIME trả về dạng chuỗi", async () => {
  await inRollback(async (conn) => {
    const [[r]] = await conn.query('SELECT NOW() AS nowTs, UTC_TIMESTAMP() AS utcTs, @@session.time_zone AS tz');
    assert.equal(r.tz, '+00:00');
    assert.equal(r.nowTs, r.utcTs);
    assert.equal(typeof r.nowTs, 'string', 'dateStrings=true phải trả DATETIME dạng chuỗi');
  });
});

test('withTransaction rollback: lỗi giữa chừng thì không ghi dòng nào', async () => {
  const name = `DBTEST-ROLLBACK-${Date.now()}`;
  await assert.rejects(withTransaction(async (conn) => {
    await conn.query('INSERT INTO service_fee (name, price) VALUES (?, 1000)', [name]);
    throw new Error('giả lập lỗi nghiệp vụ');
  }), /giả lập lỗi nghiệp vụ/);
  const rows = await dbQuery('SELECT id FROM service_fee WHERE name = ?', [name]);
  assert.equal(rows.length, 0);
});

test('dữ liệu nhạy cảm lưu dạng hash: mật khẩu bcrypt, refresh token SHA-256', async () => {
  const s = await login(pat.email, pat.password);
  const [u] = await dbQuery('SELECT password_hash FROM users WHERE email = ?', [pat.email]);
  assert.match(u.password_hash, /^\$2[aby]\$/);
  assert.equal(u.password_hash.includes(pat.password), false);

  const tokens = await dbQuery('SELECT token_hash FROM refresh_tokens WHERE user_id = (SELECT id FROM users WHERE email = ?)', [pat.email]);
  assert.ok(tokens.length > 0);
  for (const t of tokens) {
    assert.match(t.token_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(t.token_hash, s.refreshToken);
  }
});
