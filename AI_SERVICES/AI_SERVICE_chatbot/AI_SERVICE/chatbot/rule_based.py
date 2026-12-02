"""
Xử lý theo hướng Rule-based: nhận diện các câu hỏi liên quan tới DỮ LIỆU NỘI BỘ
của phòng khám và truy vấn trực tiếp từ cơ sở dữ liệu (mock SQLite khi test,
MySQL thật khi đã tích hợp vào dự án chính) để trả lời chính xác, không cần qua
model AI.

Phạm vi xử lý:
    1. Thông tin phòng khám (địa chỉ, điện thoại, giờ làm việc)
    2. Chuyên khoa & danh sách bác sĩ (theo chuyên khoa / theo ngày làm việc)
    3. Bác sĩ theo tên: thông tin, lịch làm việc, ngày nghỉ, khung giờ còn trống
    4. Dữ liệu cá nhân của BỆNH NHÂN đang đăng nhập: lịch hẹn, hồ sơ bệnh án,
       đơn thuốc, tái khám, hóa đơn, ví, thông báo
    5. Dữ liệu của BÁC SĨ đang đăng nhập: lịch khám trong ngày, thu nhập
    6. Thống kê cho ADMIN: lịch hẹn chờ duyệt, hóa đơn chưa thanh toán, doanh thu

Bảo mật: dữ liệu cá nhân CHỈ được lấy theo `user_id` và `role` do main.py truyền
vào từ phiên đăng nhập (token), tuyệt đối không lấy từ nội dung câu hỏi.

Đây là lớp được ưu tiên kiểm tra TRƯỚC khi chuyển câu hỏi sang mô hình phân
loại ý định (intent_classifier) dùng cho kiến thức y tế chung.
"""
import re
from datetime import date, timedelta
from typing import Dict, List, Optional

from . import database

# ---------------------------------------------------------------------------
# Hằng số & tiện ích định dạng
# ---------------------------------------------------------------------------
_DAY_NAMES = {
    0: "Chủ nhật", 7: "Chủ nhật", 1: "Thứ 2", 2: "Thứ 3",
    3: "Thứ 4", 4: "Thứ 5", 5: "Thứ 6", 6: "Thứ 7",
}

_APPT_STATUS = {
    "PENDING": "Chờ xác nhận",
    "CONFIRMED": "Đã xác nhận",
    "CHECKED_IN": "Đã check-in",
    "DONE": "Đã hoàn thành",
    "CANCELLED": "Đã hủy",
    "NO_SHOW": "Vắng mặt",
}

_WALLET_TX = {"TOPUP": "Nạp tiền", "PAYMENT": "Thanh toán", "REFUND": "Hoàn tiền"}

MSG_NEED_LOGIN = "Bạn cần đăng nhập tài khoản để xem thông tin này."
MSG_ADMIN_ONLY = "Thông tin thống kê này chỉ dành cho tài khoản quản trị viên."
MSG_DOCTOR_ONLY = "Thông tin này chỉ dành cho tài khoản bác sĩ."
MSG_PATIENT_ONLY = "Thông tin này chỉ có ở tài khoản bệnh nhân."


def _day_name(day_of_week: int) -> str:
    return _DAY_NAMES.get(day_of_week, f"Ngày {day_of_week}")


def _money(v) -> str:
    return f"{int(round(float(v))):,}".replace(",", ".") + "đ"


def _fmt_dt(dt) -> str:
    return dt.strftime("%H:%M %d/%m/%Y") if dt else ""


def _fmt_date(d) -> str:
    return d.strftime("%d/%m/%Y") if d else ""


def _bullets(lines: List[str]) -> str:
    return "\n- " + "\n- ".join(lines)


def _has(pattern: str, text: str) -> bool:
    return re.search(pattern, text) is not None


# ---------------------------------------------------------------------------
# Phân tích ngày trong câu hỏi
# ---------------------------------------------------------------------------
_WEEKDAYS = [
    (r"chủ nhật|\bcn\b", 7),
    (r"thứ (?:hai|2)\b", 1),
    (r"thứ (?:ba|3)\b", 2),
    (r"thứ (?:tư|4)\b", 3),
    (r"thứ (?:năm|5)\b", 4),
    (r"thứ (?:sáu|6)\b", 5),
    (r"thứ (?:bảy|7)\b", 6),
]


def _parse_date(raw_text: str, t: str) -> Optional[date]:
    """Trả về ngày được nhắc tới trong câu hỏi (None nếu không nhắc ngày nào)."""
    today = database.today_local()
    if "hôm nay" in t or "bây giờ" in t or "hiện tại" in t:
        return today
    if "ngày mai" in t or re.search(r"\bmai\b", t):
        return today + timedelta(days=1)
    if "ngày kia" in t or "ngày mốt" in t:
        return today + timedelta(days=2)
    if "hôm qua" in t:
        return today - timedelta(days=1)

    m = re.search(r"\b(\d{1,2})\s*[/\-]\s*(\d{1,2})(?:\s*[/\-]\s*(\d{2,4}))?\b", raw_text)
    if m:
        d, mo = int(m.group(1)), int(m.group(2))
        y = int(m.group(3)) if m.group(3) else today.year
        if y < 100:
            y += 2000
        try:
            return date(y, mo, d)
        except ValueError:
            pass
    m = re.search(r"ngày\s+(\d{1,2})\b", t)
    if m:
        d = int(m.group(1))
        try:
            cand = date(today.year, today.month, d)
            if cand < today:  # ngày đã qua trong tháng -> hiểu là tháng sau
                ny, nm = (today.year + 1, 1) if today.month == 12 else (today.year, today.month + 1)
                cand = date(ny, nm, d)
            return cand
        except ValueError:
            pass
    for pat, iso in _WEEKDAYS:
        if re.search(pat, t):
            return today + timedelta(days=(iso - today.isoweekday()) % 7)
    return None


def _date_label(d: date) -> str:
    today = database.today_local()
    if d == today:
        return f"hôm nay ({_fmt_date(d)})"
    if d == today + timedelta(days=1):
        return f"ngày mai ({_fmt_date(d)})"
    return f"{_day_name(d.isoweekday())} {_fmt_date(d)}"


def _parse_period(t: str):
    """Khoảng thời gian cho thống kê doanh thu: (start, end_exclusive, nhãn)."""
    today = database.today_local()
    if "hôm qua" in t:
        d = today - timedelta(days=1)
        return d, today, "hôm qua"
    if "tháng trước" in t:
        first = today.replace(day=1)
        prev_last = first - timedelta(days=1)
        return prev_last.replace(day=1), first, "tháng trước"
    if "tháng này" in t or "trong tháng" in t:
        first = today.replace(day=1)
        nxt = (first + timedelta(days=32)).replace(day=1)
        return first, nxt, "tháng này"
    if "tuần này" in t:
        start = today - timedelta(days=today.isoweekday() - 1)
        return start, start + timedelta(days=7), "tuần này"
    return today, today + timedelta(days=1), "hôm nay"


# ---------------------------------------------------------------------------
# Trích tên bác sĩ / chuyên khoa
# ---------------------------------------------------------------------------
_NAME_STOP = (
    r"làm việc|khám|có|còn|lịch|chuyên khoa|thông tin|là ai|ở đâu|nghỉ|hôm nay|hôm qua|"
    r"ngày|thứ (?:[2-7]|hai|ba|tư|năm|sáu|bảy)|chủ nhật|tuần này|tuần sau|giờ|trống|không|"
    r"kinh nghiệm|trình độ|học vị|tốt nghiệp|mấy|bao nhiêu|đang|vào|lúc|buổi|ca sáng|ca chiều|"
    r"ra sao|thế nào|như thế nào|là gì|bao lâu|đi làm"
)
_NON_NAME_WORDS = {"nào", "gì", "ai", "đó", "này", "ấy", "nao", "gi", "ai đó", "ơi"}


def _extract_doctor_name(raw_text: str) -> Optional[str]:
    """Trích thô tên bác sĩ được nhắc tới, ví dụ:
    'lịch làm việc của bác sĩ Nguyễn Văn An' -> 'Nguyễn Văn An'
    Đây là cách trích xuất đơn giản (heuristic), đủ dùng cho demo/test;
    có thể nâng cấp bằng NER tiếng Việt ở phiên bản sau.
    """
    m = re.search(r"b[áa]c\s*s[ĩi]\.?\s+([^\?\.,!]+)", raw_text, re.IGNORECASE)
    if not m:
        m = re.search(r"\bbs\.?\s+([^\?\.,!]+)", raw_text, re.IGNORECASE)
    if not m:
        return None
    candidate = m.group(1).strip()
    # cắt bỏ phần đuôi là các cụm hỏi thường gặp, chỉ giữ lại phần tên
    candidate = re.split(rf"\b(?:{_NAME_STOP})\b", candidate, flags=re.IGNORECASE)[0].strip()
    if not candidate or candidate.lower() in _NON_NAME_WORDS:
        return None
    return candidate


_SPECIALTY_ALIASES = [  # (regex trong câu hỏi, chuỗi con có trong tên chuyên khoa)
    (r"\bnhi\b", "nhi"),
    (r"\btmh\b", "tai mũi họng"),
    (r"xương khớp", "xương khớp"),
    (r"\bnội\b|nội khoa", "nội"),
    (r"\btim\b", "tim mạch"),
]


def _match_specialty_keyword(text_norm: str, specialties) -> Optional[str]:
    for name in specialties:
        if name.lower() in text_norm:
            return name
    for pat, frag in _SPECIALTY_ALIASES:
        if re.search(pat, text_norm):
            for name in specialties:
                if frag in name.lower():
                    return name
    return None


def _is_specialty_text(candidate: str, specialties) -> bool:
    c = candidate.lower()
    return any(c in s.lower() or s.lower() in c for s in specialties)


# ---------------------------------------------------------------------------
# Bác sĩ: thông tin / lịch / nghỉ / giờ trống / danh sách
# ---------------------------------------------------------------------------
def _answer_doctor_by_name(repo, doctor: Dict, raw_text: str, t: str) -> str:
    name = doctor["full_name"]

    if "nghỉ" in t:
        leaves = repo.get_doctor_leaves(doctor_id=doctor["id"], from_date=database.today_local())
        if not leaves:
            return f"{name} hiện chưa đăng ký ngày nghỉ nào sắp tới."
        lines = [f"{_fmt_date(l['leave_date'])}" + (f" ({l['reason']})" if l.get("reason") else "") for l in leaves]
        return f"Các ngày nghỉ sắp tới của {name}:" + _bullets(lines)

    if _has(r"trống|còn chỗ|khung giờ|còn giờ|còn lịch|còn slot", t):
        d = _parse_date(raw_text, t) or database.today_local()
        if d < database.today_local():
            return "Ngày bạn hỏi đã qua, vui lòng chọn một ngày từ hôm nay trở đi."
        info = repo.get_available_slots(doctor["id"], d)
        label = _date_label(d)
        if info["on_leave"]:
            reason = f" ({info['reason']})" if info.get("reason") else ""
            return f"{name} nghỉ vào {label}{reason}. Bạn có thể chọn ngày khác."
        if not info["has_schedule"]:
            return f"{name} không có lịch làm việc vào {label}."
        if not info["slots"]:
            return f"{name} đã kín lịch vào {label}. Bạn có thể chọn ngày khác."
        return f"Các khung giờ còn trống của {name} vào {label}: " + ", ".join(info["slots"]) + "."

    if _has(r"lịch làm việc|lịch khám|làm việc ngày nào|khám ngày nào|lịch trực|làm việc thứ mấy|làm việc vào|đi làm", t):
        schedule = repo.get_schedule_by_doctor_id(doctor["id"])
        if not schedule:
            return f"Hiện chưa có lịch làm việc được cập nhật cho {name}."
        lines = [
            f"{_day_name(s['day_of_week'])}: {s['start_time']} - {s['end_time']}"
            + (f" tại {s['room']}" if s.get("room") else "")
            for s in schedule
        ]
        return f"Lịch làm việc của {name}:" + _bullets(lines)

    return (
        f"{name} - {doctor['degree']}, {doctor['experience_years']} năm kinh nghiệm, "
        f"chuyên khoa {doctor['specialty']}. {doctor.get('description') or ''}"
    ).strip()


def _group_by_doctor(rows: List[Dict]) -> str:
    grouped: Dict[str, Dict] = {}
    for r in rows:
        g = grouped.setdefault(r["full_name"], {"specialty": r["specialty"], "slots": []})
        g["slots"].append(f"{r['start_time']}-{r['end_time']}")
    return _bullets([f"{n} ({g['specialty']}): " + ", ".join(g["slots"]) for n, g in grouped.items()])


def _answer_doctors_working(repo, d: date, specialty: Optional[str]) -> str:
    rows = repo.get_doctors_working_on(d)
    if specialty:
        rows = [r for r in rows if r["specialty"] == specialty]
    label = _date_label(d)
    scope = f" chuyên khoa {specialty}" if specialty else ""
    if not rows:
        return f"Hiện không có bác sĩ{scope} làm việc vào {label}. Bạn có thể chọn ngày khác."
    return f"Các bác sĩ{scope} làm việc vào {label}:" + _group_by_doctor(rows)


def _answer_all_doctors(repo) -> str:
    doctors = repo.get_all_doctors()
    if not doctors:
        return "Hiện chưa có thông tin bác sĩ trong hệ thống."
    by_spec: Dict[str, List[str]] = {}
    for d in doctors:
        by_spec.setdefault(d["specialty"], []).append(
            f"{d['full_name']} ({d['degree']}, {d['experience_years']} năm kinh nghiệm)"
        )
    lines = [f"{s}: " + "; ".join(names) for s, names in by_spec.items()]
    return "Danh sách bác sĩ của phòng khám:" + _bullets(lines)


def _answer_leaves_all(repo, d: Optional[date]) -> str:
    if d:
        leaves = repo.get_doctor_leaves(on_date=d)
        label = _date_label(d)
        if not leaves:
            return f"Không có bác sĩ nào đăng ký nghỉ vào {label}."
        return f"Các bác sĩ nghỉ vào {label}:" + _bullets(
            [f"{l['full_name']}" + (f" ({l['reason']})" if l.get("reason") else "") for l in leaves]
        )
    leaves = repo.get_doctor_leaves(from_date=database.today_local())
    if not leaves:
        return "Hiện chưa có bác sĩ nào đăng ký nghỉ trong thời gian tới."
    return "Các lịch nghỉ sắp tới của bác sĩ:" + _bullets(
        [f"{_fmt_date(l['leave_date'])} - {l['full_name']}" + (f" ({l['reason']})" if l.get("reason") else "")
         for l in leaves]
    )


# ---------------------------------------------------------------------------
# Dữ liệu cá nhân / thống kê theo vai trò
# ---------------------------------------------------------------------------
_PERSONAL_RE = re.compile(r"\b(?:của tôi|của mình|tôi|mình|cho tôi|cho mình)\b")

# Câu hỏi dạng "hướng dẫn / chính sách / ý nghĩa" -> để cho model ML trả lời kiến thức chung
_HOWTO_RE = re.compile(
    r"làm sao|làm thế nào|như thế nào|thế nào|cách nào|bằng cách|hướng dẫn|"
    r"muốn (?:hủy|huỷ|đổi|đặt|dời|nạp|thanh toán|xin|mua)|có thể (?:hủy|huỷ|đổi)|"
    r"được không|có mất phí|mất phí|chính sách|bao lâu(?! nữa)|nghĩa là|là gì|có nghĩa"
)


def _detect_topic(t: str, personal: bool) -> Optional[str]:
    """Nhận diện chủ đề dữ liệu nội bộ cần truy vấn (None nếu không thuộc nhóm này)."""
    # Câu hỏi dạng hướng dẫn / chính sách / ý nghĩa -> để model ML trả lời kiến thức chung
    if _HOWTO_RE.search(t):
        return None

    # ----- Chủ đề thống kê (admin) / thu nhập (bác sĩ) -----
    if _has(r"doanh thu|tổng thu", t):
        return "revenue"
    if _has(r"thu nhập|tiền lương|\blương\b", t):
        return "income"
    if _has(r"chờ duyệt|chờ xác nhận|chưa duyệt", t) and _has(r"lịch hẹn|lịch khám|lịch", t):
        return "pending"
    if _has(r"bao nhiêu lịch|số lượng lịch|tổng số lịch|thống kê lịch", t):
        return "stats"

    # ----- Chủ đề cá nhân -----
    if _has(r"số dư|ví của (?:tôi|mình)|trong ví (?:của (?:tôi|mình) )?còn|ví còn", t):
        return "wallet"

    if "thông báo" in t and _has(r"chưa đọc|mới|của tôi|của mình|tôi có", t) \
            and not _has(r"bật|tắt|cài đặt|không nhận|không thấy|không hiện", t):
        return "notifications"

    if (_has(r"hóa đơn", t) and (personal or _has(r"chưa thanh toán|chưa trả|gần nhất|lần khám|xem hóa đơn", t))
            and not _has(r"khi nào|bao giờ|\blập\b|xuất|\bvat\b|hóa đơn đỏ|tại sao|vì sao|rồi mà|bị trừ|lỗi|thất bại", t)) \
            or _has(r"tiền khám.*(?:cần|phải) trả", t) \
            or (personal and _has(r"(?:cần|phải) trả bao nhiêu|nợ bao nhiêu|phải thanh toán", t)):
        return "invoices"

    if (_has(r"đơn thuốc|toa thuốc|thuốc gì theo đơn|kê cho (?:tôi|mình) thuốc|thuốc đã được kê|được kê (?:những )?thuốc", t)
            and (personal or _has(r"gần nhất|gần đây|lần trước|đã được kê", t))
            and not _has(r"kê đơn|xin đơn|xin thuốc|\bmua\b|nhà thuốc|hiệu thuốc|tự ý", t)):
        return "prescription"

    if (_has(r"hồ sơ bệnh án|bệnh án|hồ sơ khám|lịch sử khám|các lần khám trước|kết quả khám|chẩn đoán lần|khám bệnh cũ|đã khám (?:những )?gì", t)
            and (personal or _has(r"gần nhất|lần trước|gần đây|lịch sử khám|các lần khám|\bcũ\b|trước đây", t))
            and not _has(r"bảo mật|riêng tư|ai được|ai xem|sao chép|lấy bản|photo|cấp bản", t)):
        return "history"

    if _has(r"tái khám|quay lại khám|khám lại", t) \
            and (personal or _has(r"khi nào|ngày nào|bao giờ|lịch tái khám|có lịch|bác sĩ dặn|ngày hẹn|bao lâu nữa", t)) \
            and not _has(r"có cần|có phải|có mất|\bphí\b|bắt buộc|quên|lỡ", t):
        return "followup"

    if (_has(r"lịch hẹn|lịch khám|cuộc hẹn|đặt lịch chưa|đã đặt (?:những |các )?lịch|lịch đã đặt", t)
            and (personal or _has(r"sắp tới", t))
            and not _has(r"hủy|huỷ|đổi|dời|hoãn|quên|lỡ|\btrễ\b|bỏ lỡ|từ chối|nghĩa|làm sao|\bcách\b|thông báo", t)
            and not _has(r"(?<!đã )đặt lịch(?! chưa)|cần đặt|muốn hẹn|hẹn bác sĩ|đặt hẹn", t)
            and not _has(r"của (?:bác sĩ|bs)\b", t)):
        return "appointments"

    return None


def _answer_my_appointments(repo, uid, t: str) -> str:
    scope = "all" if _has(r"lịch sử|đã khám|trước đây|đã qua|tất cả|toàn bộ", t) else "upcoming"
    rows = repo.get_my_appointments(uid, scope=scope, limit=5)
    if not rows:
        if scope == "upcoming":
            return "Bạn hiện không có lịch hẹn nào sắp tới. Bạn có thể đặt lịch khám mới trong mục Đặt lịch."
        return "Bạn chưa có lịch hẹn nào trong hệ thống."
    lines = []
    for r in rows:
        room = f", {r['room']}" if r.get("room") else ""
        lines.append(
            f"{_fmt_dt(r['start'])} - {r['doctor']} ({r['specialty']}){room} - "
            f"{_APPT_STATUS.get(r['status'], r['status'])}"
        )
    title = "Các lịch hẹn sắp tới của bạn:" if scope == "upcoming" else "Các lịch hẹn gần đây của bạn:"
    return title + _bullets(lines)


def _answer_my_history(repo, uid) -> str:
    rows = repo.get_my_medical_records(uid, limit=3)
    if not rows:
        return "Bạn chưa có hồ sơ khám bệnh nào trong hệ thống."
    lines = []
    for r in rows:
        s = f"{_fmt_dt(r['start'])} - {r['doctor']} ({r['specialty']}): {r['diagnosis']}"
        if r.get("follow_up_date"):
            s += f" (tái khám: {_fmt_date(r['follow_up_date'])})"
        lines.append(s)
    return "Lịch sử khám bệnh gần đây của bạn:" + _bullets(lines)


def _answer_my_prescription(repo, uid) -> str:
    rx = repo.get_my_prescription(uid)
    if not rx:
        return "Bạn chưa có đơn thuốc nào trong hệ thống."
    items = [
        f"{i['medicine_name']} - {i['dosage']} - SL: {i['quantity']}"
        + (f" - {i['usage_instruction']}" if i.get("usage_instruction") else "")
        for i in rx["items"]
    ]
    head = f"Đơn thuốc gần nhất của bạn (khám ngày {_fmt_dt(rx['start'])}, {rx['doctor']}):"
    return head + _bullets(items) + "\nHãy dùng thuốc đúng liều và theo hướng dẫn của bác sĩ."


def _answer_my_followups(repo, uid) -> str:
    rows = repo.get_my_followups(uid)
    if not rows:
        return "Hiện bạn chưa có lịch tái khám nào sắp tới do bác sĩ dặn."
    return "Lịch tái khám sắp tới của bạn:" + _bullets(
        [f"{_fmt_date(r['follow_up_date'])} - {r['doctor']} ({r['diagnosis']})" for r in rows]
    )


def _answer_my_invoices(repo, uid, t: str) -> str:
    unpaid = _has(r"chưa thanh toán|chưa trả|cần trả|phải trả|còn nợ", t)
    rows = repo.get_my_invoices(uid, unpaid_only=unpaid, limit=5)
    if not rows:
        return "Bạn không có hóa đơn chưa thanh toán nào." if unpaid else "Bạn chưa có hóa đơn nào trong hệ thống."
    lines = [
        f"Hóa đơn #{r['id']} ({_fmt_date(r['start'])}, {r['doctor']}): {_money(r['total_amount'])} - "
        + ("Đã thanh toán" if r["payment_status"] == "PAID" else "Chưa thanh toán")
        for r in rows
    ]
    if unpaid:
        total = sum(r["total_amount"] for r in rows)
        return f"Bạn có {len(rows)} hóa đơn chưa thanh toán (tổng {_money(total)}):" + _bullets(lines)
    return "Các hóa đơn gần đây của bạn:" + _bullets(lines)


def _answer_my_wallet(repo, uid) -> str:
    w = repo.get_my_wallet(uid, tx_limit=3)
    if not w:
        return "Tài khoản của bạn chưa có ví thanh toán."
    msg = f"Số dư ví thanh toán của bạn hiện là {_money(w['balance'])}."
    if w["transactions"]:
        lines = [
            f"{_fmt_dt(x['time'])}: {_WALLET_TX.get(x['type'], x['type'])} {_money(x['amount'])} "
            f"(số dư sau: {_money(x['balance_after'])})"
            for x in w["transactions"]
        ]
        msg += "\nGiao dịch gần đây:" + _bullets(lines)
    return msg


def _answer_my_notifications(repo, uid, t: str) -> str:
    unread = _has(r"chưa đọc|mới", t)
    rows = repo.get_my_notifications(uid, unread_only=unread, limit=5)
    if not rows:
        return "Bạn không có thông báo chưa đọc nào." if unread else "Bạn chưa có thông báo nào."
    title = "Thông báo chưa đọc của bạn:" if unread else "Thông báo gần đây của bạn:"
    return title + _bullets([f"{_fmt_dt(r['time'])}: {r['text']}" for r in rows])


def _answer_doctor_day(repo, uid, raw_text: str, t: str) -> str:
    d = _parse_date(raw_text, t) or database.today_local()
    rows = repo.get_doctor_appointments_by_user(uid, d)
    label = _date_label(d)
    if not rows:
        return f"Bạn không có lịch khám nào vào {label}."
    lines = [
        f"{r['start'].strftime('%H:%M')} - {r['end'].strftime('%H:%M')}: {r['patient']}"
        + (f" - {r['reason']}" if r.get("reason") else "")
        + f" [{_APPT_STATUS.get(r['status'], r['status'])}]"
        for r in rows
    ]
    return f"Bạn có {len(rows)} lịch khám vào {label}:" + _bullets(lines)


def _answer_doctor_income(repo, uid, t: str) -> str:
    rows = repo.get_doctor_income(uid, limit=3)
    if not rows:
        return "Hiện chưa có dữ liệu thu nhập của bạn trong hệ thống."
    if "tháng này" in t:
        cur = database.today_local().replace(day=1)
        rows = [r for r in rows if r["period_month"] == cur]
        if not rows:
            return "Thu nhập tháng này của bạn chưa được cập nhật."
    lines = [
        f"Tháng {r['period_month'].strftime('%m/%Y')}: lương {_money(r['salary'])}, "
        f"{r['day_on']} ngày làm, {r['day_off']} ngày nghỉ, thực nhận {_money(r['received'])}"
        for r in rows
    ]
    return "Thu nhập của bạn:" + _bullets(lines)


def _answer_admin(repo, topic: str, raw_text: str, t: str) -> str:
    if topic == "pending":
        data = repo.get_pending_appointments(limit=5)
        if data["total"] == 0:
            return "Hiện không có lịch hẹn nào đang chờ duyệt."
        lines = [
            f"{_fmt_dt(r['start'])} - {r['patient']} khám {r['doctor']}" + (f" ({r['reason']})" if r.get("reason") else "")
            for r in data["items"]
        ]
        extra = f" (hiển thị {len(lines)} lịch gần nhất)" if data["total"] > len(lines) else ""
        return f"Hiện có {data['total']} lịch hẹn đang chờ duyệt{extra}:" + _bullets(lines)

    if topic == "invoices":
        s = repo.get_unpaid_invoices_summary()
        return f"Hiện có {s['count']} hóa đơn chưa thanh toán, tổng giá trị {_money(s['total'])}."

    if topic == "revenue":
        start, end, label = _parse_period(t)
        r = repo.get_revenue(start, end)
        return f"Doanh thu {label}: {_money(r['total'])} từ {r['count']} hóa đơn đã thanh toán."

    # stats / appointments: thống kê lịch hẹn theo trạng thái của một ngày
    d = _parse_date(raw_text, t) or database.today_local()
    counts = repo.count_appointments_by_status(d)
    label = _date_label(d)
    if not counts:
        return f"Không có lịch hẹn nào vào {label}."
    lines = [f"{_APPT_STATUS.get(k, k)}: {v}" for k, v in counts.items()]
    return f"Thống kê lịch hẹn {label} (tổng {sum(counts.values())}):" + _bullets(lines)


def _answer_by_role(repo, topic: str, role: str, user_id, raw_text: str, t: str, personal: bool) -> str:
    """Điều hướng chủ đề dữ liệu nội bộ theo vai trò của người đang đăng nhập."""
    # ---------- ADMIN ----------
    if role == "admin":
        if topic in ("pending", "revenue", "stats", "appointments"):
            return _answer_admin(repo, topic if topic != "appointments" else "stats", raw_text, t)
        if topic == "invoices":
            return _answer_admin(repo, "invoices", raw_text, t)
        return "Tài khoản quản trị viên không có dữ liệu cá nhân loại này."

    # ---------- BÁC SĨ ----------
    if role == "doctor":
        if user_id is None:
            return MSG_NEED_LOGIN
        if topic == "income":
            return _answer_doctor_income(repo, user_id, t)
        if topic in ("appointments", "pending", "stats"):
            return _answer_doctor_day(repo, user_id, raw_text, t)
        if topic == "revenue":
            return MSG_ADMIN_ONLY
        return MSG_PATIENT_ONLY

    # ---------- BỆNH NHÂN (mặc định) ----------
    if topic == "revenue":
        return MSG_ADMIN_ONLY
    if topic == "income":
        return MSG_DOCTOR_ONLY
    if topic in ("pending", "stats"):
        if not personal:
            return MSG_ADMIN_ONLY
        topic = "appointments"
    if user_id is None:
        return MSG_NEED_LOGIN

    handlers = {
        "appointments": lambda: _answer_my_appointments(repo, user_id, t),
        "history": lambda: _answer_my_history(repo, user_id),
        "prescription": lambda: _answer_my_prescription(repo, user_id),
        "followup": lambda: _answer_my_followups(repo, user_id),
        "invoices": lambda: _answer_my_invoices(repo, user_id, t),
        "wallet": lambda: _answer_my_wallet(repo, user_id),
        "notifications": lambda: _answer_my_notifications(repo, user_id, t),
    }
    return handlers[topic]()


# ---------------------------------------------------------------------------
# Điểm vào
# ---------------------------------------------------------------------------
def try_answer_with_rule(
    raw_text: str,
    text_norm: str,
    user_id=None,
    role=None
) -> Optional[str]:
    """Thử trả lời bằng rule-based. Trả về None nếu câu hỏi không thuộc
    phạm vi dữ liệu nội bộ (khi đó sẽ được chuyển sang model AI)."""
    repo = database.get_repository()
    t = text_norm
    role = (role or "patient").strip().lower()

    # --- 1. Thông tin phòng khám ---
    if any(k in t for k in ["địa chỉ phòng khám", "phòng khám ở đâu", "phòng khám nằm ở đâu"]) \
            and not _has(r"nhà thuốc|hiệu thuốc|quầy thuốc", t):
        info = repo.get_clinic_info()
        return f"{info['name']} có địa chỉ tại {info['address']}."

    if any(k in t for k in ["số điện thoại phòng khám", "hotline phòng khám", "liên hệ phòng khám", "sđt phòng khám"]):
        info = repo.get_clinic_info()
        return f"Bạn có thể liên hệ phòng khám qua số điện thoại {info['phone']}."

    if any(k in t for k in ["giờ làm việc phòng khám", "phòng khám mở cửa", "phòng khám làm việc giờ nào", "phòng khám mở giờ nào"]):
        info = repo.get_clinic_info()
        return f"Phòng khám làm việc theo khung giờ: {info['open_hours']}."

    if "thông tin phòng khám" in t:
        info = repo.get_clinic_info()
        return (
            f"{info['name']} - Địa chỉ: {info['address']} - "
            f"Điện thoại: {info['phone']} - Giờ làm việc: {info['open_hours']}."
        )

    # --- 2. Dữ liệu cá nhân / thống kê theo vai trò (lọc theo user_id đăng nhập) ---
    personal = bool(_PERSONAL_RE.search(t))
    topic = _detect_topic(t, personal)
    if topic:
        return _answer_by_role(repo, topic, role, user_id, raw_text, t, personal)

    # --- 3. Bác sĩ theo tên (thông tin / lịch làm việc / nghỉ / giờ trống) ---
    specialties = repo.get_specialties()
    doctor_name = _extract_doctor_name(raw_text)
    if doctor_name and _is_specialty_text(doctor_name, specialties):
        doctor_name = None  # "bác sĩ tim mạch" là tên chuyên khoa, không phải tên người

    if doctor_name:
        doctor = repo.find_doctor_by_name(doctor_name)
        if doctor:
            return _answer_doctor_by_name(repo, doctor, raw_text, t)
        if len(doctor_name.split()) <= 4 and doctor_name[:1].isupper():
            return (f"Xin lỗi, tôi không tìm thấy thông tin bác sĩ '{doctor_name}' trong hệ thống. "
                    f"Bạn vui lòng kiểm tra lại tên bác sĩ.")

    # --- 4. Bác sĩ nói chung: nghỉ / làm việc theo ngày / theo chuyên khoa / danh sách ---
    mentions_doctor = _has(r"bác sĩ|\bbs\b", t)
    specialty_kw = _match_specialty_keyword(t, specialties)
    d = _parse_date(raw_text, t)

    booking_intent = _has(r"muốn hẹn|đặt lịch|hẹn bác sĩ|đặt hẹn|đăng ký khám|chuyển lịch|đổi bác sĩ|sang bác sĩ|đổi lịch", t)
    asks_open_today = d is not None and _has(r"đến khám|khám được|khám trong ngày|có ai khám|khám bệnh không|còn chỗ", t)
    ASK_DOCTOR = "Bạn cho mình biết tên bác sĩ cần xem (ví dụ: 'lịch làm việc của bác sĩ Hà', 'bác sĩ Minh còn giờ trống ngày mai không') nhé."

    if mentions_doctor and "nghỉ" in t:
        return _answer_leaves_all(repo, d)

    working_words = _has(r"đang khám|làm việc|đi làm|\btrực\b|ca sáng|ca chiều|còn chỗ|còn bác sĩ", t)
    if not booking_intent and ((mentions_doctor and (d or working_words)) or asks_open_today):
        if not d and _has(r"lịch làm việc|làm việc (?:vào )?(?:những )?ngày nào|làm việc mấy giờ|lịch khám", t) and not specialty_kw:
            return ASK_DOCTOR
        return _answer_doctors_working(repo, d or database.today_local(), specialty_kw)

    if mentions_doctor and specialty_kw and not booking_intent:
        doctors = repo.find_doctors_by_specialty(specialty_kw)
        if doctors:
            lines = [f"{x['full_name']} ({x['degree']}, {x['experience_years']} năm kinh nghiệm)" for x in doctors]
            return f"Các bác sĩ chuyên khoa {specialty_kw}:" + _bullets(lines)
        return f"Hiện phòng khám chưa có bác sĩ chuyên khoa {specialty_kw} trong hệ thống."

    # Hỏi giờ trống / thông tin / lịch bác sĩ nhưng chưa nêu tên -> hỏi lại tên bác sĩ
    if _has(r"khung giờ|giờ trống|còn trống|còn giờ|còn chỗ", t) and not booking_intent:
        return ASK_DOCTOR
    if mentions_doctor and not booking_intent and _has(
            r"kinh nghiệm|trình độ|học vị|tốt nghiệp|bằng cấp|thông tin (?:về )?bác sĩ|lịch làm việc|lịch khám|làm việc mấy giờ", t):
        return ASK_DOCTOR

    if _has(r"danh sách bác sĩ|những bác sĩ nào|có bác sĩ nào|các bác sĩ|bác sĩ của phòng khám|đội ngũ bác sĩ", t):
        return _answer_all_doctors(repo)

    # --- 5. Danh sách chuyên khoa của phòng khám ---
    if _has(r"danh sách chuyên khoa|danh mục (?:các )?chuyên khoa|(?:những|các) chuyên khoa|có bao nhiêu chuyên khoa|chuyên khoa nào", t) \
            and not _has(r"\bphí\b|\bgiá\b|chi phí|bao nhiêu tiền|đi khám|nên khám|cần khám|triệu chứng|\bđau\b|\bho\b|\bbị\b|ở đâu", t):
        return "Phòng khám hiện có các chuyên khoa: " + ", ".join(specialties) + "."

    return None
