// Kiểm thử luồng hóa đơn mới: bác sĩ lập → Admin duyệt → bệnh nhân thấy & thanh toán.
// node --test tests/invoice-approval.test.js (cần `npm run seed` trước)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, registerPatient, seedLogin, createTestDoctor, clinicDate, dbQuery, dbClose } from './helpers.js';

let admin; let doc; let p; let other;
let doneAppt; let pendingAppt;
const DAY = clinicDate(3);
const at = (hhmm) => `${DAY.date}T${hhmm}:00Z`;

const items = [{ label: 'Phí khám tổng quát', amount: 150000 }, { label: 'Xét nghiệm máu', amount: 80000 }];

/** Đặt lịch → check-in → bác sĩ nhập bệnh án ⇒ lịch DONE. */
async function finishedAppointment(patient, hhmm) {
  const a = await api('POST', '/api/appointments', { token: patient.accessToken, body: { doctorId: doc.id, startAt: at(hhmm) } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal((await api('PATCH', `/api/appointments/${a.body.data.id}/check-in`, { token: admin.accessToken })).status, 200);
  const m = await api('POST', '/api/doctor/medical-records', {
    token: doc.accessToken, body: { appointmentId: a.body.data.id, diagnosis: 'Khám định kỳ' },
  });
  assert.equal(m.status, 201);
  return a.body.data.id;
}

before(async () => {
  admin = await seedLogin('admin');
  doc = await createTestDoctor(admin.accessToken, 'apr-doc');
  p = await registerPatient('apr-patient');
  other = await registerPatient('apr-other');
  const s = await api('POST', `/api/admin/doctors/${doc.id}/schedules`, {
    token: admin.accessToken,
    body: { dayOfWeek: DAY.dow, startTime: '08:00', endTime: '23:00', slotDuration: 30, maxPatient: 20 },
  });
  assert.equal(s.status, 201);
  doneAppt = await finishedAppointment(p, '01:00');
  pendingAppt = (await api('POST', '/api/appointments', {
    token: p.accessToken, body: { doctorId: doc.id, startAt: at('02:00') },
  })).body.data.id;
});

after(dbClose);

// ── Bác sĩ lập hóa đơn ────────────────────────────────────────────────────────

test('bác sĩ lập hóa đơn cho lịch đã khám xong → trạng thái PENDING', async () => {
  const r = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: doneAppt, items },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.status, 'PENDING');
  assert.equal(r.body.data.paymentStatus, 'UNPAID');
  assert.equal(r.body.data.totalAmount, '230000.00');
  assert.deepEqual(r.body.data.items.map((i) => i.amount), ['150000.00', '80000.00']);
});

test('bác sĩ không lập được hóa đơn cho lịch chưa khám xong / trùng / sai tiền', async () => {
  const notDone = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: pendingAppt, items },
  });
  assert.equal(notDone.status, 409);
  assert.equal(notDone.body.error.code, 'INVALID_STATUS');

  const dup = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: doneAppt, items },
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'INVOICE_EXISTS');

  for (const bad of [[], [{ label: 'x', amount: -1 }], [{ label: 'x', amount: 'abc' }], [{ amount: 10 }]]) {
    const r = await api('POST', '/api/doctor/invoices', {
      token: doc.accessToken, body: { appointmentId: pendingAppt, items: bad },
    });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
});

test('bác sĩ khác không lập được hóa đơn cho lịch của bác sĩ khác', async () => {
  const doc2 = await createTestDoctor(admin.accessToken, 'apr-doc2');
  const r = await api('POST', '/api/doctor/invoices', {
    token: doc2.accessToken, body: { appointmentId: doneAppt, items },
  });
  assert.equal(r.status, 404);
});

// ── Bệnh nhân chưa thấy hóa đơn chờ duyệt ───────────────────────────────────

test('bệnh nhân KHÔNG thấy hóa đơn PENDING và không thanh toán được', async () => {
  const list = await api('GET', '/api/patient/invoices', { token: p.accessToken });
  assert.equal(list.status, 200);
  assert.equal(list.body.pagination.total, 0, 'hóa đơn chưa duyệt phải ẩn khỏi bệnh nhân');

  const [inv] = await dbQuery('SELECT id FROM invoice WHERE appointment_id = ?', [doneAppt]);
  const pay = await api('POST', `/api/patient/invoices/${inv.id}/pay-vnpay`, { token: p.accessToken, body: {} });
  assert.equal(pay.status, 409);
  assert.equal(pay.body.error.code, 'INVOICE_NOT_APPROVED');
});

// ── Admin duyệt ─────────────────────────────────────────────────────────────

test('admin duyệt hóa đơn → bệnh nhân thấy và có thể thanh toán', async () => {
  const [inv] = await dbQuery('SELECT id FROM invoice WHERE appointment_id = ?', [doneAppt]);
  const r = await api('PATCH', `/api/admin/invoices/${inv.id}/approve`, { token: admin.accessToken });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.status, 'APPROVED');
  assert.ok(r.body.data.approvedAt);

  const list = await api('GET', '/api/patient/invoices', { token: p.accessToken });
  assert.equal(list.body.pagination.total, 1);
  assert.equal(list.body.data[0].status, 'APPROVED');

  // Người khác không xem được hóa đơn này
  assert.equal((await api('GET', `/api/patient/invoices/${inv.id}`, { token: other.accessToken })).status, 404);
});

test('admin duyệt lại hóa đơn đã duyệt → 409', async () => {
  const [inv] = await dbQuery('SELECT id FROM invoice WHERE appointment_id = ?', [doneAppt]);
  const r = await api('PATCH', `/api/admin/invoices/${inv.id}/approve`, { token: admin.accessToken });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'INVOICE_ALREADY_APPROVED');
});

test('bệnh nhân không duyệt được hóa đơn (403)', async () => {
  const [inv] = await dbQuery('SELECT id FROM invoice WHERE appointment_id = ?', [doneAppt]);
  assert.equal((await api('PATCH', `/api/admin/invoices/${inv.id}/approve`, { token: p.accessToken })).status, 403);
});

// ── Vòng từ chối: admin từ chối → bác sĩ sửa → gửi lại ──────────────────────

test('admin từ chối hóa đơn → bác sĩ sửa được rồi gửi lại', async () => {
  // Tạo lịch mới + hóa đơn mới để test vòng từ chối
  const appt2 = await finishedAppointment(p, '03:00');
  const created = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: appt2, items: [{ label: 'Phí khám', amount: 100000 }] },
  });
  assert.equal(created.status, 201);
  const invId = created.body.data.id;

  // Từ chối phải có lý do
  const noReason = await api('PATCH', `/api/admin/invoices/${invId}/reject`, { token: admin.accessToken, body: {} });
  assert.equal(noReason.status, 400);

  const rej = await api('PATCH', `/api/admin/invoices/${invId}/reject`, {
    token: admin.accessToken, body: { reason: 'Sai số tiền, vui lòng kiểm tra lại' },
  });
  assert.equal(rej.status, 200, JSON.stringify(rej.body));
  assert.equal(rej.body.data.status, 'REJECTED');
  assert.equal(rej.body.data.rejectedReason, 'Sai số tiền, vui lòng kiểm tra lại');

  // Bệnh nhân vẫn chưa thấy (REJECTED không phải APPROVED)
  const list = await api('GET', '/api/patient/invoices', { token: p.accessToken });
  assert.equal(list.body.pagination.total, 1, 'chỉ hóa đơn APPROVED mới hiện với bệnh nhân');

  // Bác sĩ sửa rồi gửi lại → về PENDING
  const fixed = await api('PATCH', `/api/doctor/invoices/${invId}`, {
    token: doc.accessToken, body: { items: [{ label: 'Phí khám', amount: 120000 }] },
  });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(fixed.body.data.status, 'PENDING');
  assert.equal(fixed.body.data.totalAmount, '120000.00');
  assert.equal(fixed.body.data.rejectedReason, null);

  // Admin duyệt lại → bệnh nhân thấy
  const appr = await api('PATCH', `/api/admin/invoices/${invId}/approve`, { token: admin.accessToken });
  assert.equal(appr.status, 200);
  assert.equal(appr.body.data.totalAmount, '120000.00');
});

test('hóa đơn APPROVED không sửa được nữa (409)', async () => {
  const [inv] = await dbQuery('SELECT id FROM invoice WHERE appointment_id = ?', [doneAppt]);
  const r = await api('PATCH', `/api/doctor/invoices/${inv.id}`, {
    token: doc.accessToken, body: { items: [{ label: 'Sửa', amount: 1 }] },
  });
  assert.equal(r.status, 409);
});

// ── Thanh toán tại quầy chỉ khi đã duyệt ────────────────────────────────────

test('admin thu tiền tại quầy: hóa đơn chưa duyệt bị chặn, đã duyệt thì OK', async () => {
  // Hóa đơn chưa duyệt (lịch 3 giờ đã lập & duyệt ở test trước) — tạo cái mới chưa duyệt
  const appt3 = await finishedAppointment(p, '04:00');
  const created = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: appt3, items: [{ label: 'Phí khám', amount: 90000 }] },
  });
  const invId = created.body.data.id;

  const blocked = await api('PATCH', `/api/admin/invoices/${invId}/pay`, { token: admin.accessToken, body: { method: 'CASH' } });
  assert.equal(blocked.status, 409);

  await api('PATCH', `/api/admin/invoices/${invId}/approve`, { token: admin.accessToken });
  const paid = await api('PATCH', `/api/admin/invoices/${invId}/pay`, { token: admin.accessToken, body: { method: 'CASH' } });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.data.paymentStatus, 'PAID');
  assert.equal(paid.body.data.paymentMethod, 'CASH');
});

test('bệnh nhân không thanh toán được hóa đơn đã thu tại quầy (409)', async () => {
  const cfg = await api('GET', '/api/payments/config', { token: p.accessToken });
  const list = await api('GET', '/api/patient/invoices', { token: p.accessToken });
  const paid = list.body.data.find((i) => i.paymentStatus === 'PAID');
  if (!paid) return;
  const r = await api('POST', `/api/patient/invoices/${paid.id}/pay-vnpay`, { token: p.accessToken, body: {} });
  assert.equal(r.status, 409);
  assert.equal(cfg.status, 200);
});

// ── Admin sửa hóa đơn ───────────────────────────────────────────────────────

test('admin sửa hóa đơn PENDING → vẫn PENDING, tổng tiền cập nhật', async () => {
  const appt = await finishedAppointment(p, '05:00');
  const created = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: appt, items: [{ label: 'Phí khám', amount: 100000 }] },
  });
  assert.equal(created.status, 201);
  const invId = created.body.data.id;

  const r = await api('PATCH', `/api/admin/invoices/${invId}`, {
    token: admin.accessToken,
    body: { items: [{ label: 'Phí khám', amount: 150000 }, { label: 'Xét nghiệm', amount: 50000 }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.status, 'PENDING');
  assert.equal(r.body.data.totalAmount, '200000.00');
  assert.equal(r.body.data.items.length, 2);
});

test('admin sửa hóa đơn APPROVED chưa thanh toán → giữ nguyên APPROVED', async () => {
  const appt = await finishedAppointment(p, '06:00');
  const created = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: appt, items: [{ label: 'Phí khám', amount: 100000 }] },
  });
  const invId = created.body.data.id;
  await api('PATCH', `/api/admin/invoices/${invId}/approve`, { token: admin.accessToken });

  const r = await api('PATCH', `/api/admin/invoices/${invId}`, {
    token: admin.accessToken, body: { items: [{ label: 'Phí khám', amount: 180000 }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.status, 'APPROVED', 'admin là người duyệt nên sửa xong không cần duyệt lại');
  assert.equal(r.body.data.totalAmount, '180000.00');

  // Bệnh nhân vẫn thấy hóa đơn với tổng tiền mới
  const list = await api('GET', '/api/patient/invoices', { token: p.accessToken });
  const mine = list.body.data.find((i) => i.id === invId);
  assert.ok(mine, 'hóa đơn APPROVED vẫn hiện với bệnh nhân');
  assert.equal(mine.totalAmount, '180000.00');
});

test('admin sửa hóa đơn REJECTED → quay về PENDING, xoá lý do từ chối', async () => {
  const appt = await finishedAppointment(p, '07:00');
  const created = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: appt, items: [{ label: 'Phí khám', amount: 100000 }] },
  });
  const invId = created.body.data.id;
  await api('PATCH', `/api/admin/invoices/${invId}/reject`, {
    token: admin.accessToken, body: { reason: 'Sai số tiền' },
  });

  const r = await api('PATCH', `/api/admin/invoices/${invId}`, {
    token: admin.accessToken, body: { items: [{ label: 'Phí khám', amount: 90000 }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.status, 'PENDING');
  assert.equal(r.body.data.rejectedReason, null);
  assert.equal(r.body.data.totalAmount, '90000.00');
});

test('admin không sửa được hóa đơn đã thanh toán (409)', async () => {
  const appt = await finishedAppointment(p, '08:00');
  const created = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: appt, items: [{ label: 'Phí khám', amount: 90000 }] },
  });
  const invId = created.body.data.id;
  await api('PATCH', `/api/admin/invoices/${invId}/approve`, { token: admin.accessToken });
  await api('PATCH', `/api/admin/invoices/${invId}/pay`, { token: admin.accessToken, body: { method: 'CASH' } });

  const r = await api('PATCH', `/api/admin/invoices/${invId}`, {
    token: admin.accessToken, body: { items: [{ label: 'Phí khám', amount: 1 }] },
  });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error.code, 'INVOICE_NOT_PAYABLE');
});

test('sửa hóa đơn: bệnh nhân không được phép, dữ liệu sai bị chặn', async () => {
  const appt = await finishedAppointment(p, '09:00');
  const created = await api('POST', '/api/doctor/invoices', {
    token: doc.accessToken, body: { appointmentId: appt, items: [{ label: 'Phí khám', amount: 100000 }] },
  });
  const invId = created.body.data.id;

  // Bệnh nhân không sửa được hóa đơn của mình
  assert.equal((await api('PATCH', `/api/admin/invoices/${invId}`, {
    token: p.accessToken, body: { items: [{ label: 'x', amount: 1 }] },
  })).status, 403);

  // Bác sĩ cũng không sửa qua cổng admin
  assert.equal((await api('PATCH', `/api/admin/invoices/${invId}`, {
    token: doc.accessToken, body: { items: [{ label: 'x', amount: 1 }] },
  })).status, 403);

  // Hóa đơn không tồn tại → 404
  assert.equal((await api('PATCH', '/api/admin/invoices/999999', {
    token: admin.accessToken, body: { items: [{ label: 'x', amount: 1 }] },
  })).status, 404);

  // Khoản mục sai → 400
  for (const bad of [[], [{ label: 'x', amount: -1 }], [{ label: 'x', amount: 'abc' }], [{ amount: 10 }]]) {
    const r = await api('PATCH', `/api/admin/invoices/${invId}`, {
      token: admin.accessToken, body: { items: bad },
    });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
});

// ── Bảng giá dịch vụ ────────────────────────────────────────────────────────

test('bảng giá: bác sĩ đọc được, admin thêm/sửa/xóa được', async () => {
  const list = await api('GET', '/api/doctor/service-fees', { token: doc.accessToken });
  assert.equal(list.status, 200);
  assert.ok(list.body.data.length > 0, 'phải có sẵn bảng giá mẫu');
  assert.ok(list.body.data[0].name);
  assert.ok(list.body.data[0].price);

  const created = await api('POST', '/api/admin/service-fees', {
    token: admin.accessToken, body: { name: `Phí thử nghiệm ${Date.now()}`, price: 55500, category: 'Thử nghiệm' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.price, '55500.00');

  const upd = await api('PATCH', `/api/admin/service-fees/${created.body.data.id}`, {
    token: admin.accessToken, body: { price: 66600 },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.data.price, '66600.00');

  // Trùng tên → 409
  const dup = await api('POST', '/api/admin/service-fees', {
    token: admin.accessToken, body: { name: created.body.data.name, price: 1000 },
  });
  assert.equal(dup.status, 409);

  // Bệnh nhân không được quản lý bảng giá
  assert.equal((await api('GET', '/api/admin/service-fees', { token: p.accessToken })).status, 403);
  assert.equal((await api('POST', '/api/admin/service-fees', { token: p.accessToken, body: { name: 'x', price: 1 } })).status, 403);

  const del = await api('DELETE', `/api/admin/service-fees/${created.body.data.id}`, { token: admin.accessToken });
  assert.equal(del.status, 200);
  assert.equal((await api('GET', `/api/admin/service-fees/${created.body.data.id}`, { token: admin.accessToken })).status, 404);
});
