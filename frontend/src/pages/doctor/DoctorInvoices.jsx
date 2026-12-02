import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { HiOutlineReceiptTax, HiOutlineEye } from "react-icons/hi";
import { StatTile } from "../../components/app/StatTile";
import Modal from "../../components/ui/Modal";
import Tabs from "../../components/ui/Tabs";
import Button from "../../components/ui/Button";
import { InvoiceStatusBadge, InvoiceApprovalStatusBadge } from "../../components/ui/StatusBadge";
import { TableShell, Th, Td, Tr } from "../../components/ui/Table";
import { EmptyState, Spinner } from "../../components/ui/Feedback";
import { doctorService } from "../../services/doctorService";
import { formatCurrency, formatDate } from "../../utils/formatters";
import { PAYMENT_METHOD_LABEL, INVOICE_APPROVAL_OPTIONS } from "../../utils/constants";

/**
 * Danh sách hóa đơn bác sĩ đã lập — theo dõi vòng duyệt với quầy tiếp đón.
 */
export default function DoctorInvoices() {
  const [loading, setLoading] = useState(true);
  const [list, setList] = useState([]);
  const [approval, setApproval] = useState("");
  const [detail, setDetail] = useState(null);

  async function load() {
    try {
      setLoading(true);
      const res = await doctorService.getMyInvoices({ status: approval || undefined });
      setList(res.data);
    } catch (err) {
      toast.error(err.message || "Không tải được danh sách hóa đơn.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [approval]); // eslint-disable-line

  const totalPending = list.filter((i) => i.approvalStatus === "pending").length;
  const totalApproved = list.filter((i) => i.approvalStatus === "approved").length;
  const totalAmount = list.reduce((s, i) => s + i.amount, 0);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile icon={HiOutlineReceiptTax} label="Tổng hóa đơn" value={formatCurrency(totalAmount)} />
        <StatTile icon={HiOutlineReceiptTax} label="Chờ duyệt" value={totalPending} />
        <StatTile icon={HiOutlineReceiptTax} label="Đã duyệt" value={totalApproved} />
      </div>

      <Tabs tabs={INVOICE_APPROVAL_OPTIONS} active={approval} onChange={setApproval} />

      {loading ? (
        <Spinner label="Đang tải danh sách hóa đơn…" />
      ) : list.length === 0 ? (
        <EmptyState title="Chưa có hóa đơn nào" description="Lập hóa đơn ngay trong trang chi tiết lịch hẹn sau khi kết đơn." />
      ) : (
        <TableShell>
          <thead>
            <tr>
              <Th>Mã HĐ</Th><Th>Bệnh nhân</Th><Th>Ngày lập</Th><Th>Số tiền</Th><Th>Duyệt</Th><Th>Thanh toán</Th><Th className="text-right">Thao tác</Th>
            </tr>
          </thead>
          <tbody>
            {list.map((inv) => (
              <Tr key={inv.id}>
                <Td className="font-mono text-xs text-muted-foreground">#{inv.id}</Td>
                <Td className="font-semibold">{inv.patientName}</Td>
                <Td>{formatDate(inv.createdAt)}</Td>
                <Td className="font-semibold tabular-nums">{formatCurrency(inv.amount)}</Td>
                <Td><InvoiceApprovalStatusBadge status={inv.approvalStatus} /></Td>
                <Td>
                  <InvoiceStatusBadge status={inv.status} />
                  {inv.paymentMethod && (
                    <p className="mt-1 text-xs text-muted-foreground">{PAYMENT_METHOD_LABEL[inv.paymentMethod] || inv.paymentMethod}</p>
                  )}
                </Td>
                <Td>
                  <div className="flex justify-end">
                    <Button variant="ghost" size="icon" onClick={() => setDetail(inv)} title="Xem chi tiết" aria-label={`Xem hóa đơn #${inv.id}`}>
                      <HiOutlineEye />
                    </Button>
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </TableShell>
      )}

      <Modal open={!!detail} onClose={() => setDetail(null)} title={`Hóa đơn #${detail?.id}`} subtitle={detail?.patientName}>
        {detail && (
          <div className="space-y-4">
            <div className="divide-y divide-border rounded-tile bg-tile/60">
              {detail.items.map((it, i) => (
                <div key={i} className="flex justify-between px-4 py-3 text-sm">
                  <span className="text-muted-foreground">{it.label}</span>
                  <span className="font-semibold tabular-nums">{formatCurrency(it.amount)}</span>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between px-1">
              <span className="font-semibold">Tổng cộng</span>
              <span className="text-headline tabular-nums">{formatCurrency(detail.amount)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <InvoiceApprovalStatusBadge status={detail.approvalStatus} />
              <InvoiceStatusBadge status={detail.status} />
            </div>
            {detail.rejectedReason && (
              <p className="rounded-tile bg-destructive-soft px-4 py-3 text-sm text-destructive">
                <strong>Quầy tiếp đón từ chối:</strong> {detail.rejectedReason}
              </p>
            )}
            {detail.approvalStatus === "rejected" && (
              <p className="text-sm text-muted-foreground">
                Mở lại lịch hẹn tương ứng để sửa khoản mục rồi gửi duyệt lại.
              </p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
