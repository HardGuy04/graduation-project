"""
Lớp truy vấn dữ liệu NỘI BỘ phục vụ phần Rule-based của chatbot.

Hai chế độ (đặt trong .env qua DB_MODE):
    - "mock"  : SQLite giả lập, tự tạo schema + dữ liệu mẫu giống clinic_full.sql
                (dùng để chạy thử độc lập, không cần MySQL).
    - "mysql" : MySQL thật (database `clinic`, schema file clinic_full.sql).

Cả hai chế độ dùng CHUNG một bộ câu truy vấn (lớp SQLRepository), chỉ khác
cách kết nối -> không phải viết hàm hai lần.

Quy ước dữ liệu (theo clinic_full.sql):
    - appointment.start_at / end_at lưu UTC; giờ phòng khám = UTC+7.
      Mọi hàm ở đây trả về giờ ĐỊA PHƯƠNG (datetime đã +7h) trong khóa 'start'/'end'.
    - appointment.patient_id trỏ tới patient.id (KHÔNG phải users.id). Các hàm
      "của tôi" nhận user_id (= users.id đăng nhập) và tự JOIN qua patient.user_id /
      doctor.user_id, nên dữ liệu luôn được lọc theo chủ tài khoản.
    - Lịch hủy (CANCELLED/NO_SHOW) không chiếm khung giờ.
"""
import os
import sqlite3
from datetime import date, datetime, time, timedelta
from typing import Dict, List, Optional

from . import config

VN_OFFSET = timedelta(hours=7)
INACTIVE_APPT = ("CANCELLED", "NO_SHOW")

CLINIC_INFO = {
    "name": "Phòng khám MediCare Hub",
    "address": "123 Đường Giải Phóng, Quận Hai Bà Trưng, Hà Nội",
    "phone": "024.1234.5678",
    "open_hours": "Thứ 2 - Thứ 7, 08:00 - 17:00 (nghỉ trưa 12:00 - 13:30)",
}


# ------------------------------------------------------------------
# Hàm tiện ích thời gian / định dạng (chạy được với cả MySQL lẫn SQLite)
# ------------------------------------------------------------------
def now_local() -> datetime:
    return datetime.utcnow() + VN_OFFSET


def today_local() -> date:
    return now_local().date()


def _to_dt(v) -> Optional[datetime]:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v
    if isinstance(v, date):
        return datetime.combine(v, time())
    return datetime.fromisoformat(str(v)[:19].replace("T", " "))


def _to_date(v) -> Optional[date]:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    return date.fromisoformat(str(v)[:10])


def _local(v) -> Optional[datetime]:
    """DATETIME lưu UTC -> datetime giờ phòng khám (+7)."""
    dt = _to_dt(v)
    return dt + VN_OFFSET if dt else None


def _hhmm(v) -> str:
    """TIME: MySQL trả timedelta, SQLite trả chuỗi 'HH:MM:SS'."""
    if isinstance(v, timedelta):
        secs = int(v.total_seconds())
        return f"{secs // 3600:02d}:{(secs % 3600) // 60:02d}"
    if isinstance(v, time):
        return v.strftime("%H:%M")
    return str(v)[:5]


def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def _utc_str(local_dt: datetime) -> str:
    return (local_dt - VN_OFFSET).strftime("%Y-%m-%d %H:%M:%S")


def _day_range_utc(d: date):
    """[00:00, 24:00) của ngày địa phương d, quy về UTC (dạng chuỗi)."""
    start = datetime.combine(d, time())
    return _utc_str(start), _utc_str(start + timedelta(days=1))


# ------------------------------------------------------------------
# Repository dùng chung
# ------------------------------------------------------------------
class SQLRepository:
    """Các câu truy vấn viết một lần, dùng placeholder %s (SQLite tự đổi sang ?)."""

    def _query(self, sql: str, params=()) -> List[Dict]:
        raise NotImplementedError

    # ---------------- Thông tin chung ----------------
    def get_clinic_info(self) -> Dict[str, str]:
        # Schema chưa có bảng thông tin phòng khám -> dùng cấu hình cứng
        return CLINIC_INFO

    def get_specialties(self) -> List[str]:
        return [r["name"] for r in self._query("SELECT name FROM specialty ORDER BY id")]

    def get_specialties_full(self) -> List[Dict]:
        return self._query("SELECT id, name, description FROM specialty ORDER BY id")

    # ---------------- Bác sĩ ----------------
    def get_all_doctors(self) -> List[Dict]:
        return self._query(
            """SELECT d.id, d.user_id, u.full_name, d.degree, d.experience AS experience_years,
                      s.id AS specialty_id, s.name AS specialty, s.description
               FROM doctor d
               JOIN users u ON d.user_id = u.id
               JOIN specialty s ON d.specialty_id = s.id
               WHERE u.status = 'ACTIVE'
               ORDER BY s.id, d.id"""
        )

    def find_doctors_by_specialty(self, specialty_keyword: str) -> List[Dict]:
        return self._query(
            """SELECT u.full_name, d.degree, d.experience AS experience_years, s.name AS specialty
               FROM doctor d
               JOIN users u ON d.user_id = u.id
               JOIN specialty s ON d.specialty_id = s.id
               WHERE s.name LIKE %s AND u.status = 'ACTIVE'
               ORDER BY d.id""",
            (f"%{specialty_keyword}%",),
        )

    def find_doctor_by_name(self, name_keyword: str) -> Optional[Dict]:
        rows = self._query(
            """SELECT d.id, u.full_name, d.degree, d.experience AS experience_years,
                      s.description, s.name AS specialty
               FROM doctor d
               JOIN users u ON d.user_id = u.id
               JOIN specialty s ON d.specialty_id = s.id
               WHERE u.full_name LIKE %s AND u.status = 'ACTIVE'
               LIMIT 1""",
            (f"%{name_keyword}%",),
        )
        return rows[0] if rows else None

    def get_schedule_by_doctor_id(self, doctor_id: int) -> List[Dict]:
        rows = self._query(
            """SELECT day_of_week, start_time, end_time, slot_duration
               FROM doctor_schedule
               WHERE doctor_id = %s AND status = 'ACTIVE'
               ORDER BY day_of_week, start_time""",
            (doctor_id,),
        )
        return [
            {
                "day_of_week": int(r["day_of_week"]),
                "start_time": _hhmm(r["start_time"]),
                "end_time": _hhmm(r["end_time"]),
                "slot_duration": r["slot_duration"],
                "room": None,  # doctor_schedule không có cột phòng
            }
            for r in rows
        ]

    def get_doctors_working_on(self, d: date) -> List[Dict]:
        """Bác sĩ (ACTIVE) có lịch làm việc đúng thứ của ngày d và KHÔNG đăng ký nghỉ ngày d."""
        rows = self._query(
            """SELECT dr.id AS doctor_id, u.full_name, s.name AS specialty,
                      ds.start_time, ds.end_time
               FROM doctor_schedule ds
               JOIN doctor dr ON ds.doctor_id = dr.id
               JOIN users u ON dr.user_id = u.id
               JOIN specialty s ON dr.specialty_id = s.id
               WHERE ds.day_of_week = %s AND ds.status = 'ACTIVE' AND u.status = 'ACTIVE'
                 AND dr.id NOT IN (SELECT doctor_id FROM doctor_leave WHERE leave_date = %s)
               ORDER BY s.id, dr.id, ds.start_time""",
            (d.isoweekday(), d.isoformat()),
        )
        for r in rows:
            r["start_time"], r["end_time"] = _hhmm(r["start_time"]), _hhmm(r["end_time"])
        return rows

    def get_doctor_leaves(self, doctor_id: Optional[int] = None, from_date: Optional[date] = None,
                          on_date: Optional[date] = None, limit: int = 10) -> List[Dict]:
        where, params = ["u.status = 'ACTIVE'"], []
        if doctor_id:
            where.append("dl.doctor_id = %s"); params.append(doctor_id)
        if on_date:
            where.append("dl.leave_date = %s"); params.append(on_date.isoformat())
        if from_date:
            where.append("dl.leave_date >= %s"); params.append(from_date.isoformat())
        rows = self._query(
            f"""SELECT dl.leave_date, dl.reason, dl.doctor_id, u.full_name
                FROM doctor_leave dl
                JOIN doctor dr ON dl.doctor_id = dr.id
                JOIN users u ON dr.user_id = u.id
                WHERE {' AND '.join(where)}
                ORDER BY dl.leave_date, dl.doctor_id LIMIT %s""",
            tuple(params) + (limit,),
        )
        for r in rows:
            r["leave_date"] = _to_date(r["leave_date"])
        return rows

    def get_available_slots(self, doctor_id: int, d: date) -> Dict:
        """Khung giờ còn trống của bác sĩ trong ngày d (theo doctor_schedule, trừ ngày nghỉ
        và các lịch hẹn đang chiếm giờ; nếu là hôm nay thì bỏ các giờ đã qua)."""
        sched = self._query(
            """SELECT start_time, end_time, slot_duration FROM doctor_schedule
               WHERE doctor_id = %s AND day_of_week = %s AND status = 'ACTIVE'
               ORDER BY start_time""",
            (doctor_id, d.isoweekday()),
        )
        leave = self._query(
            "SELECT reason FROM doctor_leave WHERE doctor_id = %s AND leave_date = %s",
            (doctor_id, d.isoformat()),
        )
        if leave:
            return {"on_leave": True, "reason": leave[0]["reason"], "has_schedule": bool(sched), "slots": []}
        if not sched:
            return {"on_leave": False, "reason": None, "has_schedule": False, "slots": []}

        lo, hi = _day_range_utc(d)
        booked = self._query(
            """SELECT start_at, end_at FROM appointment
               WHERE doctor_id = %s AND start_at >= %s AND start_at < %s
                 AND status NOT IN ('CANCELLED', 'NO_SHOW')""",
            (doctor_id, lo, hi),
        )
        busy = [(_minutes(_local(b["start_at"]).strftime("%H:%M")),
                 _minutes(_local(b["end_at"]).strftime("%H:%M"))) for b in booked]
        now_min = None
        if d == today_local():
            now_min = _minutes(now_local().strftime("%H:%M"))

        slots = []
        for s in sched:
            t, end, dur = _minutes(_hhmm(s["start_time"])), _minutes(_hhmm(s["end_time"])), int(s["slot_duration"])
            while t + dur <= end:
                overlap = any(t < b_end and t + dur > b_start for b_start, b_end in busy)
                if not overlap and (now_min is None or t > now_min):
                    slots.append(f"{t // 60:02d}:{t % 60:02d}")
                t += dur
        return {"on_leave": False, "reason": None, "has_schedule": True, "slots": slots}

    # ---------------- Dữ liệu cá nhân của BỆNH NHÂN (lọc theo users.id) ----------------
    def get_my_appointments(self, user_id: int, scope: str = "upcoming", limit: int = 5) -> List[Dict]:
        cond, order = "", "DESC"
        params = [user_id]
        if scope == "upcoming":
            cond = "AND a.status IN ('PENDING','CONFIRMED','CHECKED_IN') AND a.end_at >= %s"
            params.append(_utc_str(now_local()))
            order = "ASC"
        rows = self._query(
            f"""SELECT a.id, a.start_at, a.end_at, a.status, a.reason,
                       u.full_name AS doctor, s.name AS specialty, r.name AS room
                FROM appointment a
                JOIN patient p ON a.patient_id = p.id
                JOIN doctor d ON a.doctor_id = d.id
                JOIN users u ON d.user_id = u.id
                JOIN specialty s ON d.specialty_id = s.id
                LEFT JOIN room r ON a.room_id = r.id
                WHERE p.user_id = %s {cond}
                ORDER BY a.start_at {order} LIMIT %s""",
            tuple(params) + (limit,),
        )
        for r in rows:
            r["start"], r["end"] = _local(r["start_at"]), _local(r["end_at"])
        return rows

    def get_my_medical_records(self, user_id: int, limit: int = 5) -> List[Dict]:
        rows = self._query(
            """SELECT mr.id, mr.symptoms, mr.diagnosis, mr.note, mr.follow_up_date, a.start_at,
                      u.full_name AS doctor, s.name AS specialty
               FROM medical_record mr
               JOIN appointment a ON mr.appointment_id = a.id
               JOIN patient p ON a.patient_id = p.id
               JOIN doctor d ON a.doctor_id = d.id
               JOIN users u ON d.user_id = u.id
               JOIN specialty s ON d.specialty_id = s.id
               WHERE p.user_id = %s
               ORDER BY a.start_at DESC LIMIT %s""",
            (user_id, limit),
        )
        for r in rows:
            r["start"] = _local(r["start_at"])
            r["follow_up_date"] = _to_date(r["follow_up_date"])
        return rows

    def get_my_prescription(self, user_id: int) -> Optional[Dict]:
        """Đơn thuốc của lần khám gần nhất có kê đơn."""
        head = self._query(
            """SELECT pr.id AS prescription_id, a.start_at, u.full_name AS doctor, mr.diagnosis
               FROM prescription pr
               JOIN medical_record mr ON pr.medical_record_id = mr.id
               JOIN appointment a ON mr.appointment_id = a.id
               JOIN patient p ON a.patient_id = p.id
               JOIN doctor d ON a.doctor_id = d.id
               JOIN users u ON d.user_id = u.id
               WHERE p.user_id = %s
               ORDER BY a.start_at DESC LIMIT 1""",
            (user_id,),
        )
        if not head:
            return None
        rx = head[0]
        rx["start"] = _local(rx["start_at"])
        rx["items"] = self._query(
            """SELECT medicine_name, dosage, quantity, usage_instruction
               FROM prescription_detail WHERE prescription_id = %s ORDER BY id""",
            (rx["prescription_id"],),
        )
        return rx

    def get_my_followups(self, user_id: int) -> List[Dict]:
        rows = self._query(
            """SELECT mr.follow_up_date, mr.diagnosis, u.full_name AS doctor
               FROM medical_record mr
               JOIN appointment a ON mr.appointment_id = a.id
               JOIN patient p ON a.patient_id = p.id
               JOIN doctor d ON a.doctor_id = d.id
               JOIN users u ON d.user_id = u.id
               WHERE p.user_id = %s AND mr.follow_up_date >= %s
               ORDER BY mr.follow_up_date LIMIT 5""",
            (user_id, today_local().isoformat()),
        )
        for r in rows:
            r["follow_up_date"] = _to_date(r["follow_up_date"])
        return rows

    def get_my_invoices(self, user_id: int, unpaid_only: bool = False, limit: int = 5,
                        with_details: bool = False) -> List[Dict]:
        cond = "AND i.payment_status = 'UNPAID'" if unpaid_only else ""
        rows = self._query(
            f"""SELECT i.id, i.total_amount, i.payment_status, i.payment_method, i.paid_at,
                       i.created_at, a.start_at, u.full_name AS doctor
                FROM invoice i
                JOIN appointment a ON i.appointment_id = a.id
                JOIN patient p ON a.patient_id = p.id
                JOIN doctor d ON a.doctor_id = d.id
                JOIN users u ON d.user_id = u.id
                WHERE p.user_id = %s {cond}
                ORDER BY i.created_at DESC, i.id DESC LIMIT %s""",
            (user_id, limit),
        )
        for r in rows:
            r["start"], r["paid"] = _local(r["start_at"]), _local(r["paid_at"])
            r["total_amount"] = float(r["total_amount"])
            if with_details:
                r["details"] = self._query(
                    "SELECT label, amount FROM invoice_detail WHERE invoice_id = %s ORDER BY id", (r["id"],)
                )
        return rows

    def get_my_wallet(self, user_id: int, tx_limit: int = 5) -> Optional[Dict]:
        w = self._query(
            """SELECT w.id, w.balance FROM wallet w
               JOIN patient p ON w.patient_id = p.id WHERE p.user_id = %s""",
            (user_id,),
        )
        if not w:
            return None
        wallet = {"balance": float(w[0]["balance"])}
        txs = self._query(
            """SELECT type, amount, balance_after, created_at FROM wallet_transaction
               WHERE wallet_id = %s ORDER BY created_at DESC, id DESC LIMIT %s""",
            (w[0]["id"], tx_limit),
        )
        for t in txs:
            t["time"] = _local(t["created_at"])
        wallet["transactions"] = txs
        return wallet

    def get_my_notifications(self, user_id: int, unread_only: bool = True, limit: int = 5) -> List[Dict]:
        cond = "AND n.is_read = 0" if unread_only else ""
        rows = self._query(
            f"""SELECT n.type, n.text, n.is_read, n.created_at FROM notification n
                JOIN patient p ON n.patient_id = p.id
                WHERE p.user_id = %s {cond}
                ORDER BY n.created_at DESC, n.id DESC LIMIT %s""",
            (user_id, limit),
        )
        for r in rows:
            r["time"] = _local(r["created_at"])
        return rows

    # ---------------- Dữ liệu cá nhân của BÁC SĨ (lọc theo users.id) ----------------
    def get_doctor_id_by_user(self, user_id: int) -> Optional[int]:
        rows = self._query("SELECT id FROM doctor WHERE user_id = %s", (user_id,))
        return rows[0]["id"] if rows else None

    def get_doctor_appointments_by_user(self, user_id: int, d: date) -> List[Dict]:
        lo, hi = _day_range_utc(d)
        rows = self._query(
            """SELECT a.id, a.start_at, a.end_at, a.status, a.reason,
                      pu.full_name AS patient, r.name AS room
               FROM appointment a
               JOIN doctor dr ON a.doctor_id = dr.id
               JOIN patient p ON a.patient_id = p.id
               JOIN users pu ON p.user_id = pu.id
               LEFT JOIN room r ON a.room_id = r.id
               WHERE dr.user_id = %s AND a.start_at >= %s AND a.start_at < %s
                 AND a.status NOT IN ('CANCELLED', 'NO_SHOW')
               ORDER BY a.start_at""",
            (user_id, lo, hi),
        )
        for r in rows:
            r["start"], r["end"] = _local(r["start_at"]), _local(r["end_at"])
        return rows

    def get_doctor_income(self, user_id: int, limit: int = 3) -> List[Dict]:
        rows = self._query(
            """SELECT i.period_month, i.salary, i.day_on, i.day_off, i.received
               FROM income i JOIN doctor dr ON i.doctor_id = dr.id
               WHERE dr.user_id = %s ORDER BY i.period_month DESC LIMIT %s""",
            (user_id, limit),
        )
        for r in rows:
            r["period_month"] = _to_date(r["period_month"])
            r["salary"], r["received"] = float(r["salary"]), float(r["received"])
        return rows

    # ---------------- Thống kê cho ADMIN ----------------
    def count_appointments_by_status(self, d: date) -> Dict[str, int]:
        lo, hi = _day_range_utc(d)
        rows = self._query(
            """SELECT status, COUNT(*) AS n FROM appointment
               WHERE start_at >= %s AND start_at < %s GROUP BY status""",
            (lo, hi),
        )
        return {r["status"]: int(r["n"]) for r in rows}

    def get_pending_appointments(self, limit: int = 5) -> Dict:
        total = self._query("SELECT COUNT(*) AS n FROM appointment WHERE status = 'PENDING'")[0]["n"]
        rows = self._query(
            """SELECT a.start_at, pu.full_name AS patient, du.full_name AS doctor, a.reason
               FROM appointment a
               JOIN patient p ON a.patient_id = p.id
               JOIN users pu ON p.user_id = pu.id
               JOIN doctor dr ON a.doctor_id = dr.id
               JOIN users du ON dr.user_id = du.id
               WHERE a.status = 'PENDING'
               ORDER BY a.start_at LIMIT %s""",
            (limit,),
        )
        for r in rows:
            r["start"] = _local(r["start_at"])
        return {"total": int(total), "items": rows}

    def get_unpaid_invoices_summary(self) -> Dict:
        r = self._query(
            """SELECT COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS total
               FROM invoice WHERE payment_status = 'UNPAID'"""
        )[0]
        return {"count": int(r["n"]), "total": float(r["total"])}

    def get_revenue(self, start_date: date, end_date_exclusive: date) -> Dict:
        lo = _utc_str(datetime.combine(start_date, time()))
        hi = _utc_str(datetime.combine(end_date_exclusive, time()))
        r = self._query(
            """SELECT COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS total
               FROM invoice WHERE payment_status = 'PAID' AND paid_at >= %s AND paid_at < %s""",
            (lo, hi),
        )[0]
        return {"count": int(r["n"]), "total": float(r["total"])}


# ------------------------------------------------------------------
# MySQL thật
# ------------------------------------------------------------------
class MySQLRepository(SQLRepository):
    def __init__(self, mysql_config: dict):
        self.mysql_config = mysql_config

    def _query(self, sql: str, params=()) -> List[Dict]:
        import mysql.connector
        conn = mysql.connector.connect(**self.mysql_config)
        try:
            cur = conn.cursor(dictionary=True)
            cur.execute(sql, params)
            rows = cur.fetchall()
            cur.close()
            return rows
        finally:
            conn.close()


# ------------------------------------------------------------------
# MOCK (SQLite) - cùng tên bảng/cột với clinic_full.sql
# ------------------------------------------------------------------
_MOCK_DDL = """
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT, email TEXT, phone TEXT,
    full_name TEXT, role TEXT, status TEXT DEFAULT 'ACTIVE');
CREATE TABLE IF NOT EXISTS specialty (id INTEGER PRIMARY KEY, name TEXT, description TEXT);
CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY, name TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS doctor (id INTEGER PRIMARY KEY, user_id INTEGER, specialty_id INTEGER,
    experience INTEGER, degree TEXT);
CREATE TABLE IF NOT EXISTS patient (id INTEGER PRIMARY KEY, user_id INTEGER, date_of_birth TEXT,
    gender TEXT, address TEXT);
CREATE TABLE IF NOT EXISTS doctor_schedule (id INTEGER PRIMARY KEY, doctor_id INTEGER, day_of_week INTEGER,
    start_time TEXT, end_time TEXT, slot_duration INTEGER, max_patient INTEGER, status TEXT DEFAULT 'ACTIVE');
CREATE TABLE IF NOT EXISTS doctor_leave (id INTEGER PRIMARY KEY, doctor_id INTEGER, leave_date TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS income (id INTEGER PRIMARY KEY, doctor_id INTEGER, period_month TEXT,
    salary REAL, day_on INTEGER, day_off INTEGER, received REAL);
CREATE TABLE IF NOT EXISTS appointment (id INTEGER PRIMARY KEY, patient_id INTEGER, doctor_id INTEGER,
    admin_id INTEGER, room_id INTEGER, start_at TEXT, end_at TEXT, status TEXT, reason TEXT);
CREATE TABLE IF NOT EXISTS medical_record (id INTEGER PRIMARY KEY, appointment_id INTEGER, symptoms TEXT,
    diagnosis TEXT, note TEXT, follow_up_date TEXT);
CREATE TABLE IF NOT EXISTS prescription (id INTEGER PRIMARY KEY, medical_record_id INTEGER, note TEXT);
CREATE TABLE IF NOT EXISTS prescription_detail (id INTEGER PRIMARY KEY AUTOINCREMENT, prescription_id INTEGER,
    medicine_name TEXT, dosage TEXT, quantity INTEGER, usage_instruction TEXT);
CREATE TABLE IF NOT EXISTS invoice (id INTEGER PRIMARY KEY, appointment_id INTEGER, total_amount REAL,
    payment_status TEXT, payment_method TEXT, paid_at TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS invoice_detail (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER,
    label TEXT, amount REAL);
CREATE TABLE IF NOT EXISTS wallet (id INTEGER PRIMARY KEY AUTOINCREMENT, patient_id INTEGER, balance REAL);
CREATE TABLE IF NOT EXISTS wallet_transaction (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_id INTEGER,
    invoice_id INTEGER, type TEXT, amount REAL, balance_after REAL, created_at TEXT);
CREATE TABLE IF NOT EXISTS notification (id INTEGER PRIMARY KEY AUTOINCREMENT, patient_id INTEGER,
    appointment_id INTEGER, type TEXT, text TEXT, is_read INTEGER DEFAULT 0, created_at TEXT);
"""


class MockRepository(SQLRepository):
    def __init__(self, db_path: str):
        self.db_path = db_path
        self._ensure_seeded()

    def _connect(self):
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _query(self, sql: str, params=()) -> List[Dict]:
        conn = self._connect()
        try:
            rows = conn.execute(sql.replace("%s", "?"), params).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def _ensure_seeded(self):
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        conn = self._connect()
        conn.executescript(_MOCK_DDL)
        has_data = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] > 0
        if not has_data:
            self._seed(conn)
        conn.commit()
        conn.close()

    def _seed(self, conn):
        """Dữ liệu mẫu rút gọn từ clinic_full.sql (cùng id), ngày giờ tính theo hôm nay."""
        today = today_local()

        def utc(offset_days, hhmm, minutes=0):
            h, m = map(int, hhmm.split(":"))
            dt = datetime.combine(today + timedelta(days=offset_days), time(h, m)) + timedelta(minutes=minutes)
            return _utc_str(dt)

        def day(offset_days):
            return (today + timedelta(days=offset_days)).isoformat()

        ins = lambda sql, rows: conn.executemany(sql, rows)

        ins("INSERT INTO specialty VALUES (?,?,?)", [
            (1, "Nội tổng quát", "Khám và điều trị các bệnh lý nội khoa thông thường."),
            (2, "Nhi khoa", "Chăm sóc sức khỏe trẻ em từ sơ sinh đến 15 tuổi."),
            (3, "Da liễu", "Chẩn đoán và điều trị các bệnh về da, tóc, móng."),
            (4, "Tai Mũi Họng", "Chuyên khoa các bệnh lý tai, mũi, họng."),
            (5, "Tim mạch", "Tầm soát và điều trị các bệnh lý tim mạch."),
            (6, "Cơ xương khớp", "Điều trị các vấn đề về xương khớp, vận động."),
        ])
        ins("INSERT INTO room VALUES (?,?,?)", [
            (1, "Phòng khám 101", "AVAILABLE"), (2, "Phòng khám 102", "AVAILABLE"),
            (3, "Phòng khám 103", "AVAILABLE"), (4, "Phòng khám Nhi", "AVAILABLE"),
            (5, "Phòng xét nghiệm", "MAINTENANCE"), (6, "Phòng tiểu phẫu", "AVAILABLE"),
        ])
        ins("INSERT INTO users (id,username,email,phone,full_name,role,status) VALUES (?,?,?,?,?,?,?)", [
            (1, "admin@medicare.vn", "admin@medicare.vn", "0900000000", "Quản trị viên Mai Lan", "ADMIN", "ACTIVE"),
            (101, "tranthib", "tranthib@medicare.vn", "0987654321", "BS.CKI Trần Thị Bình", "DOCTOR", "ACTIVE"),
            (102, "levancuong", "levancuong@medicare.vn", "0912233445", "BS. Lê Văn Cường", "DOCTOR", "ACTIVE"),
            (103, "phamthuha", "phamthuha@medicare.vn", "0977889900", "BS.CKII Phạm Thu Hà", "DOCTOR", "ACTIVE"),
            (104, "nguyenducminh", "nguyenducminh@medicare.vn", "0966554433", "BS. Nguyễn Đức Minh", "DOCTOR", "ACTIVE"),
            (105, "dothanhtung", "dothanhtung@medicare.vn", "0933221100", "BS.CKI Đỗ Thanh Tùng", "DOCTOR", "ACTIVE"),
            (106, "vungoclan", "vungoclan@medicare.vn", "0944556677", "BS. Vũ Ngọc Lan", "DOCTOR", "LOCKED"),
            (201, "nguyenvanan", "nguyenvanan@gmail.com", "0912345678", "Nguyễn Văn An", "PATIENT", "ACTIVE"),
            (202, "tranthibich", "tranthibich@gmail.com", "0923456789", "Trần Thị Bích", "PATIENT", "ACTIVE"),
            (203, "lehoangnam", "lehoangnam@gmail.com", "0934567890", "Lê Hoàng Nam", "PATIENT", "ACTIVE"),
            (204, "phamthiduyen", "phamthiduyen@gmail.com", "0945678901", "Phạm Thị Duyên", "PATIENT", "ACTIVE"),
            (205, "hoangminhduc", "hoangminhduc@gmail.com", "0956789012", "Hoàng Minh Đức", "PATIENT", "ACTIVE"),
            (206, "dangthutrang", "dangthutrang@gmail.com", "0967890123", "Đặng Thu Trang", "PATIENT", "ACTIVE"),
            (207, "buianhtuan", "buianhtuan@gmail.com", "0978901234", "Bùi Anh Tuấn", "PATIENT", "ACTIVE"),
            (208, "vuthimai", "vuthimai@gmail.com", "0989012345", "Vũ Thị Mai", "PATIENT", "LOCKED"),
            (209, "ngoquocbao", "ngoquocbao@gmail.com", "0990123456", "Ngô Quốc Bảo", "PATIENT", "ACTIVE"),
            (210, "dinhkhanhlinh", "dinhkhanhlinh@gmail.com", "0901234567", "Đinh Khánh Linh", "PATIENT", "ACTIVE"),
        ])
        ins("INSERT INTO doctor VALUES (?,?,?,?,?)", [
            (1, 101, 1, 8, "Chuyên khoa I"), (2, 102, 2, 6, "Thạc sĩ"), (3, 103, 3, 12, "Chuyên khoa II"),
            (4, 104, 4, 4, "Bác sĩ"), (5, 105, 5, 10, "Chuyên khoa I"), (6, 106, 6, 5, "Thạc sĩ"),
        ])
        ins("INSERT INTO patient VALUES (?,?,?,?,?)", [(i, 200 + i, None, None, None) for i in range(1, 11)])
        ins("INSERT INTO doctor_schedule VALUES (?,?,?,?,?,?,?,?)", [
            (1, 1, 1, "08:00:00", "12:00:00", 30, 8, "ACTIVE"), (2, 1, 3, "08:00:00", "12:00:00", 30, 8, "ACTIVE"),
            (3, 1, 5, "13:30:00", "17:00:00", 30, 7, "ACTIVE"), (4, 2, 2, "08:00:00", "11:30:00", 30, 7, "ACTIVE"),
            (5, 2, 4, "13:30:00", "17:00:00", 30, 7, "ACTIVE"), (6, 3, 1, "13:30:00", "17:00:00", 20, 10, "ACTIVE"),
            (7, 3, 4, "08:00:00", "12:00:00", 20, 12, "ACTIVE"), (8, 4, 2, "13:30:00", "17:00:00", 30, 7, "ACTIVE"),
            (9, 4, 5, "08:00:00", "11:30:00", 30, 7, "ACTIVE"), (10, 5, 3, "13:30:00", "17:00:00", 30, 6, "ACTIVE"),
            (11, 5, 6, "08:00:00", "11:30:00", 30, 6, "ACTIVE"), (12, 6, 2, "08:00:00", "12:00:00", 30, 8, "ACTIVE"),
        ])
        ins("INSERT INTO doctor_leave VALUES (?,?,?,?)", [
            (1, 3, day(2), "Nghỉ phép cá nhân"), (2, 5, day(6), "Tham dự hội thảo y khoa"), (3, 1, day(-1), "Nghỉ ốm"),
        ])
        ins("INSERT INTO income VALUES (?,?,?,?,?,?,?)", [
            (1, 1, today.replace(day=1).isoformat(), 15000000, 22, 2, 13750000),
        ])
        # (id, patient, doctor, admin, room, ngày lệch, giờ, số phút, trạng thái, lý do)
        appts = [
            (1001, 1, 1, 1, 1, -6, "08:00", 30, "DONE", "Đau đầu, sốt nhẹ, chóng mặt"),
            (1002, 2, 5, 1, 1, -5, "14:00", 30, "DONE", "Đau tức ngực trái khi gắng sức"),
            (1003, 3, 3, 1, 2, -5, "13:30", 20, "DONE", "Nổi mẩn đỏ, ngứa nhiều"),
            (1005, 4, 4, 1, 3, -4, "14:30", 30, "DONE", "Đau rát họng, khó nuốt"),
            (1009, 10, 1, 1, 1, -2, "09:00", 30, "DONE", "Đau thượng vị, ợ chua"),
            (1010, 8, 2, 1, 4, -1, "10:00", 30, "CANCELLED", "Ho kéo dài"),
            (1011, 1, 4, 1, 3, 0, "14:00", 30, "CONFIRMED", "Ù tai, nghe kém một bên"),
            (1012, 3, 1, 1, 1, 0, "08:30", 30, "CHECKED_IN", "Tái khám định kỳ"),
            (1013, 2, 3, None, 2, 0, "13:50", 20, "PENDING", "Viêm da tiếp xúc"),
            (1014, 6, 5, 1, 1, 1, "08:00", 30, "CONFIRMED", "Khám tim mạch định kỳ"),
            (1015, 4, 2, 1, 4, 1, "09:30", 30, "CONFIRMED", "Khám nhi"),
            (1016, 10, 6, None, 2, 2, "08:30", 30, "PENDING", "Đau khớp gối"),
            (1018, 9, 1, None, 1, 3, "08:00", 30, "PENDING", "Khám tổng quát"),
        ]
        ins("INSERT INTO appointment VALUES (?,?,?,?,?,?,?,?,?)",
            [(i, p, d, ad, rm, utc(o, h), utc(o, h, mi), st, rs) for i, p, d, ad, rm, o, h, mi, st, rs in appts])
        ins("INSERT INTO medical_record VALUES (?,?,?,?,?,?)", [
            (501, 1001, "Đau đầu, sốt nhẹ 2 ngày, hơi chóng mặt", "Cảm cúm thông thường",
             "Nghỉ ngơi, uống nhiều nước, theo dõi nhiệt độ.", day(4)),
            (502, 1002, "Đau tức ngực trái khi gắng sức, khó thở nhẹ", "Thiếu máu cơ tim cục bộ nghi ngờ, cần theo dõi thêm",
             "Hạn chế vận động mạnh, tái khám sau 2 tuần kèm điện tâm đồ.", day(9)),
            (503, 1003, "Nổi mẩn đỏ, ngứa nhiều vùng tay và thân mình", "Viêm da dị ứng",
             "Tránh tiếp xúc xà phòng mạnh, dùng kem dưỡng ẩm.", None),
            (505, 1005, "Đau rát họng, khó nuốt, ho khan", "Viêm họng cấp",
             "Súc miệng nước muối ấm, hạn chế đồ lạnh.", None),
            (508, 1009, "Đau âm ỉ vùng thượng vị, ợ chua sau ăn", "Viêm dạ dày cấp",
             "Ăn uống điều độ, tránh đồ cay nóng, rượu bia.", day(10)),
        ])
        ins("INSERT INTO prescription VALUES (?,?,?)", [(701, 501, None), (702, 502, None), (703, 503, None),
                                                       (705, 505, None), (708, 508, None)])
        ins("INSERT INTO prescription_detail (prescription_id,medicine_name,dosage,quantity,usage_instruction) VALUES (?,?,?,?,?)", [
            (701, "Paracetamol 500mg", "1 viên x 3 lần/ngày", 10, "Uống sau ăn"),
            (701, "Vitamin C 1000mg", "1 viên/ngày", 7, "Uống buổi sáng"),
            (702, "Aspirin 81mg", "1 viên/ngày", 14, "Uống sau ăn sáng"),
            (702, "Atorvastatin 20mg", "1 viên/tối", 14, "Uống trước khi ngủ"),
            (703, "Cetirizine 10mg", "1 viên/tối", 5, "Uống sau ăn tối"),
            (705, "Alphachymotrypsin", "2 viên x 2 lần/ngày", 8, "Ngậm dưới lưỡi"),
            (708, "Omeprazole 20mg", "1 viên/ngày", 14, "Uống trước ăn sáng 30 phút"),
            (708, "Domperidone 10mg", "1 viên x 2 lần/ngày", 14, "Uống trước ăn"),
        ])
        ins("INSERT INTO invoice VALUES (?,?,?,?,?,?,?)", [
            (901, 1001, 285000, "PAID", "CASH", utc(-6, "10:00"), utc(-6, "09:30")),
            (902, 1002, 570000, "PAID", "CARD", utc(-5, "16:00"), utc(-5, "15:30")),
            (903, 1003, 315000, "PAID", "TRANSFER", utc(-4, "11:00"), utc(-5, "14:30")),
            (905, 1005, 245000, "UNPAID", None, None, utc(-4, "16:00")),
            (908, 1009, 295000, "UNPAID", None, None, utc(-2, "10:30")),
            (909, 1011, 260000, "UNPAID", None, None, utc(0, "08:00")),
        ])
        ins("INSERT INTO invoice_detail (invoice_id,label,amount) VALUES (?,?,?)", [
            (901, "Phí khám Nội tổng quát", 200000), (901, "Thuốc kê đơn", 85000),
            (902, "Phí khám Tim mạch", 300000), (902, "Điện tâm đồ", 150000), (902, "Thuốc kê đơn", 120000),
            (903, "Phí khám Da liễu", 250000), (903, "Thuốc kê đơn", 65000),
            (905, "Phí khám TMH", 200000), (905, "Thuốc kê đơn", 45000),
            (908, "Phí khám Nội tổng quát", 200000), (908, "Thuốc kê đơn", 95000),
            (909, "Phí khám Tai Mũi Họng", 200000), (909, "Thuốc kê đơn", 60000),
        ])
        balances = [5000000, 12000000, 800000, 3200000, 20000000, 250000, 1500000, 6000000, 4500000, 7000000]
        ins("INSERT INTO wallet (patient_id,balance) VALUES (?,?)", [(i + 1, b) for i, b in enumerate(balances)])
        ins("INSERT INTO wallet_transaction (wallet_id,invoice_id,type,amount,balance_after,created_at) VALUES (?,?,?,?,?,?)", [
            (1, None, "TOPUP", 5000000, 5000000, utc(-10, "09:00")),
            (4, 904, "PAYMENT", 360000, 3200000, utc(-4, "11:00")),
        ])
        ins("INSERT INTO notification (patient_id,appointment_id,type,text,is_read,created_at) VALUES (?,?,?,?,?,?)", [
            (1, 1011, "CONFIRMED", f"Lịch hẹn với BS. Nguyễn Đức Minh ngày {day(0)} lúc 14:00 đã được xác nhận.", 0,
             _utc_str(now_local())),
            (8, 1010, "CANCELLED", "Rất tiếc, lịch hẹn với BS. Lê Văn Cường đã bị hủy. Vui lòng đặt lại lịch khác.", 0,
             _utc_str(now_local())),
            (6, 1014, "CONFIRMED", "Lịch hẹn với BS.CKI Đỗ Thanh Tùng đã được xác nhận.", 1, _utc_str(now_local())),
        ])


# ------------------------------------------------------------------
_repo_instance = None


def get_repository():
    """Singleton: tránh tạo lại repository (và seed mock) cho mỗi câu hỏi."""
    global _repo_instance
    if _repo_instance is None:
        if config.DB_MODE == "mysql":
            _repo_instance = MySQLRepository(config.MYSQL_CONFIG)
        else:
            _repo_instance = MockRepository(config.MOCK_DB_PATH)
    return _repo_instance
