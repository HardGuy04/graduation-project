export function formatCurrency(value) {
  if (value == null) return "—";
  return new Intl.NumberFormat("vi-VN", {
    style: "currency",
    currency: "VND",
    maximumFractionDigits: 0,
  }).format(value);
}

/**
 * Ngày hôm nay dạng 'YYYY-MM-DD' theo GIỜ PHÒNG KHÁM (UTC+7), không phải UTC.
 * new Date().toISOString() trả giờ UTC: từ 00:00 đến 07:00 giờ VN nó vẫn là "hôm qua",
 * khiến lịch hẹn của hôm nay bị lọc mất.
 */
export const CLINIC_OFFSET_MINUTES = 7 * 60;

export function clinicToday(offsetMinutes = CLINIC_OFFSET_MINUTES) {
  const shifted = new Date(Date.now() + offsetMinutes * 60_000);
  return shifted.toISOString().slice(0, 10);
}

export function formatDate(dateStr, options) {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("vi-VN", options || { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function formatDateLong(dateStr) {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("vi-VN", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
}

export function formatDateTime(dateStr) {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return `${d.toLocaleDateString("vi-VN")} ${d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}`;
}

export function getInitials(name = "") {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function timeAgo(dateStr) {
  const d = new Date(dateStr);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return "vừa xong";
  if (diff < 3600) return `${Math.floor(diff / 60)} phút trước`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} giờ trước`;
  return `${Math.floor(diff / 86400)} ngày trước`;
}
