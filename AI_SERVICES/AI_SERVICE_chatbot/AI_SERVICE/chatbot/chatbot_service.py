"""
chatbot_service.py
-------------------
Điểm vào xử lý logic chính của chatbot (được main.py gọi tại endpoint
POST /internal/chatbot). Luồng xử lý theo đúng nguyên lý đã thiết kế:

    1) Tiền xử lý câu hỏi (chuẩn hóa tiếng Việt, loại bỏ ký tự thừa).
    2) Rule-based: nếu câu hỏi liên quan dữ liệu nội bộ (chuyên khoa, bác sĩ,
       lịch làm việc, thông tin phòng khám, lịch hẹn / hồ sơ / hóa đơn / ví của
       người đang đăng nhập, thống kê cho admin) -> truy vấn thẳng từ DB, trả lời
       ngay, KHÔNG cần qua model AI (nhanh, chính xác, không rò rỉ dữ liệu).
    3) Nếu không khớp rule-based -> chuyển cho model phân loại ý định
       (Intent Classification) để xác định câu hỏi thuộc nhóm kiến thức y tế
       chung nào, rồi trả lời bằng câu trả lời tương ứng trong knowledge_base.
    4) Nếu độ tin cậy của model quá thấp -> trả lời fallback, gợi ý liên hệ lễ tân.
"""
from dataclasses import dataclass

from . import rule_based
from . import knowledge_base
from . import config
from .preprocessing import normalize_text
from .intent_classifier import get_classifier

DYNAMIC_FALLBACK_MESSAGE = (
    "Mình chưa tra cứu được thông tin này từ câu hỏi của bạn. Bạn có thể hỏi cụ thể hơn, ví dụ: "
    "'lịch hẹn của tôi', 'hóa đơn chưa thanh toán', 'số dư ví của tôi', 'bác sĩ Hà làm việc ngày nào' "
    "hoặc 'bác sĩ Minh còn giờ trống ngày mai không'."
)

FALLBACK_MESSAGE = (
    "Xin lỗi, tôi chưa hiểu rõ câu hỏi của bạn. Bạn có thể diễn đạt lại, "
    "hoặc liên hệ trực tiếp lễ tân phòng khám để được hỗ trợ nhanh nhất."
)


@dataclass
class ChatbotResult:
    reply: str
    source: str          # "rule_based" | "ml_model" | "fallback"
    intent: str = None   # tag của intent nếu trả lời bằng ml_model
    confidence: float = None


def process_message(message: str, role: str = "patient", user_id: int = None) -> ChatbotResult:
    if not message or not message.strip():
        return ChatbotResult(reply="Bạn vui lòng nhập câu hỏi.", source="fallback")

    text_norm = normalize_text(message)

    # 1) Thử rule-based trước (dữ liệu nội bộ: phòng khám / bác sĩ / lịch / hồ sơ / hóa đơn / ví ...)
    #    user_id và role PHẢI lấy từ phiên đăng nhập (token) do main.py truyền vào.
    rb = rule_based.try_answer_with_rule(message, text_norm, user_id=user_id, role=role)
    if rb:
        # rule_based hiện trả về chuỗi câu trả lời
        return ChatbotResult(reply=rb, source="rule_based", intent="rule_based")

    # 2) Không khớp rule-based -> chuyển cho model phân loại ý định (ML)
    classifier = get_classifier()
    tag, confidence = classifier.predict(message)

    if confidence >= config.INTENT_CONFIDENCE_THRESHOLD:
        if knowledge_base.is_dynamic(tag):
            # Intent cần dữ liệu DB nhưng rule-based không bắt được -> không trả chuỗi mẫu {placeholder}
            return ChatbotResult(reply=DYNAMIC_FALLBACK_MESSAGE, source="fallback", intent=tag, confidence=confidence)
        reply = knowledge_base.get_response_for_tag(tag)
        return ChatbotResult(reply=reply, source="ml_model", intent=tag, confidence=confidence)

    # 3) Độ tin cậy thấp -> fallback
    return ChatbotResult(reply=FALLBACK_MESSAGE, source="fallback", intent=tag, confidence=confidence)