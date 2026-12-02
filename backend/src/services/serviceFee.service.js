// Bảng giá dịch vụ: bác sĩ chọn nhanh khoản mục khi lập hóa đơn; Admin quản lý giá.
// Chỉ đọc/ghi bảng `service_fee` — không liên quan hóa đơn.
import pool from '../config/db.js';
import AppError from '../utils/AppError.js';
import * as v from '../utils/validate.js';

const notFound = () => new AppError(404, 'FEE_NOT_FOUND', 'Khoản mục phí không tồn tại');
const MAX_ITEMS = 100;

const serialize = (r) => ({
  id: r.id,
  name: r.name,
  price: r.price,
  category: r.category,
  isActive: Boolean(r.is_active),
});

/** Danh sách bảng giá. `onlyActive` dùng cho bác sĩ (chỉ thấy mục đang bật). */
export async function list({ onlyActive = false } = {}) {
  const where = onlyActive ? 'WHERE is_active = 1' : '';
  const [rows] = await pool.query(`SELECT * FROM service_fee ${where} ORDER BY category, name`);
  return rows.map(serialize);
}

export async function get(id) {
  const [rows] = await pool.query('SELECT * FROM service_fee WHERE id = ?', [v.id(id, 'id')]);
  if (!rows.length) throw notFound();
  return serialize(rows[0]);
}

export async function create(b) {
  const name = v.str(b.name, 'name', { required: true, max: 255 });
  const price = v.centsToDecimal(v.money(b.price, 'price'));
  const category = v.str(b.category, 'category', { max: 100 });
  try {
    const [r] = await pool.query(
      'INSERT INTO service_fee (name, price, category, is_active) VALUES (?, ?, ?, ?)',
      [name, price, category, b.isActive === false ? 0 : 1],
    );
    return get(r.insertId);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      throw new AppError(409, 'FEE_EXISTS', 'Đã có khoản mục phí cùng tên');
    }
    throw err;
  }
}

export async function update(id, b) {
  const fid = v.id(id, 'id');
  const fields = {};
  if (v.has(b, 'name')) fields.name = v.str(b.name, 'name', { required: true, max: 255 });
  if (v.has(b, 'price')) fields.price = v.centsToDecimal(v.money(b.price, 'price'));
  if (v.has(b, 'category')) fields.category = v.str(b.category, 'category', { max: 100 });
  if (v.has(b, 'isActive')) fields.is_active = b.isActive ? 1 : 0;
  if (!Object.keys(fields).length) throw new AppError(400, 'INVALID_INPUT', 'Không có thông tin nào để cập nhật');

  try {
    const [r] = await pool.query('UPDATE service_fee SET ? WHERE id = ?', [fields, fid]);
    if (!r.affectedRows) {
      // affectedRows = 0 khi không có gì thay đổi → kiểm tra tồn tại để phân biệt 404
      await get(fid);
    }
    return get(fid);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      throw new AppError(409, 'FEE_EXISTS', 'Đã có khoản mục phí cùng tên');
    }
    throw err;
  }
}

/** Xoá mềm: hóa đơn cũ đã lưu label/amount nên không cần giữ dòng này nữa. */
export async function remove(id) {
  const fid = v.id(id, 'id');
  const [r] = await pool.query('DELETE FROM service_fee WHERE id = ?', [fid]);
  if (!r.affectedRows) throw notFound();
  return { id: fid };
}

export const __internal = { MAX_ITEMS };
