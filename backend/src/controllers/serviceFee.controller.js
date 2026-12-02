// Bảng giá dịch vụ — Admin quản lý, bác sĩ đọc để chọn nhanh khoản mục hóa đơn.
import * as service from '../services/serviceFee.service.js';
import { body } from '../utils/validate.js';
import { ok, created, paginated } from '../utils/response.js';

export async function list(req, res) {
  const r = await service.list({ onlyActive: req.query.onlyActive === 'true' });
  paginated(res, r, { page: 1, limit: r.length || 1, total: r.length });
}

export async function get(req, res) {
  ok(res, await service.get(req.params.id));
}

export async function create(req, res) {
  created(res, await service.create(body(req)));
}

export async function update(req, res) {
  ok(res, await service.update(req.params.id, body(req)));
}

export async function remove(req, res) {
  ok(res, await service.remove(req.params.id));
}
