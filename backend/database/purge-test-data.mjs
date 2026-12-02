import pool from '../src/config/db.js';

// Dọn dữ liệu test rác. Mọi tài khoản email trong miền "@test.medicare.vn" TRU 3 tai khoan seed goc
// (admin + 2 bac si) ma test suite va seed.js can dung.
// Xoa theo cay FK: tim moi truong hop danh tu user xuong, chi xoa id thuoc tai khoan test.
const TEST_DOMAIN = '@test.medicare.vn';
const KEEP = [
  'quan.tri.vien@test.medicare.vn',
  'bs.tran.minh.quan@test.medicare.vn',
  'bs.nguyen.thi.thu.ha@test.medicare.vn',
];
const DRY = process.argv.includes('--dry');

const [testUsers] = await pool.query('SELECT id, email, role FROM users WHERE email LIKE ?', [`%${TEST_DOMAIN}`]);
const doomedUsers = testUsers.filter((u) => !KEEP.includes(u.email));
const userIds = doomedUsers.map((u) => u.id);
const ph = userIds.map(() => '?').join(',');

console.log(`Tai khoan trong mien test : ${testUsers.length}`);
console.log(`  GIU (seed goc)          : ${testUsers.length - doomedUsers.length}`);
console.log(`  XOA                     : ${doomedUsers.length}`);
if (!doomedUsers.length) { console.log('Khong co gi de xoa.'); await pool.end(); process.exit(0); }

const counts = {};
const del = async (table, column, ids) => {
  if (!ids.length) return;
  const p = ids.map(() => '?').join(',');
  const [r] = await pool.query(`DELETE FROM \`${table}\` WHERE \`${column}\` IN (${p})`, ids);
  counts[table] = (counts[table] || 0) + r.affectedRows;
};
const pick = async (sql, params) => (await pool.query(sql, params))[0].map((r) => r.id);

// 1. Tai khoan test -> patient / doctor / admin_profile
const patientIds = await pick('SELECT id FROM patient WHERE user_id IN (?)', [userIds]);
const doctorIds = await pick('SELECT id FROM doctor WHERE user_id IN (?)', [userIds]);
const adminIds = await pick('SELECT id FROM admin_profile WHERE user_id IN (?)', [userIds]);
console.log(`  patient=${patientIds.length} doctor=${doctorIds.length} admin=${adminIds.length}`);

// 2. Lich hen (ca cua benh nhan test va cua bac si test)
const apptIds = await pick(
  'SELECT id FROM appointment WHERE patient_id IN (?) OR doctor_id IN (?)',
  [patientIds.length ? patientIds : [0], doctorIds.length ? doctorIds : [0]],
);

// 3. Hoa don + chi tiet + payment intent (chi cua lich hen test)
const invoiceIds = await pick('SELECT id FROM invoice WHERE appointment_id IN (?)', [apptIds.length ? apptIds : [0]]);
const payIntentIds = await pick('SELECT id FROM payment_intent WHERE invoice_id IN (?) OR patient_id IN (?)',
  [invoiceIds.length ? invoiceIds : [0], patientIds.length ? patientIds : [0]]);

// 4. Benh an / don thuoc
const recordIds = await pick('SELECT id FROM medical_record WHERE appointment_id IN (?)', [apptIds.length ? apptIds : [0]]);
const prescIds = await pick('SELECT id FROM prescription WHERE medical_record_id IN (?)', [recordIds.length ? recordIds : [0]]);

// 5. Lich lam viec / nghi / thu nhap
const schedIds = await pick('SELECT id FROM doctor_schedule WHERE doctor_id IN (?)', [doctorIds.length ? doctorIds : [0]]);
const leaveIds = await pick('SELECT id FROM doctor_leave WHERE doctor_id IN (?)', [doctorIds.length ? doctorIds : [0]]);
const incomeIds = await pick('SELECT id FROM income WHERE doctor_id IN (?)', [doctorIds.length ? doctorIds : [0]]);

// 6. Thong bao
const notifIds = await pick(
  'SELECT id FROM notification WHERE patient_id IN (?) OR appointment_id IN (?)',
  [patientIds.length ? patientIds : [0], apptIds.length ? apptIds : [0]],
);

const plan = [
  ['payment_intent', 'id', payIntentIds],
  ['notification', 'id', notifIds],
  ['invoice_detail', 'invoice_id', invoiceIds],
  ['invoice', 'id', invoiceIds],
  ['prescription_detail', 'prescription_id', prescIds],
  ['prescription', 'id', prescIds],
  ['medical_record', 'id', recordIds],
  ['appointment', 'id', apptIds],
  ['doctor_schedule', 'id', schedIds],
  ['doctor_leave', 'id', leaveIds],
  ['income', 'id', incomeIds],
  ['refresh_tokens', 'user_id', userIds],
  ['doctor', 'id', doctorIds],
  ['patient', 'id', patientIds],
  ['admin_profile', 'id', adminIds],
  ['users', 'id', userIds],
];

console.log('\n=== Ke hoach xoa ===');
for (const [t, c, ids] of plan) if (ids.length) console.log(`  ${t.padEnd(20)} ${ids.length}`);

if (DRY) { console.log('\n[DRY RUN] khong thay doi gi.'); await pool.end(); process.exit(0); }

console.log('\n=== Dang xoa ===');
for (const [t, c, ids] of plan) {
  if (!ids.length) continue;
  try { await del(t, c, ids); } catch (e) { console.log(`  LOI ${t}: ${e.code} ${e.message.slice(0, 90)}`); }
}

// 7. Chuyen khoa / phong thu nghiem (chi xoa khi khong con doctor/appointment nao dung)
for (const [table, pat] of [['specialty', "name LIKE 'TEST-%' OR name LIKE '%(thu nghiem)%'"], ['room', "name LIKE 'TEST-%' OR name LIKE '%(thu nghiem)%'"]]) {
  const ids = await pick(`SELECT id FROM \`${table}\` WHERE ${pat}`);
  if (!ids.length) continue;
  try { await del(table, 'id', ids); } catch (e) { console.log(`  LOI ${table}: ${e.code}`); }
}

// 8. Login attempts cua tai khoan test
const attIds = await pick('SELECT id FROM login_attempts WHERE login_key LIKE ?', [`%${TEST_DOMAIN}`]);
if (attIds.length) { try { await del('login_attempts', 'id', attIds); } catch { /* ignore */ } }

console.log('\n=== Da xoa ===');
for (const [t, n] of Object.entries(counts)) console.log(`  ${t.padEnd(20)} ${n}`);

const [left] = await pool.query('SELECT email, role FROM users WHERE email LIKE ?', [`%${TEST_DOMAIN}`]);
console.log('\n=== Con lai trong mien test ===');
console.log(left.map((u) => `  ${u.email} (${u.role})`).join('\n'));

await pool.end();
