// Hóa đơn và thanh toán.
//
// LUỒNG NGHIỆP VỤ (sau migration 007):
//   Bác sĩ kết đơn  → lập hóa đơn status=PENDING  (bệnh nhân CHƯA thấy)
//   Admin duyệt     → status=APPROVED               (bệnh nhân thấy + được trả)
//   Admin từ chối   → status=REJECTED               (bác sĩ sửa rồi gửi lại)
//   Thanh toán      → payment_status=PAID (VNPay trực tiếp hoặc lễ tân thu tại quầy)
//
// Tiền: client gửi số/chuỗi → quy ra số nguyên "xu" để cộng không sai số; DB lưu DECIMAL(12,2);
// trả về client dạng chuỗi '150000.00' (mysql2 trả DECIMAL là chuỗi — giữ nguyên để không mất chính xác).
import pool, { withTransaction } from '../config/db.js';
import AppError from '../utils/AppError.js';
import * as v from '../utils/validate.js';
import { ROLES, APPT_STATUS, PAYMENT_STATUS, NOTIFICATION_TYPE } from '../utils/constants.js';
import { notify } from './notification.service.js';

const notFound = () => new AppError(404, 'INVOICE_NOT_FOUND', 'Hóa đơn không tồn tại');
const MAX_ITEMS = 50;
const OFFLINE_METHODS = ['CASH', 'CARD', 'TRANSFER'];

// Trạng thái vòng duyệt (không đụng payment_status — cái đó là thanh toán)
export const INVOICE_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});

const vnd = (decimalStr) => `${new Intl.NumberFormat('vi-VN').format(Math.trunc(Number(decimalStr)))}đ`;

const SELECT_INVOICE = `
  SELECT i.id, i.appointment_id, i.status, i.total_amount, i.payment_status, i.payment_method,
         i.paid_at, i.created_at, i.submitted_at, i.approved_at, i.rejected_reason,
         a.start_at, a.status AS appointment_status, a.patient_id, a.doctor_id,
         pu.full_name AS patient_name, pu.phone AS patient_phone, du.full_name AS doctor_name,
         au.full_name AS approver_name
    FROM invoice i
    JOIN appointment a ON a.id = i.appointment_id
    JOIN patient p ON p.id = a.patient_id
    JOIN users pu ON pu.id = p.user_id
    JOIN doctor d ON d.id = a.doctor_id
    JOIN users du ON du.id = d.user_id
    LEFT JOIN users au ON au.id = i.approved_by`;

function serialize(r, items) {
  return {
    id: r.id,
    appointmentId: r.appointment_id,
    status: r.status,
    appointment: { startAt: v.fromMysql(r.start_at), status: r.appointment_status },
    patient: { id: r.patient_id, fullName: r.patient_name, phone: r.patient_phone },
    doctor: { id: r.doctor_id, fullName: r.doctor_name },
    totalAmount: r.total_amount,
    paymentStatus: r.payment_status,
    paymentMethod: r.payment_method,
    paidAt: v.fromMysql(r.paid_at),
    submittedAt: v.fromMysql(r.submitted_at),
    approvedAt: v.fromMysql(r.approved_at),
    rejectedReason: r.rejected_reason,
    approver: r.approver_name ? { fullName: r.approver_name } : null,
    createdAt: v.fromMysql(r.created_at),
    items: items || [],
  };
}

async function withItems(conn, rows) {
  if (!rows.length) return [];
  const [items] = await conn.query(
    'SELECT id, invoice_id, label, amount FROM invoice_detail WHERE invoice_id IN (?) ORDER BY id', [rows.map((r) => r.id)],
  );
  const map = new Map();
  for (const it of items) {
    if (!map.has(it.invoice_id)) map.set(it.invoice_id, []);
    map.get(it.invoice_id).push({ id: it.id, label: it.label, amount: it.amount });
  }
  return rows.map((r) => serialize(r, map.get(r.id)));
}

/**
 * Phạm vi xem theo vai trò.
 * - Bệnh nhân: chỉ hóa đơn của mình ĐÃ ĐƯỢC DUYỆT (APPROVED). Hóa đơn PENDING/REJECTED là việc nội bộ
 *   giữa bác sĩ và quầy — bệnh nhân không nên thấy khi chưa được duyệt.
 * - Bác sĩ: hóa đơn của các lịch mình phụ trách (để theo dõi vòng duyệt).
 * - Admin: tất cả.
 */
const scopeOf = (user) => {
  if (user.role === ROLES.PATIENT) {
    return { sql: 'a.patient_id = ? AND i.status = ?', params: [user.patientId, INVOICE_STATUS.APPROVED] };
  }
  if (user.role === ROLES.DOCTOR) {
    return { sql: 'a.doctor_id = ?', params: [user.doctorId] };
  }
  return { sql: '1 = 1', params: [] };
};

async function fetchOne(conn, user, id) {
  const scope = scopeOf(user);
  const [rows] = await conn.query(`${SELECT_INVOICE} WHERE i.id = ? AND ${scope.sql}`, [id, ...scope.params]);
  return (await withItems(conn, rows))[0] || null;
}

/** Bác sĩ cần xem hóa đơn của chính mình kể cả khi chưa duyệt → bypass phạm vi bệnh nhân. */
async function fetchOneAsDoctor(conn, id, doctorId) {
  const [rows] = await conn.query(
    `${SELECT_INVOICE} WHERE i.id = ? AND a.doctor_id = ?`, [id, doctorId],
  );
  return (await withItems(conn, rows))[0] || null;
}

// ── Xem ──────────────────────────────────────────────────────────────────────

export async function list(user, query) {
  const { page, limit, offset } = v.pagination(query);
  const scope = scopeOf(user);
  const where = [scope.sql];
  const params = [...scope.params];

  const status = v.oneOf(query.status ?? query.invoiceStatus, 'status', Object.values(INVOICE_STATUS), { required: false });
  if (status) { where.push('i.status = ?'); params.push(status); }
  const payStatus = v.oneOf(query.paymentStatus, 'paymentStatus', Object.values(PAYMENT_STATUS), { required: false });
  if (payStatus) { where.push('i.payment_status = ?'); params.push(payStatus); }

  const from = v.dateOnly(query.from, 'from', { required: false });
  const to = v.dateOnly(query.to, 'to', { required: false });
  if (from) { where.push('i.created_at >= ?'); params.push(v.toMysql(v.clinicDayRange(from).start)); }
  if (to) { where.push('i.created_at < ?'); params.push(v.toMysql(v.clinicDayRange(to).end)); }
  const appointmentId = v.optionalId(query.appointmentId, 'appointmentId');
  if (appointmentId) { where.push('i.appointment_id = ?'); params.push(appointmentId); }

  if (user.role === ROLES.ADMIN) {
    const patientId = v.optionalId(query.patientId, 'patientId');
    if (patientId) { where.push('a.patient_id = ?'); params.push(patientId); }
    const q = v.likePattern(query.q);
    if (q) { where.push('(pu.full_name LIKE ? OR pu.phone LIKE ?)'); params.push(q, q); }
  }

  const w = where.join(' AND ');
  const [rows] = await pool.query(
    `${SELECT_INVOICE} WHERE ${w} ORDER BY i.created_at DESC, i.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset],
  );
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM invoice i JOIN appointment a ON a.id = i.appointment_id
       JOIN patient p ON p.id = a.patient_id JOIN users pu ON pu.id = p.user_id WHERE ${w}`,
    params,
  );
  return { rows: await withItems(pool, rows), page, limit, total };
}

export async function get(user, id) {
  const inv = await fetchOne(pool, user, v.id(id, 'id'));
  if (!inv) throw notFound();
  return inv;
}

// ── Bác sĩ: lập hóa đơn & gửi duyệt ─────────────────────────────────────────

function parseItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    throw new AppError(400, 'INVALID_INPUT', `Hóa đơn phải có từ 1 đến ${MAX_ITEMS} dòng chi tiết`);
  }
  return items.map((it, i) => {
    if (it === null || typeof it !== 'object') throw new AppError(400, 'INVALID_INPUT', `items[${i}] không hợp lệ`);
    return {
      label: v.str(it.label ?? it.name, `items[${i}].label`, { required: true, max: 255 }),
      cents: v.money(it.amount, `items[${i}].amount`),
    };
  });
}

/** Ghi (lại) các dòng chi tiết của hóa đơn. */
async function writeItems(conn, invoiceId, items) {
  await conn.query('DELETE FROM invoice_detail WHERE invoice_id = ?', [invoiceId]);
  await conn.query(
    'INSERT INTO invoice_detail (invoice_id, label, amount) VALUES ?',
    [items.map((it) => [invoiceId, it.label, v.centsToDecimal(it.cents)])],
  );
}

/**
 * Bác sĩ lập hóa đơn cho lịch mình vừa khám xong → trạng thái PENDING (chờ Admin duyệt).
 * Chỉ lập được cho lịch đã DONE và thuộc bác sĩ đang gọi; mỗi lịch tối đa 1 hóa đơn.
 */
export async function createByDoctor(user, b) {
  const appointmentId = v.id(b.appointmentId, 'appointmentId');
  const items = parseItems(b.items);
  const totalCents = items.reduce((s, it) => s + it.cents, 0);
  if (totalCents > 999_999_999_999) throw new AppError(400, 'INVALID_INPUT', 'Tổng tiền vượt giới hạn cho phép');

  try {
    return await withTransaction(async (conn) => {
      const [appt] = await conn.query(
        'SELECT id, status, patient_id, doctor_id FROM appointment WHERE id = ? FOR UPDATE', [appointmentId],
      );
      if (!appt.length) throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Lịch hẹn không tồn tại');
      if (appt[0].doctor_id !== user.doctorId) {
        throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Lịch hẹn không tồn tại');
      }
      if (appt[0].status !== APPT_STATUS.DONE) {
        throw new AppError(409, 'INVALID_STATUS', 'Chỉ lập hóa đơn cho lịch hẹn đã khám xong');
      }
      const total = v.centsToDecimal(totalCents);
      const [r] = await conn.query(
        `INSERT INTO invoice (appointment_id, status, total_amount, submitted_by, submitted_at)
         VALUES (?, ?, ?, ?, UTC_TIMESTAMP())`,
        [appointmentId, INVOICE_STATUS.PENDING, total, user.id],
      );
      await writeItems(conn, r.insertId, items);
      // Không gửi thông báo cho bệnh nhân: hóa đơn chưa được duyệt nên bệnh nhân chưa được thấy.
      // Quầy tiếp đón thấy hóa đơn trong trang "Hóa đơn" (ô "Chờ duyệt").
      return fetchOneAsDoctor(conn, r.insertId, user.doctorId);
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new AppError(409, 'INVOICE_EXISTS', 'Lịch hẹn này đã có hóa đơn');
    throw err;
  }
}

/**
 * Bác sĩ sửa hóa đơn của mình rồi gửi lại Admin duyệt.
 * Chỉ sửa được khi hóa đơn đang PENDING (vừa lập) hoặc REJECTED (admin đã từ chối).
 * Hóa đơn APPROVED không sửa được — phải hủy thanh toán trước (chưa hỗ trợ).
 */
export async function updateByDoctor(user, id, b) {
  const iid = v.id(id, 'id');
  const items = parseItems(b.items);
  const totalCents = items.reduce((s, it) => s + it.cents, 0);
  if (totalCents > 999_999_999_999) throw new AppError(400, 'INVALID_INPUT', 'Tổng tiền vượt giới hạn cho phép');

  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      `SELECT i.id, i.status, i.payment_status, a.doctor_id
         FROM invoice i JOIN appointment a ON a.id = i.appointment_id
        WHERE i.id = ? FOR UPDATE`,
      [iid],
    );
    if (!rows.length) throw notFound();
    const inv = rows[0];
    if (inv.doctor_id !== user.doctorId) throw notFound();
    if (inv.payment_status !== PAYMENT_STATUS.UNPAID) {
      throw new AppError(409, 'INVOICE_NOT_PAYABLE', 'Hóa đơn đã được thanh toán, không sửa được');
    }
    if (![INVOICE_STATUS.PENDING, INVOICE_STATUS.REJECTED].includes(inv.status)) {
      throw new AppError(409, 'INVALID_STATUS', 'Hóa đơn đã được duyệt, không sửa được');
    }
    const total = v.centsToDecimal(totalCents);
    await writeItems(conn, iid, items);
    await conn.query(
      `UPDATE invoice SET total_amount = ?, status = ?, rejected_reason = NULL, submitted_by = ?, submitted_at = UTC_TIMESTAMP()
        WHERE id = ?`,
      [total, INVOICE_STATUS.PENDING, user.id, iid],
    );
    return fetchOneAsDoctor(conn, iid, user.doctorId);
  });
}

// ── Admin: duyệt / từ chối ─────────────────────────────────────────────────

/**
 * Admin sửa hóa đơn (khoản mục + tổng tiền).
 *
 * Admin là người duyệt nên quyền sửa rộng hơn bác sĩ:
 *   - PENDING / REJECTED → sửa xong đưa về PENDING (chờ duyệt lại, vì nội dung đã đổi).
 *   - APPROVED + chưa thanh toán → sửa xong GIỮ NGUYÊN APPROVED (admin là người duyệt,
 *     nên việc sửa của chính admin không cần duyệt lại; bệnh nhân vẫn thấy hóa đơn ngay).
 *   - Đã thanh toán (PAID) → không sửa được, phải hoàn/refund trước.
 */
export async function updateByAdmin(id, b) {
  const iid = v.id(id, 'id');
  const items = parseItems(b.items);
  const totalCents = items.reduce((s, it) => s + it.cents, 0);
  if (totalCents > 999_999_999_999) throw new AppError(400, 'INVALID_INPUT', 'Tổng tiền vượt giới hạn cho phép');

  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      'SELECT id, status, payment_status FROM invoice WHERE id = ? FOR UPDATE', [iid],
    );
    if (!rows.length) throw notFound();
    const inv = rows[0];
    if (inv.payment_status !== PAYMENT_STATUS.UNPAID) {
      throw new AppError(409, 'INVOICE_NOT_PAYABLE', 'Hóa đơn đã được thanh toán, không sửa được');
    }
    const total = v.centsToDecimal(totalCents);
    await writeItems(conn, iid, items);
    if (inv.status === INVOICE_STATUS.APPROVED) {
      // Đã duyệt: giữ nguyên APPROVED, chỉ cập nhật nội dung + tổng tiền.
      await conn.query('UPDATE invoice SET total_amount = ? WHERE id = ?', [total, iid]);
    } else {
      // PENDING/REJECTED: sửa xong phải duyệt lại → về PENDING, xoá lý do từ chối cũ.
      await conn.query(
        `UPDATE invoice SET total_amount = ?, status = ?, rejected_reason = NULL, submitted_by = NULL, submitted_at = UTC_TIMESTAMP()
          WHERE id = ?`,
        [total, INVOICE_STATUS.PENDING, iid],
      );
    }
    return fetchOne(conn, { role: ROLES.ADMIN }, iid);
  });
}

/** Admin duyệt hóa đơn → bệnh nhân thấy và có thể thanh toán. */
export async function approve(id, userId = null) {
  const iid = v.id(id, 'id');
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT id, status, payment_status FROM invoice WHERE id = ? FOR UPDATE', [iid]);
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
    await notify(conn, {
      patientId: full.patient.id, appointmentId: full.appointmentId, type: NOTIFICATION_TYPE.INVOICE_CREATED,
      text: `Hóa đơn #${iid} (${vnd(full.totalAmount)}) đã được duyệt. Vui lòng thanh toán qua VNPay hoặc tại quầy.`,
    });
    return full;
  });
}

/** Admin từ chối hóa đơn → bác sĩ sửa rồi gửi lại. */
export async function reject(id, b) {
  const iid = v.id(id, 'id');
  const reason = v.str(b.reason, 'reason', { required: true, max: 255 });
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT id, status, payment_status FROM invoice WHERE id = ? FOR UPDATE', [iid]);
    if (!rows.length) throw notFound();
    const inv = rows[0];
    if (inv.status === INVOICE_STATUS.APPROVED) {
      throw new AppError(409, 'INVOICE_ALREADY_APPROVED', 'Hóa đơn đã được duyệt, không thể từ chối');
    }
    if (inv.payment_status !== PAYMENT_STATUS.UNPAID) {
      throw new AppError(409, 'INVOICE_NOT_PAYABLE', 'Hóa đơn đã được thanh toán');
    }
    await conn.query(
      `UPDATE invoice SET status = ?, rejected_reason = ? WHERE id = ?`,
      [INVOICE_STATUS.REJECTED, reason, iid],
    );
    const full = await fetchOne(conn, { role: ROLES.ADMIN }, iid);
    // Không thông báo bệnh nhân: hóa đơn bị từ chối thì bệnh nhân vẫn chưa thấy hóa đơn này.
    return full;
  });
}

// ── Admin: lập hóa đơn & ghi nhận thanh toán ────────────────────────────────

/** Admin lập hóa đơn cho lịch đã khám xong (DONE) — hóa đơn coi như đã duyệt (tạo tại quầy). */
export async function create(b) {
  const appointmentId = v.id(b.appointmentId, 'appointmentId');
  const items = parseItems(b.items);
  const totalCents = items.reduce((s, it) => s + it.cents, 0);
  if (totalCents > 999_999_999_999) throw new AppError(400, 'INVALID_INPUT', 'Tổng tiền vượt giới hạn cho phép');

  try {
    return await withTransaction(async (conn) => {
      const [appt] = await conn.query('SELECT id, status, patient_id FROM appointment WHERE id = ? FOR UPDATE', [appointmentId]);
      if (!appt.length) throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Lịch hẹn không tồn tại');
      if (appt[0].status !== APPT_STATUS.DONE) {
        throw new AppError(409, 'INVALID_STATUS', 'Chỉ lập hóa đơn cho lịch hẹn đã khám xong');
      }
      const total = v.centsToDecimal(totalCents);
      const [r] = await conn.query(
        `INSERT INTO invoice (appointment_id, status, total_amount, approved_by, approved_at)
         VALUES (?, ?, ?, ?, UTC_TIMESTAMP())`,
        [appointmentId, INVOICE_STATUS.APPROVED, total, null],
      );      await writeItems(conn, r.insertId, items);
      await notify(conn, {
        patientId: appt[0].patient_id, appointmentId, type: NOTIFICATION_TYPE.INVOICE_CREATED,
        text: `Phòng khám đã lập hóa đơn #${r.insertId} với tổng tiền ${vnd(total)}.`,
      });
      return fetchOne(conn, { role: ROLES.ADMIN }, r.insertId);
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new AppError(409, 'INVOICE_EXISTS', 'Lịch hẹn này đã có hóa đơn');
    throw err;
  }
}

/** UPDATE có điều kiện UNPAID: hai lễ tân bấm "đã thu" cùng lúc thì chỉ một lần được ghi nhận. */
export async function payOffline(id, b) {
  const iid = v.id(id, 'id');
  const method = v.oneOf(b.method ?? b.paymentMethod, 'method', OFFLINE_METHODS);
  return withTransaction(async (conn) => {
    const [rows] = await conn.query('SELECT id, status, payment_status FROM invoice WHERE id = ? FOR UPDATE', [iid]);
    if (!rows.length) throw notFound();
    if (rows[0].status !== INVOICE_STATUS.APPROVED) {
      throw new AppError(409, 'INVOICE_NOT_APPROVED', 'Hóa đơn chưa được duyệt, chưa thể ghi nhận thanh toán');
    }
    const [r] = await conn.query(
      `UPDATE invoice SET payment_status = 'PAID', payment_method = ?, paid_at = UTC_TIMESTAMP()
        WHERE id = ? AND payment_status = 'UNPAID' AND status = 'APPROVED'`,
      [method, iid],
    );
    const inv = await fetchOne(conn, { role: ROLES.ADMIN }, iid);
    if (!inv) throw notFound();
    if (r.affectedRows !== 1) throw new AppError(409, 'INVOICE_NOT_PAYABLE', `Hóa đơn đang ở trạng thái ${inv.paymentStatus}`);
    await notify(conn, {
      patientId: inv.patient.id, appointmentId: inv.appointmentId, type: NOTIFICATION_TYPE.INVOICE_PAID,
      text: `Hóa đơn #${iid} (${vnd(inv.totalAmount)}) đã được thanh toán.`,
    });
    return inv;
  });
}
