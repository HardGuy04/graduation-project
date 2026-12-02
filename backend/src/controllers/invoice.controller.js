// Admin thao tác mọi hóa đơn (duyệt/từ chối/lập/thu tiền); bác sĩ lập & sửa hóa đơn của lịch mình;
// bệnh nhân chỉ xem hóa đơn đã duyệt của mình (patientId lấy từ token).
// Thanh toán: bệnh nhân trả trực tiếp qua VNPay; lễ tân ghi nhận thanh toán tại quầy (CASH/CARD/TRANSFER).
import * as service from '../services/invoice.service.js';
import * as payment from '../services/payment.service.js';
import { body } from '../utils/validate.js';
import { ok, created, paginated } from '../utils/response.js';

// ── Dùng chung: phạm vi do service giới hạn theo vai trò ──
export async function list(req, res) {
  const r = await service.list(req.user, req.query);
  paginated(res, r.rows, r);
}

export async function get(req, res) {
  ok(res, await service.get(req.user, req.params.id));
}

// ── Bác sĩ ──
export async function createByDoctor(req, res) {
  created(res, await service.createByDoctor(req.user, body(req)));
}

export async function updateByDoctor(req, res) {
  ok(res, await service.updateByDoctor(req.user, req.params.id, body(req)));
}

// ── Admin ──
export async function create(req, res) {
  created(res, await service.create(body(req)));
}

/** Admin sửa hóa đơn (khoản mục, tổng tiền) — quyền rộng hơn bác sĩ. */
export async function update(req, res) {
  ok(res, await service.updateByAdmin(req.params.id, body(req)));
}

/** Duyệt hóa đơn → bệnh nhân thấy & thanh toán được. */
export async function approve(req, res) {
  ok(res, await service.approve(req.params.id, req.user.id ?? null));
}

/** Từ chối hóa đơn → bác sĩ sửa rồi gửi lại. */
export async function reject(req, res) {
  ok(res, await service.reject(req.params.id, body(req)));
}

export async function payOffline(req, res) {
  ok(res, await service.payOffline(req.params.id, body(req)));
}

// ── Bệnh nhân ──
const clientIp = (req) => req.ip || req.socket?.remoteAddress || '127.0.0.1';

export async function payWithVnpay(req, res) {
  created(res, await payment.patientPayInvoice(req.user, req.params.id, body(req), { ip: clientIp(req) }));
}
