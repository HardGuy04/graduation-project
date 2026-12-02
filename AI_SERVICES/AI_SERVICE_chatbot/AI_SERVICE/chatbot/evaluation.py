"""
evaluation.py
-------------
Đánh giá hiệu quả chatbot AI (hybrid Rule-based + Intent Classification) và
XUẤT BÁO CÁO vào thư mục  chatbot/reports/ :

    reports/
    ├── charts/                      <- các biểu đồ (.png)
    │   ├── 01_tong_quan_chi_so.png
    │   ├── 02_confusion_matrix_nguon.png
    │   ├── 03_phan_bo_nguon.png
    │   ├── 04_accuracy_theo_nhom.png
    │   ├── 05_do_tre.png
    │   ├── 06_phan_bo_do_tin_cay.png
    │   ├── 07_f1_theo_intent.png
    │   ├── 08_confusion_matrix_intent.png
    │   └── 09_nguong_tin_cay.png
    ├── bao_cao_danh_gia_chatbot.docx   <- báo cáo Word (có nhúng biểu đồ)
    └── ket_qua_danh_gia.json           <- dữ liệu thô từng mẫu

Các nhóm chỉ số:
  1. Định tuyến nguồn trả lời (rule_based / ml_model / fallback):
     Accuracy, Precision, Recall, F1 (macro / weighted), Confusion Matrix
  2. Phân loại ý định (Intent Classification) trên các câu hỏi thuộc nhóm ML:
     Accuracy, Precision, Recall, F1, Confusion Matrix, F1 theo từng intent
  3. Accuracy end-to-end (đúng nguồn VÀ đúng intent nếu là ML)
  4. Tỷ lệ phân bổ nguồn, Fallback rate
  5. Latency (mean, median, p95, max; theo từng nguồn)
  6. Độ tin cậy (confidence) và khảo sát ngưỡng INTENT_CONFIDENCE_THRESHOLD
  7. Phân tích theo nhóm câu hỏi

Cách chạy (từ thư mục AI_SERVICE):
    python -m chatbot.evaluation
    python -m chatbot.evaluation --no-docx          # chỉ xuất biểu đồ + json
    python -m chatbot.evaluation --out duong/dan    # đổi thư mục xuất báo cáo

Thư viện cần thêm (xem requirements): matplotlib, python-docx
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, asdict, field
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    precision_recall_fscore_support,
)

# ---------------------------------------------------------------------------
# Import từ dự án (chạy được cả dạng `python -m chatbot.evaluation`
# lẫn `python chatbot/evaluation.py`)
# ---------------------------------------------------------------------------
try:
    from .chatbot_service import process_message, ChatbotResult
    from . import config, knowledge_base
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from chatbot.chatbot_service import process_message, ChatbotResult
    from chatbot import config, knowledge_base

REPORTS_DIR = Path(__file__).resolve().parent / "reports"

SOURCES = ["rule_based", "ml_model", "fallback"]
SOURCE_LABEL = {"rule_based": "Rule-based", "ml_model": "ML (Intent)", "fallback": "Fallback"}
SOURCE_COLOR = {"rule_based": "#2E75B6", "ml_model": "#70AD47", "fallback": "#ED7D31"}
NOT_ML = "(không qua ML)"


# ===========================================================================
# 1. TEST DATASET
# ===========================================================================
# Mỗi mẫu: (câu hỏi, expected_source, expected_intent, role, user_id, nhóm)
#   expected_source : "rule_based" | "ml_model" | "fallback"
#   expected_intent : tag trong intents.json (khi ml_model) | "rule_based" | "fallback"
#   nhóm            : dùng để thống kê độ chính xác theo loại câu hỏi
#
# Các câu ML cố ý được diễn đạt KHÁC với các câu mẫu trong intents.json để đo
# khả năng khái quát hoá của mô hình (không phải khả năng nhớ lại câu mẫu).

G_CLINIC = "Rule: Thông tin phòng khám"
G_DOCTOR = "Rule: Chuyên khoa & Bác sĩ"
G_PATIENT = "Rule: Dữ liệu bệnh nhân"
G_STAFF = "Rule: Bác sĩ / Admin"
G_SYMPTOM = "ML: Triệu chứng & sức khỏe"
G_MEDICINE = "ML: Thuốc"
G_CLINIC_FAQ = "ML: FAQ phòng khám"
G_BOOKING = "ML: Đặt lịch & khám"
G_PAYMENT = "ML: Thanh toán & tài khoản"
G_CHITCHAT = "ML: Chào hỏi & phạm vi"
G_FALLBACK = "Fallback: Ngoài phạm vi"

R = "rule_based"
M = "ml_model"
F = "fallback"

TEST_CASES: List[Tuple[str, str, str, str, Optional[int], str]] = [
    # ---------- RULE-BASED: Thông tin phòng khám ----------
    ("Phòng khám ở đâu?", R, R, "patient", None, G_CLINIC),
    ("Địa chỉ phòng khám là gì?", R, R, "patient", None, G_CLINIC),
    ("Số điện thoại phòng khám?", R, R, "patient", None, G_CLINIC),
    ("Hotline phòng khám là bao nhiêu?", R, R, "patient", None, G_CLINIC),
    ("Giờ làm việc phòng khám?", R, R, "patient", None, G_CLINIC),
    ("Phòng khám mở cửa lúc mấy giờ?", R, R, "patient", None, G_CLINIC),
    ("Cho tôi xin thông tin phòng khám", R, R, "patient", None, G_CLINIC),

    # ---------- RULE-BASED: Chuyên khoa & Bác sĩ ----------
    ("Có những chuyên khoa nào?", R, R, "patient", None, G_DOCTOR),
    ("Danh sách bác sĩ", R, R, "patient", None, G_DOCTOR),
    ("Bác sĩ Hà làm việc ngày nào?", R, R, "patient", None, G_DOCTOR),
    ("Bác sĩ Minh còn giờ trống ngày mai không?", R, R, "patient", None, G_DOCTOR),
    ("Bác sĩ chuyên khoa da liễu là ai?", R, R, "patient", None, G_DOCTOR),
    ("Bác sĩ Trần Thị Bình có lịch làm việc không?", R, R, "patient", None, G_DOCTOR),
    ("Thông tin bác sĩ Lê Văn Cường", R, R, "patient", None, G_DOCTOR),
    ("Lịch làm việc của bác sĩ Đỗ Thanh Tùng", R, R, "patient", None, G_DOCTOR),
    ("Bác sĩ tim mạch là ai?", R, R, "patient", None, G_DOCTOR),

    # ---------- RULE-BASED: Dữ liệu cá nhân bệnh nhân (cần user_id) ----------
    ("Lịch hẹn của tôi", R, R, "patient", 201, G_PATIENT),
    ("Tôi có lịch khám nào sắp tới?", R, R, "patient", 201, G_PATIENT),
    ("Hóa đơn chưa thanh toán của tôi", R, R, "patient", 201, G_PATIENT),
    ("Số dư ví của tôi", R, R, "patient", 201, G_PATIENT),
    ("Hồ sơ bệnh án gần nhất của tôi", R, R, "patient", 201, G_PATIENT),
    ("Đơn thuốc gần đây của tôi", R, R, "patient", 201, G_PATIENT),
    ("Thông báo chưa đọc", R, R, "patient", 201, G_PATIENT),
    ("Tôi có lịch hẹn nào không?", R, R, "patient", 201, G_PATIENT),

    # ---------- RULE-BASED: Bác sĩ / Admin ----------
    ("Lịch khám của tôi hôm nay", R, R, "doctor", 101, G_STAFF),
    ("Thu nhập tháng này của tôi", R, R, "doctor", 101, G_STAFF),
    ("Có bao nhiêu lịch hẹn đang chờ duyệt?", R, R, "admin", 1, G_STAFF),
    ("Doanh thu hôm nay", R, R, "admin", 1, G_STAFF),
    ("Tổng hóa đơn chưa thanh toán", R, R, "admin", 1, G_STAFF),

    # ---------- ML: Triệu chứng & sức khỏe ----------
    ("Bị sốt cao thì nên làm gì?", M, "fever", "patient", None, G_SYMPTOM),
    ("Đau họng kéo dài phải làm sao?", M, "sore_throat", "patient", None, G_SYMPTOM),
    ("Tôi hay bị đau đầu vào buổi sáng", M, "headache", "patient", None, G_SYMPTOM),
    ("Đau bụng dữ dội nên xử lý thế nào?", M, "stomachache", "patient", None, G_SYMPTOM),
    ("Da nổi mẩn đỏ và ngứa", M, "skin_rash", "patient", None, G_SYMPTOM),
    ("Đau lưng mãn tính có chữa được không?", M, "back_pain", "patient", None, G_SYMPTOM),
    ("Mất ngủ kéo dài phải làm sao?", M, "insomnia", "patient", None, G_SYMPTOM),
    ("Ho nhiều về đêm là bị gì?", M, "cough", "patient", None, G_SYMPTOM),
    ("Bị tiêu chảy nên uống gì?", M, "diarrhea", "patient", None, G_SYMPTOM),
    ("Hay bị ợ chua sau khi ăn", M, "heartburn", "patient", None, G_SYMPTOM),
    ("Huyết áp cao cần lưu ý điều gì?", M, "high_blood_pressure", "patient", None, G_SYMPTOM),
    ("Khi nào cần đi cấp cứu ngay?", M, "emergency_advice", "patient", None, G_SYMPTOM),
    ("Khi nào tôi nên đi khám bác sĩ?", M, "when_to_see_doctor", "patient", None, G_SYMPTOM),
    ("Chế độ ăn uống thế nào cho khỏe mạnh?", M, "nutrition_advice", "patient", None, G_SYMPTOM),

    # ---------- ML: Thuốc ----------
    ("Uống thuốc trước hay sau khi ăn?", M, "how_to_take_medicine", "patient", None, G_MEDICINE),
    ("Thuốc này có tác dụng phụ gì không?", M, "medicine_side_effects", "patient", None, G_MEDICINE),
    ("Paracetamol dùng như thế nào?", M, "paracetamol_info", "patient", None, G_MEDICINE),
    ("Kháng sinh có nên tự ý uống không?", M, "antibiotic_info", "patient", None, G_MEDICINE),

    # ---------- ML: FAQ phòng khám ----------
    ("Chi phí khám nội tổng quát bao nhiêu?", M, "clinic_fee", "patient", None, G_CLINIC_FAQ),
    ("Phòng khám có nhận bảo hiểm y tế không?", M, "insurance_bhyt", "patient", None, G_CLINIC_FAQ),
    ("Phòng khám có những dịch vụ gì?", M, "clinic_services", "patient", None, G_CLINIC_FAQ),
    ("Ở đây có xét nghiệm máu không?", M, "lab_test_scope", "patient", None, G_CLINIC_FAQ),
    ("Tôi muốn gặp nhân viên lễ tân", M, "contact_staff", "patient", None, G_CLINIC_FAQ),

    # ---------- ML: Đặt lịch & khám ----------
    ("Làm sao để đặt lịch khám?", M, "book_appointment", "patient", None, G_BOOKING),
    ("Tôi muốn hủy lịch hẹn đã đặt", M, "cancel_appointment", "patient", None, G_BOOKING),
    ("Đổi lịch hẹn sang ngày khác được không?", M, "reschedule_appointment", "patient", None, G_BOOKING),
    ("Hủy lịch hẹn có bị mất phí không?", M, "cancel_policy", "patient", None, G_BOOKING),
    ("Đi khám cần mang theo giấy tờ gì?", M, "what_to_bring", "patient", None, G_BOOKING),
    ("Không đặt lịch trước có khám được không?", M, "walk_in", "patient", None, G_BOOKING),

    # ---------- ML: Thanh toán & tài khoản ----------
    ("Thanh toán qua VNPay như thế nào?", M, "pay_vnpay", "patient", None, G_PAYMENT),
    ("Có những hình thức thanh toán nào?", M, "payment_methods", "patient", None, G_PAYMENT),
    ("Nạp tiền vào ví bằng cách nào?", M, "wallet_topup", "patient", None, G_PAYMENT),
    ("Đăng ký tài khoản như thế nào?", M, "register_account", "patient", None, G_PAYMENT),
    ("Tôi không đăng nhập được vào tài khoản", M, "login_issue", "patient", None, G_PAYMENT),
    ("Tôi muốn đổi mật khẩu", M, "change_password", "patient", None, G_PAYMENT),

    # ---------- ML: Chào hỏi & phạm vi ----------
    ("Xin chào", M, "greeting", "patient", None, G_CHITCHAT),
    ("Cảm ơn bạn nhiều nhé", M, "thanks", "patient", None, G_CHITCHAT),
    ("Tạm biệt nhé", M, "goodbye", "patient", None, G_CHITCHAT),
    ("Bạn có phải robot không?", M, "bot_identity", "patient", None, G_CHITCHAT),
    ("Bạn chẩn đoán bệnh giúp tôi được không?", M, "out_of_scope_diagnosis", "patient", None, G_CHITCHAT),
    ("Kể chuyện cười đi", M, "out_of_scope_other", "patient", None, G_CHITCHAT),

    # ---------- FALLBACK: mơ hồ / ngoài phạm vi ----------
    ("xyz abc 123", F, F, "patient", None, G_FALLBACK),
    ("asdfgh qwerty zxcv", F, F, "patient", None, G_FALLBACK),
    ("Hôm nay trời đẹp quá", F, F, "patient", None, G_FALLBACK),
    ("Lập trình Python bắt đầu từ đâu?", F, F, "patient", None, G_FALLBACK),
    ("", F, F, "patient", None, G_FALLBACK),
    ("     ", F, F, "patient", None, G_FALLBACK),
]


# ===========================================================================
# 2. CẤU TRÚC KẾT QUẢ
# ===========================================================================
@dataclass
class EvalSample:
    question: str
    group: str
    expected_source: str
    expected_intent: str
    role: str
    user_id: Optional[int]
    predicted_source: str
    predicted_intent: Optional[str]
    confidence: Optional[float]
    reply: str
    latency_ms: float
    is_source_correct: bool
    is_intent_correct: bool      # chỉ có ý nghĩa với mẫu expected_source == ml_model
    is_correct: bool             # end-to-end


@dataclass
class EvaluationReport:
    timestamp: str
    total_samples: int
    # --- end-to-end & định tuyến nguồn ---
    accuracy_end_to_end: float
    accuracy_source: float
    precision_macro: float
    recall_macro: float
    f1_macro: float
    f1_weighted: float
    per_source: Dict[str, Dict[str, float]]
    fallback_rate: float
    source_distribution: Dict[str, float]          # % theo kết quả dự đoán
    expected_distribution: Dict[str, float]        # % theo kỳ vọng
    source_cm: List[List[int]]
    source_labels: List[str]
    # --- phân loại intent (nhóm ML) ---
    ml_samples: int
    intent_accuracy: float
    intent_precision_macro: float
    intent_recall_macro: float
    intent_f1_macro: float
    intent_f1_weighted: float
    intent_report_text: str
    intent_report: Dict[str, Dict[str, float]]
    intent_cm: List[List[int]]
    intent_cm_rows: List[str]
    intent_cm_cols: List[str]
    top_confusions: List[Tuple[str, str, int]]
    # --- latency ---
    avg_latency_ms: float
    median_latency_ms: float
    p95_latency_ms: float
    max_latency_ms: float
    latency_by_source: Dict[str, Dict[str, float]]
    # --- nhóm & ngưỡng ---
    group_accuracy: Dict[str, Dict[str, float]]
    threshold_sweep: List[Dict[str, float]]
    config_threshold: float
    best_threshold: Optional[float]
    # --- dữ liệu thô & file xuất ---
    samples: List[Dict]
    files: Dict[str, str] = field(default_factory=dict)


# ===========================================================================
# 3. CHẠY ĐÁNH GIÁ + TÍNH CHỈ SỐ
# ===========================================================================
def _is_dynamic(tag: Optional[str]) -> bool:
    try:
        return bool(tag) and knowledge_base.is_dynamic(tag)
    except Exception:
        return False


def _threshold_sweep(samples: List[Dict]) -> Tuple[List[Dict[str, float]], Optional[float]]:
    """Khảo sát ngưỡng confidence trên các mẫu đã đi tới bộ phân loại ý định
    (expected = ml_model hoặc fallback và có confidence)."""
    pool = [
        s for s in samples
        if s["expected_source"] in ("ml_model", "fallback") and s["confidence"] is not None
    ]
    if not pool:
        return [], None

    rows = []
    for t in np.round(np.arange(0.05, 0.96, 0.05), 2):
        correct = answered = wrong_answered = 0
        for s in pool:
            tag = s["predicted_intent"]
            answers_with_ml = s["confidence"] >= t and not _is_dynamic(tag)
            answered += int(answers_with_ml)
            if s["expected_source"] == "ml_model":
                ok = answers_with_ml and tag == s["expected_intent"]
            else:
                ok = not answers_with_ml
            correct += int(ok)
            if answers_with_ml and not (s["expected_source"] == "ml_model" and tag == s["expected_intent"]):
                wrong_answered += 1
        n = len(pool)
        rows.append({
            "threshold": float(t),
            "accuracy": correct / n,
            "ml_coverage": answered / n,
            "wrong_answer_rate": wrong_answered / n,
        })
    best = max(rows, key=lambda r: (round(r["accuracy"], 6), -abs(r["threshold"] - config.INTENT_CONFIDENCE_THRESHOLD)))
    return rows, best["threshold"]


def run_evaluation(
    test_cases: List[Tuple] = None,
    verbose: bool = True,
    report_dir: Optional[str] = None,
    save_charts: bool = True,
    save_docx: bool = True,
    save_json: bool = True,
) -> EvaluationReport:
    """Chạy toàn bộ test set, tính chỉ số, rồi xuất biểu đồ + báo cáo docx."""
    if test_cases is None:
        test_cases = TEST_CASES
    out_dir = Path(report_dir) if report_dir else REPORTS_DIR

    # Khởi động nguội (nạp model, seed DB) không được tính vào latency
    try:
        process_message("xin chào")
    except Exception:
        pass

    results: List[EvalSample] = []
    if verbose:
        print("=" * 78)
        print("BẮT ĐẦU ĐÁNH GIÁ CHATBOT")
        print("=" * 78)

    for i, case in enumerate(test_cases, 1):
        question, exp_source, exp_intent, role, user_id = case[:5]
        group = case[5] if len(case) > 5 else "Khác"

        start = time.perf_counter()
        try:
            result: ChatbotResult = process_message(message=question, role=role, user_id=user_id)
        except Exception as e:  # lỗi runtime vẫn được ghi nhận như một mẫu sai
            result = ChatbotResult(reply=f"[ERROR] {e}", source="error", intent=None, confidence=0.0)
        latency = (time.perf_counter() - start) * 1000

        pred_source = result.source
        pred_intent = result.intent or "fallback"
        is_source_ok = pred_source == exp_source
        is_intent_ok = pred_intent == exp_intent
        is_ok = is_source_ok and (exp_source != "ml_model" or is_intent_ok)

        results.append(EvalSample(
            question=question, group=group,
            expected_source=exp_source, expected_intent=exp_intent,
            role=role, user_id=user_id,
            predicted_source=pred_source, predicted_intent=pred_intent,
            confidence=None if result.confidence is None else round(float(result.confidence), 4),
            reply=result.reply[:120] + ("..." if len(result.reply) > 120 else ""),
            latency_ms=round(latency, 2),
            is_source_correct=is_source_ok, is_intent_correct=is_intent_ok, is_correct=is_ok,
        ))

        if verbose:
            mark = "✓" if is_ok else "✗"
            extra = ""
            if exp_source == "ml_model":
                extra = f" [{exp_intent} → {pred_intent}]"
            print(f"[{i:03d}] {mark} | {exp_source:10} → {pred_source:10} | "
                  f"{latency:7.1f}ms | {question[:40]!r}{extra if not is_ok else ''}")

    samples = [asdict(s) for s in results]
    total = len(samples)

    # ---------------- Định tuyến nguồn ----------------
    y_true_src = [s["expected_source"] for s in samples]
    y_pred_src = [s["predicted_source"] for s in samples]
    acc_source = accuracy_score(y_true_src, y_pred_src)
    acc_e2e = sum(s["is_correct"] for s in samples) / total

    p, r, f, sup = precision_recall_fscore_support(
        y_true_src, y_pred_src, labels=SOURCES, zero_division=0)
    per_source = {
        lab: {"precision": float(p[i]), "recall": float(r[i]), "f1": float(f[i]), "support": int(sup[i])}
        for i, lab in enumerate(SOURCES)
    }
    p_mac, r_mac, f_mac, _ = precision_recall_fscore_support(
        y_true_src, y_pred_src, labels=SOURCES, average="macro", zero_division=0)
    _, _, f_wei, _ = precision_recall_fscore_support(
        y_true_src, y_pred_src, labels=SOURCES, average="weighted", zero_division=0)
    source_cm = confusion_matrix(y_true_src, y_pred_src, labels=SOURCES).tolist()

    pred_cnt, exp_cnt = Counter(y_pred_src), Counter(y_true_src)
    source_dist = {k: round(pred_cnt.get(k, 0) / total * 100, 2) for k in SOURCES}
    expected_dist = {k: round(exp_cnt.get(k, 0) / total * 100, 2) for k in SOURCES}
    fallback_rate = pred_cnt.get("fallback", 0) / total

    # ---------------- Phân loại intent (chỉ nhóm ML) ----------------
    ml = [s for s in samples if s["expected_source"] == "ml_model"]
    y_true_int = [s["expected_intent"] for s in ml]
    y_pred_int = [s["predicted_intent"] if s["predicted_source"] == "ml_model" else NOT_ML for s in ml]
    if ml:
        labels_true = sorted(set(y_true_int))
        extras = sorted(set(y_pred_int) - set(labels_true))
        cm_cols = labels_true + extras
        intent_cm = confusion_matrix(y_true_int, y_pred_int, labels=cm_cols)[: len(labels_true), :].tolist()
        ip, ir, if1, _ = precision_recall_fscore_support(
            y_true_int, y_pred_int, labels=labels_true, average="macro", zero_division=0)
        _, _, if1w, _ = precision_recall_fscore_support(
            y_true_int, y_pred_int, labels=labels_true, average="weighted", zero_division=0)
        intent_acc = accuracy_score(y_true_int, y_pred_int)
        rep_text = classification_report(
            y_true_int, y_pred_int, labels=labels_true, zero_division=0, digits=3)
        rep_dict = classification_report(
            y_true_int, y_pred_int, labels=labels_true, zero_division=0, output_dict=True)
        rep_dict = {k: v for k, v in rep_dict.items() if k in labels_true}
        confusions = Counter((t, p_) for t, p_ in zip(y_true_int, y_pred_int) if t != p_)
        top_conf = [(t, p_, n) for (t, p_), n in confusions.most_common(8)]
    else:
        labels_true, cm_cols, intent_cm = [], [], []
        ip = ir = if1 = if1w = intent_acc = 0.0
        rep_text, rep_dict, top_conf = "", {}, []

    # ---------------- Latency ----------------
    lat = np.array([s["latency_ms"] for s in samples])
    lat_by_source = {}
    for src in sorted(set(y_pred_src)):
        arr = np.array([s["latency_ms"] for s in samples if s["predicted_source"] == src])
        lat_by_source[src] = {
            "count": int(arr.size), "mean": float(arr.mean()),
            "median": float(np.median(arr)), "p95": float(np.percentile(arr, 95)),
            "max": float(arr.max()),
        }

    # ---------------- Theo nhóm ----------------
    by_group: Dict[str, List[bool]] = defaultdict(list)
    for s in samples:
        by_group[s["group"]].append(s["is_correct"])
    group_acc = {
        g: {"correct": int(sum(v)), "total": len(v), "accuracy": sum(v) / len(v)}
        for g, v in by_group.items()
    }

    sweep, best_thr = _threshold_sweep(samples)

    report = EvaluationReport(
        timestamp=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        total_samples=total,
        accuracy_end_to_end=round(acc_e2e, 4),
        accuracy_source=round(float(acc_source), 4),
        precision_macro=round(float(p_mac), 4),
        recall_macro=round(float(r_mac), 4),
        f1_macro=round(float(f_mac), 4),
        f1_weighted=round(float(f_wei), 4),
        per_source=per_source,
        fallback_rate=round(fallback_rate, 4),
        source_distribution=source_dist,
        expected_distribution=expected_dist,
        source_cm=source_cm,
        source_labels=SOURCES,
        ml_samples=len(ml),
        intent_accuracy=round(float(intent_acc), 4),
        intent_precision_macro=round(float(ip), 4),
        intent_recall_macro=round(float(ir), 4),
        intent_f1_macro=round(float(if1), 4),
        intent_f1_weighted=round(float(if1w), 4),
        intent_report_text=rep_text,
        intent_report=rep_dict,
        intent_cm=intent_cm,
        intent_cm_rows=labels_true,
        intent_cm_cols=cm_cols,
        top_confusions=top_conf,
        avg_latency_ms=round(float(lat.mean()), 2),
        median_latency_ms=round(float(np.median(lat)), 2),
        p95_latency_ms=round(float(np.percentile(lat, 95)), 2),
        max_latency_ms=round(float(lat.max()), 2),
        latency_by_source=lat_by_source,
        group_accuracy=group_acc,
        threshold_sweep=sweep,
        config_threshold=config.INTENT_CONFIDENCE_THRESHOLD,
        best_threshold=best_thr,
        samples=samples,
    )

    if verbose:
        _print_report(report)

    # ---------------- Xuất file ----------------
    out_dir.mkdir(parents=True, exist_ok=True)

    if save_charts:
        try:
            charts = generate_charts(report, out_dir / "charts")
            report.files.update({k: str(v) for k, v in charts.items()})
            if verbose:
                print(f"\nĐã lưu {len(charts)} biểu đồ → {out_dir / 'charts'}")
        except ImportError:
            print("\n[!] Thiếu thư viện matplotlib → bỏ qua biểu đồ. Cài bằng: pip install matplotlib")
            charts = {}
    else:
        charts = {}

    if save_json:
        json_path = out_dir / "ket_qua_danh_gia.json"
        with open(json_path, "w", encoding="utf-8") as fp:
            json.dump(asdict(report), fp, ensure_ascii=False, indent=2)
        report.files["json"] = str(json_path)
        if verbose:
            print(f"Đã lưu dữ liệu chi tiết  → {json_path}")

    if save_docx:
        try:
            docx_path = generate_docx_report(report, charts, out_dir / "bao_cao_danh_gia_chatbot.docx")
            report.files["docx"] = str(docx_path)
            if verbose:
                print(f"Đã lưu báo cáo Word      → {docx_path}")
        except ImportError:
            print("[!] Thiếu thư viện python-docx → bỏ qua file Word. Cài bằng: pip install python-docx")

    return report


def _print_report(rep: EvaluationReport) -> None:
    print("\n" + "=" * 78)
    print("KẾT QUẢ ĐÁNH GIÁ TỔNG HỢP")
    print("=" * 78)
    print(f"Thời gian chạy               : {rep.timestamp}")
    print(f"Tổng số mẫu                  : {rep.total_samples}  (ML: {rep.ml_samples})")
    print("-" * 60)
    print(f"Accuracy end-to-end          : {rep.accuracy_end_to_end * 100:.2f}%")
    print(f"Accuracy định tuyến nguồn    : {rep.accuracy_source * 100:.2f}%")
    print(f"  Precision / Recall (macro) : {rep.precision_macro:.4f} / {rep.recall_macro:.4f}")
    print(f"  F1 macro / weighted        : {rep.f1_macro:.4f} / {rep.f1_weighted:.4f}")
    print(f"Accuracy intent (nhóm ML)    : {rep.intent_accuracy * 100:.2f}%")
    print(f"  F1 macro / weighted        : {rep.intent_f1_macro:.4f} / {rep.intent_f1_weighted:.4f}")
    print(f"Fallback rate                : {rep.fallback_rate * 100:.2f}%")
    print("-" * 60)
    print("Phân bổ nguồn trả lời (thực tế | kỳ vọng):")
    for src in SOURCES:
        print(f"  • {src:11}: {rep.source_distribution[src]:6.2f}% | {rep.expected_distribution[src]:6.2f}%")
    print("-" * 60)
    print(f"Latency trung bình / median  : {rep.avg_latency_ms:.1f} / {rep.median_latency_ms:.1f} ms")
    print(f"Latency p95 / max            : {rep.p95_latency_ms:.1f} / {rep.max_latency_ms:.1f} ms")
    print("-" * 60)
    print("Độ chính xác theo nhóm:")
    for g, v in rep.group_accuracy.items():
        print(f"  • {g:32}: {v['correct']:3d}/{v['total']:<3d} = {v['accuracy'] * 100:5.1f}%")
    if rep.intent_report_text:
        print("-" * 60)
        print("Classification report (intent, nhóm ML):")
        print(rep.intent_report_text)
    if rep.best_threshold is not None:
        print(f"Ngưỡng confidence hiện tại   : {rep.config_threshold:.2f} "
              f"(tốt nhất trên test set: {rep.best_threshold:.2f})")


# ===========================================================================
# 4. BIỂU ĐỒ
# ===========================================================================
def _plt():
    import matplotlib
    matplotlib.use("Agg")  # không cần giao diện, chạy được trên server
    import matplotlib.pyplot as plt
    plt.rcParams.update({
        "font.family": "DejaVu Sans",   # hỗ trợ đầy đủ tiếng Việt
        "axes.unicode_minus": False,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "figure.dpi": 100,
    })
    return plt


def _heatmap(ax, cm, row_labels, col_labels, title, cmap="Blues", fontsize=10):
    cm = np.array(cm)
    im = ax.imshow(cm, cmap=cmap, aspect="auto")
    ax.set_xticks(range(len(col_labels)))
    ax.set_yticks(range(len(row_labels)))
    ax.set_xticklabels(col_labels, rotation=45, ha="right", fontsize=fontsize)
    ax.set_yticklabels(row_labels, fontsize=fontsize)
    ax.set_xlabel("Dự đoán")
    ax.set_ylabel("Kỳ vọng")
    ax.set_title(title, fontweight="bold", pad=12)
    vmax = cm.max() if cm.size and cm.max() > 0 else 1
    for i in range(cm.shape[0]):
        for j in range(cm.shape[1]):
            v = cm[i, j]
            if v:
                ax.text(j, i, int(v), ha="center", va="center", fontsize=fontsize,
                        color="white" if v > vmax * 0.55 else "black")
    ax.spines[:].set_visible(False)
    return im


def generate_charts(rep: EvaluationReport, chart_dir: Path) -> Dict[str, Path]:
    """Vẽ và lưu tất cả biểu đồ. Trả về {tên_biểu_đồ: đường_dẫn_png}."""
    plt = _plt()
    chart_dir = Path(chart_dir)
    chart_dir.mkdir(parents=True, exist_ok=True)
    samples = rep.samples
    saved: Dict[str, Path] = {}

    def save(fig, key, filename):
        path = chart_dir / filename
        fig.savefig(path, dpi=150, bbox_inches="tight", facecolor="white")
        plt.close(fig)
        saved[key] = path

    # ---- 01. Tổng quan chỉ số ----
    names = ["Accuracy\nend-to-end", "Accuracy\nđịnh tuyến", "Precision\n(macro)",
             "Recall\n(macro)", "F1\n(macro)", "F1\n(weighted)"]
    vals = [rep.accuracy_end_to_end, rep.accuracy_source, rep.precision_macro,
            rep.recall_macro, rep.f1_macro, rep.f1_weighted]
    colors = ["#1F4E79", "#2E75B6", "#70AD47", "#A9D18E", "#ED7D31", "#F4B183"]
    if rep.ml_samples:
        names += ["Accuracy\nintent (ML)", "F1 macro\nintent (ML)"]
        vals += [rep.intent_accuracy, rep.intent_f1_macro]
        colors += ["#7030A0", "#B58AD6"]
    fig, ax = plt.subplots(figsize=(10, 4.8))
    bars = ax.bar(names, vals, color=colors, width=0.62)
    for b, v in zip(bars, vals):
        ax.text(b.get_x() + b.get_width() / 2, v + 0.015, f"{v * 100:.1f}%", ha="center", fontsize=10, fontweight="bold")
    ax.set_ylim(0, 1.12)
    ax.set_yticks(np.arange(0, 1.01, 0.2))
    ax.set_yticklabels([f"{int(t * 100)}%" for t in np.arange(0, 1.01, 0.2)])
    ax.grid(axis="y", alpha=0.3)
    ax.set_axisbelow(True)
    ax.set_title("Tổng quan các chỉ số đánh giá chatbot", fontweight="bold", pad=12)
    save(fig, "overview", "01_tong_quan_chi_so.png")

    # ---- 02. Confusion matrix nguồn ----
    fig, ax = plt.subplots(figsize=(5.8, 4.8))
    labs = [SOURCE_LABEL[s] for s in SOURCES]
    im = _heatmap(ax, rep.source_cm, labs, labs, "Confusion Matrix – Nguồn trả lời", fontsize=12)
    fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)
    save(fig, "source_cm", "02_confusion_matrix_nguon.png")

    # ---- 03. Phân bổ nguồn ----
    exp_n = Counter(s["expected_source"] for s in samples)
    pred_n = Counter(s["predicted_source"] for s in samples)
    cats = list(SOURCES) + [k for k in pred_n if k not in SOURCES]
    x = np.arange(len(cats))
    fig, ax = plt.subplots(figsize=(8, 4.6))
    b1 = ax.bar(x - 0.2, [exp_n.get(c, 0) for c in cats], 0.4, label="Kỳ vọng", color="#BFBFBF")
    b2 = ax.bar(x + 0.2, [pred_n.get(c, 0) for c in cats], 0.4, label="Thực tế",
                color=[SOURCE_COLOR.get(c, "#C00000") for c in cats])
    for bars in (b1, b2):
        for b in bars:
            ax.text(b.get_x() + b.get_width() / 2, b.get_height() + 0.4, int(b.get_height()),
                    ha="center", fontsize=10)
    ax.set_xticks(x)
    ax.set_xticklabels([SOURCE_LABEL.get(c, c) for c in cats])
    ax.set_ylabel("Số câu hỏi")
    ax.legend(frameon=False)
    ax.grid(axis="y", alpha=0.3)
    ax.set_axisbelow(True)
    ax.set_title("Phân bổ nguồn trả lời: kỳ vọng so với thực tế", fontweight="bold", pad=12)
    save(fig, "distribution", "03_phan_bo_nguon.png")

    # ---- 04. Accuracy theo nhóm ----
    groups = sorted(rep.group_accuracy, key=lambda g: rep.group_accuracy[g]["accuracy"])
    accs = [rep.group_accuracy[g]["accuracy"] for g in groups]
    fig, ax = plt.subplots(figsize=(9, 0.55 * len(groups) + 1.6))
    cols = ["#C00000" if a < 0.5 else "#ED7D31" if a < 0.8 else "#70AD47" for a in accs]
    bars = ax.barh(groups, accs, color=cols, height=0.6)
    for b, g, a in zip(bars, groups, accs):
        v = rep.group_accuracy[g]
        ax.text(min(a + 0.01, 1.0) if a < 0.88 else a - 0.01, b.get_y() + b.get_height() / 2,
                f"{a * 100:.0f}%  ({v['correct']}/{v['total']})",
                va="center", ha="left" if a < 0.88 else "right", fontsize=10,
                color="black" if a < 0.88 else "white", fontweight="bold")
    ax.set_xlim(0, 1.0)
    ax.set_xticks(np.arange(0, 1.01, 0.2))
    ax.set_xticklabels([f"{int(t * 100)}%" for t in np.arange(0, 1.01, 0.2)])
    ax.grid(axis="x", alpha=0.3)
    ax.set_axisbelow(True)
    ax.set_title("Độ chính xác end-to-end theo nhóm câu hỏi", fontweight="bold", pad=12)
    save(fig, "group_accuracy", "04_accuracy_theo_nhom.png")

    # ---- 05. Latency ----
    lat = [s["latency_ms"] for s in samples]
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(11, 4.4), gridspec_kw={"width_ratios": [1.2, 1]})
    a1.hist(lat, bins=min(25, max(5, len(lat) // 3)), color="#2E75B6", edgecolor="white")
    a1.axvline(rep.median_latency_ms, color="#70AD47", ls="--", lw=2, label=f"Median {rep.median_latency_ms:.1f} ms")
    a1.axvline(rep.p95_latency_ms, color="#C00000", ls="--", lw=2, label=f"p95 {rep.p95_latency_ms:.1f} ms")
    a1.set_xlabel("Latency (ms)")
    a1.set_ylabel("Số câu hỏi")
    a1.legend(frameon=False)
    a1.set_title("Phân bố độ trễ", fontweight="bold")
    srcs = [s for s in rep.latency_by_source]
    data = [[s["latency_ms"] for s in samples if s["predicted_source"] == src] for src in srcs]
    bp = a2.boxplot(data, patch_artist=True, widths=0.55, medianprops={"color": "black"})
    for patch, src in zip(bp["boxes"], srcs):
        patch.set_facecolor(SOURCE_COLOR.get(src, "#C00000"))
        patch.set_alpha(0.8)
    a2.set_xticks(range(1, len(srcs) + 1))
    a2.set_xticklabels([f"{SOURCE_LABEL.get(s, s)}\n(n={len(d)})" for s, d in zip(srcs, data)])
    a2.set_ylabel("Latency (ms)")
    a2.set_title("Độ trễ theo nguồn trả lời", fontweight="bold")
    a2.grid(axis="y", alpha=0.3)
    fig.suptitle("Phân tích độ trễ (latency)", fontweight="bold", y=1.02, fontsize=13)
    fig.tight_layout()
    save(fig, "latency", "05_do_tre.png")

    # ---- 06. Phân bố confidence ----
    pool = [s for s in samples if s["confidence"] is not None and s["expected_source"] in ("ml_model", "fallback")]
    if pool:
        ok = [s["confidence"] for s in pool if s["is_correct"]]
        bad = [s["confidence"] for s in pool if not s["is_correct"]]
        bins = np.linspace(0, 1, 21)
        fig, ax = plt.subplots(figsize=(8.5, 4.6))
        ax.hist([ok, bad], bins=bins, stacked=True, color=["#70AD47", "#C00000"],
                label=[f"Trả lời đúng ({len(ok)})", f"Trả lời sai ({len(bad)})"], edgecolor="white")
        ax.axvline(rep.config_threshold, color="black", ls="--", lw=2,
                   label=f"Ngưỡng hiện tại = {rep.config_threshold:.2f}")
        ax.set_xlabel("Confidence (cosine similarity cao nhất)")
        ax.set_ylabel("Số câu hỏi")
        ax.legend(frameon=False, loc="upper center", bbox_to_anchor=(0.5, -0.16), ncol=3)
        ax.grid(axis="y", alpha=0.3)
        ax.set_axisbelow(True)
        ax.set_title("Phân bố độ tin cậy của bộ phân loại ý định", fontweight="bold", pad=12)
        save(fig, "confidence", "06_phan_bo_do_tin_cay.png")

    # ---- 07. F1 theo intent ----
    if rep.intent_report:
        items = sorted(rep.intent_report.items(), key=lambda kv: (kv[1]["f1-score"], kv[0]))
        names_i = [k for k, _ in items]
        f1s = [v["f1-score"] for _, v in items]
        fig, ax = plt.subplots(figsize=(8.5, 0.28 * len(items) + 1.6))
        cols = ["#C00000" if v < 0.5 else "#ED7D31" if v < 0.8 else "#70AD47" for v in f1s]
        ax.barh(names_i, f1s, color=cols, height=0.65)
        ax.set_xlim(0, 1.05)
        ax.set_xlabel("F1-score")
        ax.grid(axis="x", alpha=0.3)
        ax.set_axisbelow(True)
        ax.tick_params(axis="y", labelsize=8)
        ax.set_title("F1-score theo từng intent (nhóm ML)", fontweight="bold", pad=12)
        save(fig, "intent_f1", "07_f1_theo_intent.png")

    # ---- 08. Confusion matrix intent (chỉ các intent liên quan tới nhầm lẫn) ----
    if rep.intent_cm:
        rows_all, cols_all = rep.intent_cm_rows, rep.intent_cm_cols
        cm_full = np.array(rep.intent_cm)
        involved = set()
        for i, rl in enumerate(rows_all):
            for j, cl in enumerate(cols_all):
                if cm_full[i, j] and rl != cl:
                    involved.add(rl)
                    involved.add(cl)
        if involved:
            r_idx = [i for i, l in enumerate(rows_all) if l in involved]
            c_idx = [j for j, l in enumerate(cols_all) if l in involved]
            sub = cm_full[np.ix_(r_idx, c_idx)]
            r_lab = [rows_all[i] for i in r_idx]
            c_lab = [cols_all[j] for j in c_idx]
            fig, ax = plt.subplots(figsize=(max(6.5, 0.7 * len(c_lab) + 3), max(4.5, 0.55 * len(r_lab) + 2.5)))
            im = _heatmap(ax, sub, r_lab, c_lab,
                          "Confusion Matrix – Các intent bị nhầm lẫn (nhóm ML)", fontsize=10)
            fig.colorbar(im, ax=ax, fraction=0.04, pad=0.03)
            save(fig, "intent_cm", "08_confusion_matrix_intent.png")

    # ---- 09. Khảo sát ngưỡng ----
    if rep.threshold_sweep:
        th = [r["threshold"] for r in rep.threshold_sweep]
        fig, ax = plt.subplots(figsize=(8.5, 4.8))
        ax.plot(th, [r["accuracy"] for r in rep.threshold_sweep], "-o", color="#2E75B6", label="Accuracy")
        ax.plot(th, [r["ml_coverage"] for r in rep.threshold_sweep], "-s", color="#70AD47", label="Tỷ lệ ML trả lời")
        ax.plot(th, [r["wrong_answer_rate"] for r in rep.threshold_sweep], "-^", color="#C00000",
                label="Tỷ lệ ML trả lời sai")
        ax.axvline(rep.config_threshold, color="black", ls="--", lw=1.5, label=f"Hiện tại = {rep.config_threshold:.2f}")
        if rep.best_threshold is not None:
            ax.axvline(rep.best_threshold, color="#ED7D31", ls=":", lw=2, label=f"Accuracy cao nhất = {rep.best_threshold:.2f}")
        ax.set_ylim(-0.02, 1.05)
        ax.set_xlabel("Ngưỡng confidence")
        ax.set_yticks(np.arange(0, 1.01, 0.2))
        ax.set_yticklabels([f"{int(t * 100)}%" for t in np.arange(0, 1.01, 0.2)])
        ax.legend(frameon=False, fontsize=9, loc="upper center", bbox_to_anchor=(0.5, -0.16), ncol=3)
        ax.grid(alpha=0.3)
        ax.set_title("Ảnh hưởng của ngưỡng confidence", fontweight="bold", pad=12)
        save(fig, "threshold", "09_nguong_tin_cay.png")

    return saved


# ===========================================================================
# 5. BÁO CÁO WORD (.docx)
# ===========================================================================
def _build_comments(rep: EvaluationReport) -> List[Tuple[str, str]]:
    """Sinh nhận xét tự động từ số liệu (để báo cáo luôn khớp với kết quả chạy)."""
    c: List[Tuple[str, str]] = []
    wrong = [s for s in rep.samples if not s["is_correct"]]

    c.append(("Tổng quan. ",
              f"Trên {rep.total_samples} câu hỏi kiểm thử, chatbot trả lời đúng hoàn toàn (đúng nguồn và đúng intent "
              f"với nhóm ML) {rep.accuracy_end_to_end * 100:.1f}%; riêng việc định tuyến đúng nguồn "
              f"(rule-based / ML / fallback) đạt {rep.accuracy_source * 100:.1f}%, F1 macro {rep.f1_macro:.3f}."))

    if rep.group_accuracy:
        ordered = sorted(rep.group_accuracy.items(), key=lambda kv: kv[1]["accuracy"])
        worst, best = ordered[0], ordered[-1]
        c.append(("Theo nhóm. ",
                  f"Nhóm tốt nhất là “{best[0]}” ({best[1]['accuracy'] * 100:.0f}%). "
                  f"Nhóm yếu nhất là “{worst[0]}” ({worst[1]['accuracy'] * 100:.0f}%, "
                  f"{worst[1]['correct']}/{worst[1]['total']} câu đúng)."))

    rb_missed = [s for s in rep.samples if s["expected_source"] == "rule_based" and s["predicted_source"] != "rule_based"]
    rb_total = sum(1 for s in rep.samples if s["expected_source"] == "rule_based")
    if rb_total:
        if rb_missed:
            dyn = sum(1 for s in rb_missed if _is_dynamic(s["predicted_intent"]))
            msg = (f"Có {len(rb_missed)}/{rb_total} câu hỏi về dữ liệu nội bộ không được rule-based bắt "
                   f"và bị chuyển xuống mô hình ML/fallback")
            if dyn:
                msg += f" ({dyn} câu rơi vào intent “dynamic” nên chỉ nhận câu trả lời gợi ý chung)"
            msg += ". Nên bổ sung hoặc mở rộng từ khóa/luật trong rule_based.py cho các câu này (xem mục các trường hợp sai)."
            c.append(("Rule-based. ", msg))
        else:
            c.append(("Rule-based. ", f"Toàn bộ {rb_total} câu hỏi dữ liệu nội bộ đều được rule-based xử lý đúng."))

    if rep.ml_samples:
        msg = (f"Trên {rep.ml_samples} câu hỏi kiến thức chung, độ chính xác intent đạt "
               f"{rep.intent_accuracy * 100:.1f}% (F1 macro {rep.intent_f1_macro:.3f}). "
               f"Các câu kiểm thử được diễn đạt khác câu mẫu nên con số này phản ánh khả năng khái quát hoá.")
        if rep.top_confusions:
            t, p_, n = rep.top_confusions[0]
            msg += f" Nhầm lẫn phổ biến nhất: “{t}” bị nhận thành “{p_}” ({n} lần)."
        c.append(("Phân loại ý định. ", msg))

    fb_wrong = [s for s in rep.samples if s["expected_source"] == "fallback" and s["predicted_source"] != "fallback"]
    fb_total = sum(1 for s in rep.samples if s["expected_source"] == "fallback")
    if fb_total:
        c.append(("Fallback. ",
                  f"Tỷ lệ fallback thực tế là {rep.fallback_rate * 100:.1f}%. Trong {fb_total} câu ngoài phạm vi, "
                  f"{fb_total - len(fb_wrong)} câu được từ chối đúng cách"
                  + (f"; {len(fb_wrong)} câu bị mô hình ML trả lời nhầm bằng một intent có sẵn (dấu hiệu ngưỡng confidence còn thấp "
                     f"hoặc thiếu mẫu ngoài phạm vi)." if fb_wrong else ".")))

    c.append(("Độ trễ. ",
              f"Độ trễ trung bình {rep.avg_latency_ms:.1f} ms, median {rep.median_latency_ms:.1f} ms, "
              f"p95 {rep.p95_latency_ms:.1f} ms, lớn nhất {rep.max_latency_ms:.1f} ms (đã loại lần khởi động nguội)."))

    if rep.best_threshold is not None:
        same = abs(rep.best_threshold - rep.config_threshold) < 1e-9
        c.append(("Ngưỡng confidence. ",
                  f"Ngưỡng hiện tại là {rep.config_threshold:.2f}. "
                  + ("Đây cũng là mức cho accuracy cao nhất trên bộ kiểm thử." if same else
                     f"Trong bộ kiểm thử, ngưỡng {rep.best_threshold:.2f} cho accuracy cao nhất; có thể cân nhắc điều chỉnh "
                     f"INTENT_CONFIDENCE_THRESHOLD trong .env.")
                  + " Cần kiểm chứng lại trên bộ dữ liệu lớn hơn trước khi đổi."))

    c.append(("Hạn chế. ",
              f"Bộ kiểm thử gồm {rep.total_samples} câu do nhóm phát triển tự xây dựng, mỗi intent chỉ có 1–2 câu, "
              f"nên các chỉ số theo từng intent có độ biến động lớn; nên mở rộng bằng câu hỏi thật của người dùng. "
              f"Nhãn kỳ vọng được gán thủ công. Dữ liệu cá nhân được kiểm tra trên cơ sở dữ liệu mẫu (mock) hoặc "
              f"dữ liệu cấu hình trong .env tại thời điểm chạy."))
    return c


def generate_docx_report(rep: EvaluationReport, charts: Dict[str, Path], path: Path) -> Path:
    from docx import Document
    from docx.enum.section import WD_ORIENT
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt, RGBColor

    FONT = "Times New Roman"
    NAVY = RGBColor(0x1F, 0x3A, 0x5F)

    doc = Document()

    # ---- Trang & style ----
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Cm(21.0), Cm(29.7)
    sec.left_margin = sec.right_margin = Cm(2.5)
    sec.top_margin = sec.bottom_margin = Cm(2.2)
    content_w = 16.0  # cm

    def set_font(style, size, bold=None, color=None):
        style.font.name = FONT
        style.font.size = Pt(size)
        if bold is not None:
            style.font.bold = bold
        if color is not None:
            style.font.color.rgb = color
        rpr = style.element.get_or_add_rPr()
        rfonts = rpr.find(qn("w:rFonts"))
        if rfonts is None:
            rfonts = OxmlElement("w:rFonts")
            rpr.append(rfonts)
        for att in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
            if rfonts.get(qn(att)) is not None:
                del rfonts.attrib[qn(att)]
        for att in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
            rfonts.set(qn(att), FONT)

    set_font(doc.styles["Normal"], 12)
    doc.styles["Normal"].paragraph_format.space_after = Pt(6)
    doc.styles["Normal"].paragraph_format.line_spacing = 1.2
    for name, size, before in (("Title", 22, 0), ("Heading 1", 15, 16), ("Heading 2", 13, 10)):
        st = doc.styles[name]
        set_font(st, size, bold=True, color=NAVY)
        st.paragraph_format.space_before = Pt(before)
        st.paragraph_format.space_after = Pt(6)
        st.paragraph_format.keep_with_next = True

    # ---- Helpers ----
    def shade(cell, fill):
        tcpr = cell._tc.get_or_add_tcPr()
        shd = OxmlElement("w:shd")
        shd.set(qn("w:val"), "clear")
        shd.set(qn("w:color"), "auto")
        shd.set(qn("w:fill"), fill)
        tcpr.append(shd)

    def repeat_header(row):
        trpr = row._tr.get_or_add_trPr()
        el = OxmlElement("w:tblHeader")
        el.set(qn("w:val"), "true")
        trpr.append(el)

    def no_split(row):
        trpr = row._tr.get_or_add_trPr()
        el = OxmlElement("w:cantSplit")
        el.set(qn("w:val"), "true")
        trpr.append(el)

    def para(text="", bold=False, italic=False, size=None, align=None, after=None, style=None):
        p = doc.add_paragraph(style=style)
        if text:
            r = p.add_run(text)
            r.bold, r.italic = bold, italic
            if size:
                r.font.size = Pt(size)
        if align is not None:
            p.alignment = align
        if after is not None:
            p.paragraph_format.space_after = Pt(after)
        return p

    def bullet(lead, text):
        p = doc.add_paragraph(style="List Bullet")
        r = p.add_run(lead)
        r.bold = True
        p.add_run(text)
        p.paragraph_format.space_after = Pt(4)
        return p

    def table(header, rows, widths, font=10.5, center=(), fills=None):
        t = doc.add_table(rows=1, cols=len(header))
        t.style = "Table Grid"
        t.alignment = WD_TABLE_ALIGNMENT.CENTER
        t.autofit = False
        for i, w in enumerate(widths):      # gridCol: cần cho Word/LibreOffice
            t.columns[i].width = Cm(w)
        for i, h in enumerate(header):
            c = t.rows[0].cells[i]
            c.width = Cm(widths[i])
            c.text = ""
            run = c.paragraphs[0].add_run(h)
            run.bold = True
            run.font.size = Pt(font)
            run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
            c.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
            shade(c, "1F3A5F")
        repeat_header(t.rows[0])
        for ri, row in enumerate(rows):
            cells = t.add_row().cells
            no_split(t.rows[-1])
            for i, val in enumerate(row):
                cells[i].width = Cm(widths[i])
                cells[i].text = ""
                p = cells[i].paragraphs[0]
                p.paragraph_format.space_after = Pt(0)
                p.paragraph_format.line_spacing = 1.0
                run = p.add_run(str(val))
                run.font.size = Pt(font)
                if i in center:
                    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                if fills and fills[ri]:
                    shade(cells[i], fills[ri])
                elif ri % 2 == 1:
                    shade(cells[i], "F2F6FA")
        doc.add_paragraph().paragraph_format.space_after = Pt(2)
        return t

    def figure(key, caption, width_cm=15.0):
        if key not in charts:
            return
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.keep_with_next = True
        p.add_run().add_picture(str(charts[key]), width=Cm(width_cm))
        cp = para(caption, italic=True, size=10.5, align=WD_ALIGN_PARAGRAPH.CENTER, after=10)
        return cp

    def pct(x):
        return f"{x * 100:.1f}%"

    # ---- Footer: số trang ----
    fp = sec.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    fr = fp.add_run("Báo cáo đánh giá chatbot AI – Trang ")
    fr.font.size = Pt(10)
    run = fp.add_run()
    run.font.size = Pt(10)
    for kind, text in (("begin", None), (None, " PAGE "), ("end", None)):
        if kind:
            el = OxmlElement("w:fldChar")
            el.set(qn("w:fldCharType"), kind)
        else:
            el = OxmlElement("w:instrText")
            el.set(qn("xml:space"), "preserve")
            el.text = text
        run._r.append(el)

    # ================= TRANG ĐẦU =================
    para("BÁO CÁO ĐÁNH GIÁ HIỆU QUẢ CHATBOT AI", bold=True, size=19,
         align=WD_ALIGN_PARAGRAPH.CENTER, after=4).runs[0].font.color.rgb = NAVY
    para("Hệ thống hybrid Rule-based + Phân loại ý định (TF-IDF & Cosine Similarity)",
         italic=True, size=13, align=WD_ALIGN_PARAGRAPH.CENTER, after=14)

    table(["Thông tin", "Giá trị"], [
        ["Thời điểm đánh giá", rep.timestamp],
        ["Tổng số câu hỏi kiểm thử", f"{rep.total_samples} (trong đó {rep.ml_samples} câu thuộc nhóm ML)"],
        ["Chế độ dữ liệu (DB_MODE)", str(config.DB_MODE)],
        ["Ngưỡng confidence (INTENT_CONFIDENCE_THRESHOLD)", f"{rep.config_threshold:.2f}"],
    ], [7.5, 8.5])

    # ================= 1. PHƯƠNG PHÁP =================
    doc.add_heading("1. Mục tiêu và phương pháp đánh giá", level=1)
    para("Chatbot xử lý mỗi câu hỏi theo ba bước: (1) rule-based tra cứu trực tiếp dữ liệu nội bộ "
         "(phòng khám, bác sĩ, lịch hẹn, hóa đơn, ví…); (2) nếu không khớp luật, mô hình phân loại ý định "
         "chọn câu trả lời kiến thức chung phù hợp nhất; (3) nếu độ tin cậy thấp hơn ngưỡng, chatbot trả lời fallback "
         "và gợi ý liên hệ lễ tân.")
    para("Mỗi câu hỏi kiểm thử được gán sẵn nguồn trả lời kỳ vọng và (với nhóm ML) intent kỳ vọng. Báo cáo đo ba khía cạnh:")
    bullet("Định tuyến nguồn: ", "chatbot có đưa câu hỏi đến đúng bộ xử lý (rule-based / ML / fallback) hay không.")
    bullet("Phân loại intent: ", "với câu hỏi kiến thức chung, mô hình có chọn đúng intent hay không.")
    bullet("Vận hành: ", "độ trễ phản hồi, tỷ lệ fallback và độ tin cậy của mô hình.")
    para("Một câu được tính là đúng end-to-end khi chatbot trả lời đúng nguồn và, nếu là câu thuộc nhóm ML, "
         "đúng cả intent. Độ trễ được đo sau một lần chạy khởi động để không tính thời gian nạp mô hình.")

    # ================= 2. KẾT QUẢ TỔNG HỢP =================
    doc.add_heading("2. Kết quả tổng hợp", level=1)
    table(["Chỉ số", "Giá trị", "Ý nghĩa"], [
        ["Accuracy end-to-end", pct(rep.accuracy_end_to_end), "Tỷ lệ câu trả lời đúng hoàn toàn"],
        ["Accuracy định tuyến nguồn", pct(rep.accuracy_source), "Tỷ lệ câu được đưa đúng bộ xử lý"],
        ["Precision (macro)", f"{rep.precision_macro:.3f}", "Trung bình precision của 3 nguồn"],
        ["Recall (macro)", f"{rep.recall_macro:.3f}", "Trung bình recall của 3 nguồn"],
        ["F1-score (macro)", f"{rep.f1_macro:.3f}", "Trung bình F1, các nguồn có trọng số bằng nhau"],
        ["F1-score (weighted)", f"{rep.f1_weighted:.3f}", "Trung bình F1 theo số mẫu mỗi nguồn"],
        ["Accuracy intent (nhóm ML)", pct(rep.intent_accuracy) if rep.ml_samples else "–",
         "Tỷ lệ chọn đúng intent trên câu hỏi kiến thức chung"],
        ["F1-score intent (macro)", f"{rep.intent_f1_macro:.3f}" if rep.ml_samples else "–",
         "F1 trung bình theo từng intent"],
        ["Fallback rate", pct(rep.fallback_rate), "Tỷ lệ câu chatbot từ chối / chưa hiểu"],
        ["Latency trung bình", f"{rep.avg_latency_ms:.1f} ms", "Thời gian xử lý mỗi câu"],
        ["Latency p95", f"{rep.p95_latency_ms:.1f} ms", "95% câu hỏi được xử lý nhanh hơn mức này"],
    ], [5.2, 2.8, 8.0], center=(1,))
    figure("overview", "Hình 1. Tổng quan các chỉ số đánh giá")

    # ================= 3. ĐỊNH TUYẾN NGUỒN =================
    doc.add_heading("3. Hiệu quả định tuyến nguồn trả lời", level=1)
    rows = []
    for src in SOURCES:
        v = rep.per_source[src]
        rows.append([SOURCE_LABEL[src], f"{v['precision']:.3f}", f"{v['recall']:.3f}",
                     f"{v['f1']:.3f}", v["support"]])
    table(["Nguồn", "Precision", "Recall", "F1-score", "Số mẫu"], rows, [4.6, 2.8, 2.8, 2.8, 3.0], center=(1, 2, 3, 4))
    figure("source_cm", "Hình 2. Confusion matrix của nguồn trả lời (hàng: kỳ vọng, cột: thực tế)", 10.5)
    para("Phân bổ nguồn trả lời thực tế so với kỳ vọng:")
    table(["Nguồn", "Kỳ vọng", "Thực tế"],
          [[SOURCE_LABEL[s], f"{rep.expected_distribution[s]:.1f}%", f"{rep.source_distribution[s]:.1f}%"] for s in SOURCES],
          [6.0, 4.5, 4.5], center=(1, 2))
    figure("distribution", "Hình 3. Phân bổ nguồn trả lời: kỳ vọng so với thực tế", 12.5)

    # ================= 4. THEO NHÓM =================
    doc.add_heading("4. Hiệu quả theo nhóm câu hỏi", level=1)
    rows, fills = [], []
    for g, v in sorted(rep.group_accuracy.items()):
        rows.append([g, v["total"], v["correct"], pct(v["accuracy"])])
        fills.append("FBE5D6" if v["accuracy"] < 0.5 else None)
    table(["Nhóm câu hỏi", "Số câu", "Đúng", "Accuracy"], rows, [8.6, 2.4, 2.4, 2.6], center=(1, 2, 3), fills=fills)
    para("Các nhóm có accuracy dưới 50% được tô nền cam.", italic=True, size=10.5)
    figure("group_accuracy", "Hình 4. Độ chính xác end-to-end theo nhóm câu hỏi")

    # ================= 5. INTENT =================
    if rep.ml_samples:
        doc.add_heading("5. Hiệu quả phân loại ý định (nhóm ML)", level=1)
        para(f"Phần này chỉ xét {rep.ml_samples} câu hỏi kiến thức chung mà chatbot cần trả lời bằng mô hình. "
             f"Câu nào không được mô hình trả lời (bị rule-based chặn hoặc rơi vào fallback) được tính là sai và "
             f"xuất hiện ở cột “{NOT_ML}” trong confusion matrix.")
        table(["Chỉ số", "Giá trị"], [
            ["Accuracy", pct(rep.intent_accuracy)],
            ["Precision (macro)", f"{rep.intent_precision_macro:.3f}"],
            ["Recall (macro)", f"{rep.intent_recall_macro:.3f}"],
            ["F1-score (macro)", f"{rep.intent_f1_macro:.3f}"],
            ["F1-score (weighted)", f"{rep.intent_f1_weighted:.3f}"],
        ], [8.0, 4.0], center=(1,))
        figure("intent_f1", "Hình 5. F1-score theo từng intent", 13.0)
        figure("intent_cm", "Hình 6. Confusion matrix của các intent bị nhầm lẫn (hàng: kỳ vọng, cột: dự đoán). "
               "Các intent nhận diện đúng hoàn toàn được lược bỏ cho dễ đọc; bản đầy đủ nằm trong file JSON.", 15.0)

        if rep.top_confusions:
            doc.add_heading("Các cặp intent bị nhầm nhiều nhất", level=2)
            table(["Intent kỳ vọng", "Bị nhận thành", "Số lần"],
                  [[a, b, n] for a, b, n in rep.top_confusions], [6.0, 6.0, 3.0], center=(2,))

        doc.add_heading("Chi tiết precision / recall / F1 theo intent", level=2)
        rows, fills = [], []
        for k, v in sorted(rep.intent_report.items(), key=lambda kv: (kv[1]["f1-score"], kv[0])):
            rows.append([k, f"{v['precision']:.2f}", f"{v['recall']:.2f}", f"{v['f1-score']:.2f}", int(v["support"])])
            fills.append("FBE5D6" if v["f1-score"] < 0.5 else None)
        table(["Intent", "Precision", "Recall", "F1", "Số mẫu"], rows, [6.2, 2.4, 2.4, 2.4, 2.6],
              font=10, center=(1, 2, 3, 4), fills=fills)

    # ================= 6. ĐỘ TRỄ =================
    doc.add_heading("6. Độ trễ phản hồi", level=1)
    rows = [["Tất cả", len(rep.samples), f"{rep.avg_latency_ms:.1f}", f"{rep.median_latency_ms:.1f}",
             f"{rep.p95_latency_ms:.1f}", f"{rep.max_latency_ms:.1f}"]]
    for src, v in rep.latency_by_source.items():
        rows.append([SOURCE_LABEL.get(src, src), v["count"], f"{v['mean']:.1f}", f"{v['median']:.1f}",
                     f"{v['p95']:.1f}", f"{v['max']:.1f}"])
    table(["Nguồn", "Số mẫu", "Trung bình (ms)", "Median (ms)", "p95 (ms)", "Max (ms)"], rows,
          [3.6, 2.0, 3.0, 2.6, 2.4, 2.4], center=(1, 2, 3, 4, 5))
    figure("latency", "Hình 7. Phân bố độ trễ và độ trễ theo nguồn trả lời", 16.0)

    # ================= 7. CONFIDENCE =================
    if "confidence" in charts or rep.threshold_sweep:
        doc.add_heading("7. Độ tin cậy và ngưỡng confidence", level=1)
        para("Bộ phân loại ý định so khớp câu hỏi với kho câu mẫu bằng cosine similarity; giá trị lớn nhất là "
             "confidence. Nếu confidence thấp hơn ngưỡng, chatbot chuyển sang fallback. Ngưỡng cao làm giảm số câu "
             "trả lời sai nhưng làm tăng số câu bị từ chối; ngưỡng thấp thì ngược lại.")
        figure("confidence", "Hình 8. Phân bố confidence của các câu hỏi đã đi qua bộ phân loại ý định", 13.5)
        figure("threshold", "Hình 9. Accuracy, độ phủ và tỷ lệ trả lời sai theo ngưỡng confidence", 13.5)
        if rep.threshold_sweep:
            rows = [[f"{r['threshold']:.2f}", pct(r["accuracy"]), pct(r["ml_coverage"]), pct(r["wrong_answer_rate"])]
                    for r in rep.threshold_sweep[::2]]
            table(["Ngưỡng", "Accuracy", "ML trả lời", "ML trả lời sai"], rows, [3.5, 3.5, 3.5, 3.5], center=(0, 1, 2, 3))

    # ================= 8. CÂU SAI =================
    doc.add_heading("8. Các trường hợp chatbot trả lời sai", level=1)
    wrong = [s for s in rep.samples if not s["is_correct"]]
    if not wrong:
        para("Không có trường hợp sai trong bộ kiểm thử.")
    else:
        para(f"Có {len(wrong)}/{rep.total_samples} câu hỏi chưa đạt kỳ vọng:")
        rows = []
        for s in wrong:
            exp = SOURCE_LABEL.get(s["expected_source"], s["expected_source"])
            if s["expected_source"] == "ml_model":
                exp += f"\n{s['expected_intent']}"
            got = SOURCE_LABEL.get(s["predicted_source"], s["predicted_source"])
            if s["predicted_intent"] and s["predicted_intent"] not in ("rule_based", "fallback"):
                got += f"\n{s['predicted_intent']}"
            conf = "–" if s["confidence"] is None else f"{s['confidence']:.2f}"
            rows.append([s["question"].strip() or "(câu rỗng)", exp, got, conf])
        table(["Câu hỏi", "Kỳ vọng", "Thực tế", "Conf."], rows, [6.4, 3.9, 4.2, 1.5], font=10, center=(3,))

    # ================= 9. NHẬN XÉT =================
    doc.add_heading("9. Nhận xét và hạn chế", level=1)
    for lead, text in _build_comments(rep):
        bullet(lead, text)

    # ================= PHỤ LỤC =================
    doc.add_page_break()
    doc.add_heading("Phụ lục. Kết quả chi tiết từng câu hỏi", level=1)
    rows, fills = [], []
    for i, s in enumerate(rep.samples, 1):
        got = SOURCE_LABEL.get(s["predicted_source"], s["predicted_source"])
        exp = SOURCE_LABEL.get(s["expected_source"], s["expected_source"])
        if s["expected_source"] == "ml_model":
            exp += f" / {s['expected_intent']}"
            if s["predicted_source"] == "ml_model":
                got += f" / {s['predicted_intent']}"
        conf = "–" if s["confidence"] is None else f"{s['confidence']:.2f}"
        rows.append([i, s["question"].strip() or "(câu rỗng)", exp, got, conf,
                     f"{s['latency_ms']:.0f}", "Đúng" if s["is_correct"] else "Sai"])
        fills.append(None if s["is_correct"] else "FBE5D6")
    table(["#", "Câu hỏi", "Kỳ vọng", "Thực tế", "Conf.", "ms", "KQ"], rows,
          [0.9, 5.2, 3.5, 3.5, 1.2, 1.0, 1.2], font=9, center=(0, 4, 5, 6), fills=fills)

    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(path))
    return path


# ===========================================================================
# 6. ĐIỂM VÀO
# ===========================================================================
def _main():
    ap = argparse.ArgumentParser(description="Đánh giá chatbot và xuất báo cáo vào thư mục reports/")
    ap.add_argument("--out", default=None, help="Thư mục xuất báo cáo (mặc định: chatbot/reports)")
    ap.add_argument("--no-charts", action="store_true", help="Không xuất biểu đồ")
    ap.add_argument("--no-docx", action="store_true", help="Không xuất file Word")
    ap.add_argument("--no-json", action="store_true", help="Không xuất file JSON")
    ap.add_argument("-q", "--quiet", action="store_true", help="Ít log trên màn hình")
    args = ap.parse_args()
    run_evaluation(
        verbose=not args.quiet,
        report_dir=args.out,
        save_charts=not args.no_charts,
        save_docx=not args.no_docx,
        save_json=not args.no_json,
    )


if __name__ == "__main__":
    _main()
