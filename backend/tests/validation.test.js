// Kiểm thử đơn vị lớp kiểm tra đầu vào (utils/validate.js): không cần server hay DB.
// Chạy: node --test tests/validation.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as v from '../src/utils/validate.js';

const rejects = (fn, msg) => assert.throws(fn, (e) => e.status === 400 && e.code === 'INVALID_INPUT', msg);

test('money(): chấp nhận số tiền hợp lệ, quy đổi ra "xu"', () => {
  assert.equal(v.money('150000', 'amount'), 15_000_000);
  assert.equal(v.money('150000.5', 'amount'), 15_000_050); // .5 = 50 xu
  assert.equal(v.money('0.01', 'amount'), 1);
  assert.equal(v.money(2000, 'amount'), 200_000); // chấp nhận cả number
  assert.equal(v.money('9999999999.99', 'amount'), 999_999_999_999); // đúng biên DECIMAL(12,2)
});

test('money(): từ chối số âm, quá 2 chữ số thập phân, chữ và vượt giới hạn', () => {
  rejects(() => v.money('-5', 'amount'));
  rejects(() => v.money('1.234', 'amount'));
  rejects(() => v.money('abc', 'amount'));
  rejects(() => v.money('', 'amount'));
  rejects(() => v.money('0.5', 'amount', { min: 100 }));
});

test('decimalToCents/centsToDecimal: không sai số dấu phẩy động', () => {
  // 0.1 + 0.2 !== 0.3 với float, nhưng cộng ở đơn vị "xu" thì chính xác
  const cents = v.decimalToCents('0.1') + v.decimalToCents('0.2');
  assert.equal(cents, 30);
  assert.equal(v.centsToDecimal(cents), '0.30');
  assert.equal(v.centsToDecimal(v.decimalToCents('123456.78')), '123456.78');
});

test('dateOnly(): chặn ngày không tồn tại, đòi đúng dạng YYYY-MM-DD', () => {
  assert.equal(v.dateOnly('2026-02-28', 'd'), '2026-02-28');
  assert.equal(v.dateOnly('2024-02-29', 'd'), '2024-02-29'); // năm nhuận hợp lệ
  rejects(() => v.dateOnly('2026-02-30', 'd')); // Date sẽ tự nhảy sang tháng 3 → phải chặn
  rejects(() => v.dateOnly('2025-02-29', 'd'));
  rejects(() => v.dateOnly('28/02/2026', 'd'));
});

test('timeOfDay(): chuẩn hoá HH:MM → HH:MM:SS, chặn giờ không hợp lệ', () => {
  assert.equal(v.timeOfDay('08:00', 't'), '08:00:00');
  assert.equal(v.timeOfDay('23:59:30', 't'), '23:59:30');
  rejects(() => v.timeOfDay('24:00', 't'));
  rejects(() => v.timeOfDay('8:00', 't'));
  rejects(() => v.timeOfDay('08:60', 't'));
});

test('isoDateTime(): bắt buộc có múi giờ, quy đổi đúng về UTC', () => {
  assert.equal(v.isoDateTime('2026-10-20T02:00:00Z', 't').toISOString(), '2026-10-20T02:00:00.000Z');
  assert.equal(v.isoDateTime('2026-10-20T09:00:00+07:00', 't').toISOString(), '2026-10-20T02:00:00.000Z');
  rejects(() => v.isoDateTime('2026-10-20T02:00:00', 't')); // thiếu múi giờ
  rejects(() => v.isoDateTime('2026-10-20 02:00:00Z', 't'));
  rejects(() => v.isoDateTime('2026-13-45T02:00:00Z', 't'));
});

test('id(): chỉ nhận số nguyên dương, chặn "1e3", " 1", "1.0"', () => {
  assert.equal(v.id('12', 'id'), 12);
  assert.equal(v.id(7, 'id'), 7);
  for (const bad of ['1e3', ' 1', '1.0', '0', '-1', '', 'abc', 0, -1, 1.5]) rejects(() => v.id(bad, 'id'), String(bad));
});

test('str(): bỏ ký tự điều khiển + khoảng trắng, chặn khi vượt độ dài', () => {
  assert.equal(v.str('  a\u0000b\u001Fc  ', 'x'), 'abc');
  assert.equal(v.str('dòng 1\ndòng 2', 'x', { max: 50 }), 'dòng 1\ndòng 2'); // giữ xuống dòng
  assert.equal(v.str('   ', 'x'), null); // rỗng → null, không phải chuỗi rỗng
  rejects(() => v.str('abcd', 'x', { max: 3 }));
  rejects(() => v.str(undefined, 'x', { required: true }));
  rejects(() => v.str(123, 'x'));
});

test('password(): tối thiểu 6 ký tự, tối đa 72 byte (giới hạn của bcrypt)', () => {
  assert.equal(v.password('123456'), '123456');
  rejects(() => v.password('12345'));
  rejects(() => v.password('a'.repeat(73)));
  rejects(() => v.password('á'.repeat(40))); // 40 ký tự nhưng 80 byte UTF-8
});

test('likePattern(): escape % và _ để người dùng không tạo wildcard', () => {
  assert.equal(v.likePattern('Nguyễn'), '%Nguyễn%');
  assert.equal(v.likePattern('50%_off'), '%50\\%\\_off%');
  assert.equal(v.likePattern('a\\b'), '%a\\\\b%');
  assert.equal(v.likePattern(''), null);
});

test('pagination(): mặc định 1/20, chặn limit > 100 và page < 1', () => {
  assert.deepEqual(v.pagination({}), { page: 1, limit: 20, offset: 0 });
  assert.deepEqual(v.pagination({ page: '3', limit: '5' }), { page: 3, limit: 5, offset: 10 });
  rejects(() => v.pagination({ limit: '101' }));
  rejects(() => v.pagination({ page: '0' }));
  rejects(() => v.pagination({ page: 'abc' }));
});

test('clinicToUtc/utcToClinic: quy đổi qua lại đúng với múi giờ +07:00', () => {
  const utc = v.clinicToUtc('2026-12-12', '08:00');
  assert.equal(utc.toISOString(), '2026-12-12T01:00:00.000Z');
  const back = v.utcToClinic(utc);
  assert.equal(back.date, '2026-12-12');
  assert.equal(back.time, '08:00:00');
  assert.equal(back.dow, 6); // 12/12/2026 là Thứ 7
  // Ngày theo giờ phòng khám, không phải theo UTC
  assert.equal(v.utcToClinic(new Date('2026-12-11T18:00:00Z')).date, '2026-12-12');
});

test('email(): chuẩn hoá chữ thường, chặn định dạng sai', () => {
  assert.equal(v.email('  ABC@X.com '), 'abc@x.com');
  rejects(() => v.email('khong-co-a-cong'));
  rejects(() => v.email('a@b'));
  rejects(() => v.email('a b@c.com'));
});

test('optionalId()/oneOf(): bỏ qua giá trị rác từ query string, vẫn chặn id sai', () => {
  for (const empty of ['', '   ', undefined, null, 'undefined', 'null', 'NaN']) {
    assert.equal(v.optionalId(empty, 'patientId'), null, String(empty));
    assert.equal(v.oneOf(empty, 'status', ['PENDING'], { required: false }), null, String(empty));
  }
  assert.equal(v.optionalId('12', 'patientId'), 12);
  for (const bad of ['0', '-1', '1e3', ' 1', '1.0', 'abc']) rejects(() => v.optionalId(bad, 'patientId'), bad);
});

test('oneOf()/bool(): chuẩn hoá và chặn giá trị lạ', () => {
  assert.equal(v.oneOf('male', 'gender', ['MALE', 'FEMALE']), 'MALE');
  rejects(() => v.oneOf('GAY', 'gender', ['MALE', 'FEMALE']));

  assert.equal(v.bool('true', 'f'), true);
  assert.equal(v.bool(1, 'f'), true);
  assert.equal(v.bool('0', 'f'), false);
  rejects(() => v.bool('yes', 'f'));
});
