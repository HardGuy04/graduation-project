import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  HiOutlineCreditCard, HiOutlineCheckCircle, HiOutlineShieldCheck,
  HiOutlineReceiptTax, HiOutlineXCircle, HiOutlineExternalLink,
} from "react-icons/hi";
import { Button } from "@/components/kit/button";
import { Card, Tile } from "../../components/app/Surface";
import { InvoiceBadge } from "../../components/app/Badge";
import { FormRow } from "../../components/app/Field";
import { ComboboxField } from "../../components/app/ComboboxField";
import { AppDialog } from "../../components/app/Dialog";
import { Empty, ErrorState, Loading } from "../../components/app/Feedback";
import { PageHeader } from "../../components/app/PageHeader";
import { useAuth } from "../../context/AuthContext";
import { patientService } from "../../services/patientService";
import { formatCurrency, formatDate } from "../../utils/formatters";
import { PAYMENT_METHOD_LABEL, VNPAY_BANK_OPTIONS, VNPAY_RESPONSE_MESSAGE } from "../../utils/constants";

const RETURN_KEYS = ["vnpay", "purpose", "code", "invoice", "wallet", "reason"];
const RETURN_ERRORS = {
  INVALID_SIGNATURE: "Chữ ký giao dịch không hợp lệ, giao dịch không được ghi nhận.",
  AMOUNT_MISMATCH: "Số tiền VNPay trả về không khớp với giao dịch.",
  PAYMENT_NOT_FOUND: "Không tìm thấy giao dịch tương ứng.",
  PAYMENT_NOT_READY: "Cổng VNPay chưa được cấu hình trên máy chủ.",
};

function readVnpayReturn(params) {
  const status = params.get("vnpay");
  if (!status) return null;
  return {
    status,
    purpose: params.get("purpose"),
    code: params.get("code"),
    invoiceId: params.get("invoice"),
    toWallet: params.get("wallet") === "1",
    reason: params.get("reason"),
  };
}

export default function PatientInvoices() {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [list, setList] = useState([]);
  const [payment, setPayment] = useState({ vnpayEnabled: false, minAmount: 10000 });
  const [payTarget, setPayTarget] = useState(null);
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState(() => readVnpayReturn(params));

  async function load() {
    try {
      const i = await patientService.getInvoices(user.id);
      setList(i.data);
      setError("");
    } catch (err) {
      setError(err.message || "Không tải được hóa đơn của bạn.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- nạp dữ liệu ban đầu, setState diễn ra sau await
    load();
  }, [user.id]); // eslint-disable-line

  useEffect(() => {
    patientService.getPaymentConfig().then((r) => setPayment(r.data)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!params.has("vnpay")) return;
    const next = new URLSearchParams(params);
    RETURN_KEYS.forEach((k) => next.delete(k));
    setParams(next, { replace: true });
  }, []); // eslint-disable-line

  if (loading) return <Loading label="Đang tải hóa đơn của bạn…" />;
  if (error) return <ErrorState message={error} onRetry={() => { setLoading(true); load(); }} />;

  const unpaid = list.filter((i) => i.status === "unpaid");

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Thanh toán"
        title="Hóa đơn"
        description="Thanh toán hóa đơn khám bệnh qua cổng VNPay (quét mã QR, thẻ ATM nội địa) hoặc đến quầy tiếp đón để thanh toán tiền mặt."
      />

      <section className="flex flex-col gap-6 rounded-card bg-banner p-6 text-foreground sm:flex-row sm:items-center sm:justify-between sm:p-8">
        <div className="flex items-center gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-white/70 text-accent">
            <HiOutlineShieldCheck aria-hidden className="h-6 w-6" />
          </span>
          <div>
            <p className="text-sm text-muted-foreground">Hình thức thanh toán</p>
            <p className="text-display-md">VNPay QR · hoặc tiền mặt tại quầy</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Giao dịch VNPay hết hạn sau 15 phút. Thanh toán tiền mặt vui lòng ra quầy tiếp đón.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {unpaid.length > 0 && (
            <span className="text-sm text-muted-foreground">{unpaid.length} hóa đơn chờ thanh toán</span>
          )}
        </div>
      </section>

      {list.length === 0 ? (
        <Empty
          icon={HiOutlineReceiptTax}
          title="Bạn chưa có hóa đơn nào"
          description="Hóa đơn sẽ xuất hiện ở đây sau khi bác sĩ kết đơn và quầy tiếp đón duyệt xong."
        />
      ) : (
        <ul className="grid gap-3">
          {list.map((inv) => (
            <li key={inv.id}>
              <Card className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-4">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-tile bg-tile">
                    <HiOutlineReceiptTax aria-hidden className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="font-semibold">Hóa đơn #{inv.id}</p>
                    <p className="text-sm text-muted-foreground">
                      {formatDate(inv.createdAt)} · {inv.items.length} khoản mục
                      {inv.paymentMethod && ` · ${PAYMENT_METHOD_LABEL[inv.paymentMethod] || inv.paymentMethod}`}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                  <span className="text-headline tabular-nums">{formatCurrency(inv.amount)}</span>
                  <InvoiceBadge status={inv.status} />
                  {inv.status === "unpaid" && (
                    <Button size="sm" onClick={() => setPayTarget(inv)}><HiOutlineCreditCard /> Thanh toán</Button>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <PayDialog
        invoice={payTarget}
        payment={payment}
        onClose={() => setPayTarget(null)}
      />

      <VnpayResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  );
}

function SuccessState({ title, children }) {
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center" role="status">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary text-primary-foreground">
        <HiOutlineCheckCircle aria-hidden className="h-8 w-8" />
      </span>
      <p className="text-title">{title}</p>
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

function FailureState({ title, children }) {
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center" role="alert">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-destructive-soft text-destructive">
        <HiOutlineXCircle aria-hidden className="h-8 w-8" />
      </span>
      <p className="text-title">{title}</p>
      <p className="text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

function VnpayNote() {
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground">
      <HiOutlineExternalLink aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      Bạn sẽ được chuyển sang cổng VNPay (môi trường sandbox) để hoàn tất. Giao dịch hết hạn sau 15 phút.
    </p>
  );
}

function PayDialog({ invoice, payment, onClose }) {
  const [bankCode, setBankCode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const vnpayAllowed = payment.vnpayEnabled && invoice && invoice.amount >= payment.minAmount;

  useEffect(() => {
    if (!invoice) return;
    setError("");
    setBankCode("");
  }, [invoice]); // eslint-disable-line

  async function handleVnpay() {
    setError("");
    setSubmitting(true);
    try {
      const res = await patientService.payInvoiceVnpay(invoice.id, { bankCode });
      window.location.assign(res.data.paymentUrl);
    } catch (err) {
      setError(err.message || "Không tạo được giao dịch VNPay, vui lòng thử lại");
      setSubmitting(false);
    }
  }

  return (
    <AppDialog
      open={!!invoice}
      onClose={onClose}
      title="Thanh toán hóa đơn"
      description={invoice ? `Hóa đơn #${invoice.id} · ${formatCurrency(invoice.amount)}` : undefined}
      size="sm"
      footer={invoice && (
        <Button className="w-full" onClick={handleVnpay} loading={submitting} disabled={!vnpayAllowed}>
          Thanh toán qua VNPay
        </Button>
      )}
    >
      {invoice && (
        <div className="space-y-4">
          <Tile className="space-y-2.5">
            <Row label="Số tiền hóa đơn" value={formatCurrency(invoice.amount)} />
            <Row label="Nội dung" value={`Thanh toán HĐ #${invoice.id}`} muted />
            <Row label="Cổng thanh toán" value="VNPay" muted />
          </Tile>

          <FormRow label="Hình thức tại VNPay" error={error}>
            <ComboboxField options={VNPAY_BANK_OPTIONS} value={bankCode} onChange={setBankCode} placeholder="Chọn hình thức" />
          </FormRow>

          {!payment.vnpayEnabled && (
            <p className="rounded-tile bg-destructive-soft px-3 py-2 text-xs text-destructive">
              Cổng VNPay chưa được cấu hình trên máy chủ. Vui lòng đến quầy tiếp đón để thanh toán tiền mặt.
            </p>
          )}

          {payment.vnpayEnabled && invoice.amount < payment.minAmount && (
            <p className="rounded-tile bg-destructive-soft px-3 py-2 text-xs text-destructive">
              VNPay chỉ nhận giao dịch từ {formatCurrency(payment.minAmount)}. Vui lòng đến quầy tiếp đón để thanh toán tiền mặt.
            </p>
          )}

          {payment.vnpayEnabled && invoice.amount >= payment.minAmount && <VnpayNote />}
        </div>
      )}
    </AppDialog>
  );
}

function Row({ label, value, muted }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={muted ? "font-medium" : "font-bold tabular-nums"}>{value}</span>
    </div>
  );
}

function VnpayResultDialog({ result, onClose }) {
  const ok = result?.status === "success";
  const isInvoice = result?.purpose === "invoice";
  const subject = isInvoice ? `hóa đơn #${result?.invoiceId}` : "giao dịch";

  let message = "";
  if (result) {
    if (ok) {
      message = isInvoice
        ? `Hóa đơn #${result.invoiceId} đã được thanh toán qua VNPay.`
        : "Giao dịch đã được ghi nhận thành công.";
    } else if (result.status === "error") {
      message = RETURN_ERRORS[result.reason] || "Không xác nhận được kết quả từ VNPay.";
    } else {
      message = VNPAY_RESPONSE_MESSAGE[result.code] || "Giao dịch không thành công.";
    }
  }

  return (
    <AppDialog
      open={!!result}
      onClose={onClose}
      title="Kết quả thanh toán VNPay"
      size="sm"
      footer={<Button className="w-full" onClick={onClose}>Đóng</Button>}
    >
      {result && (ok ? (
        <SuccessState title={`Thanh toán ${subject} thành công`}>{message}</SuccessState>
      ) : (
        <FailureState title={`Thanh toán ${subject} chưa hoàn tất`}>
          {message}
          {result.code && <span className="mt-1 block text-xs">Mã phản hồi VNPay: {result.code}</span>}
        </FailureState>
      ))}
    </AppDialog>
  );
}
