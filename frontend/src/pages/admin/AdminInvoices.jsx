import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import {
  HiOutlineEye, HiOutlineCheckCircle, HiOutlineClock, HiOutlineXCircle,
  HiOutlineCurrencyDollar, HiOutlinePencil,
} from "react-icons/hi";
import { StatTile } from "../../components/app/StatTile";
import Modal from "../../components/ui/Modal";
import Tabs from "../../components/ui/Tabs";
import Button from "../../components/ui/Button";
import { InvoiceStatusBadge, InvoiceApprovalStatusBadge } from "../../components/ui/StatusBadge";
import { TableShell, Th, Td, Tr } from "../../components/ui/Table";
import { EmptyState, Spinner } from "../../components/ui/Feedback";
import ConfirmDialog from "../../components/ui/ConfirmDialog";
import InvoiceItemsForm from "../../components/app/InvoiceItemsForm";
import { adminService } from "../../services/adminService";
import { formatCurrency, formatDate } from "../../utils/formatters";
import { PAYMENT_METHOD_LABEL, INVOICE_APPROVAL_OPTIONS } from "../../utils/constants";

export default function AdminInvoices() {
  const [loading, setLoading] = useState(true);
  const [list, setList] = useState([]);
  const [approval, setApproval] = useState("");
  const [status, setStatus] = useState("");
  const [detail, setDetail] = useState(null);
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [editTarget, setEditTarget] = useState(null);
  const [editItems, setEditItems] = useState([]);
  const [fees, setFees] = useState([]);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setLoading(true);
      const res = await adminService.getInvoices({
        status: approval || undefined,
        paymentStatus: status || undefined,
      });
      setList(res.data);
    } catch (err) {
      toast.error(err.message || "Không tải được danh sách hóa đơn.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [approval, status]); // eslint-disable-line

  // Bảng giá dịch vụ để admin chọn nhanh khi sửa hóa đơn.
  useEffect(() => {
    adminService.getServiceFees()
      .then((r) => setFees(Array.isArray(r.data) ? r.data : []))
      .catch(() => setFees([]));
  }, []);

  /** Mở hộp thoại sửa hóa đơn, nạp sẵn các khoản mục hiện tại. */
  function openEdit(inv) {
    setEditTarget(inv);
    setEditItems((inv.items || []).map((it) => ({ label: it.label, amount: Number(it.amount) || 0 })));
  }

  async function handleSaveEdit() {
    const items = editItems
      .map((it) => ({ label: String(it.label || "").trim(), amount: Number(it.amount) || 0 }))
      .filter((it) => it.label && it.amount > 0);
    if (!items.length) {
      toast.warning("Hóa đơn cần ít nhất một khoản mục có số tiền lớn hơn 0.");
      return;
    }
    try {
      setBusy(true);
      const res = await adminService.updateInvoice(editTarget.id, { items });
      toast.success(
        editTarget.approvalStatus === "approved"
          ? `Đã cập nhật hóa đơn #${editTarget.id}. Tổng tiền mới: ${formatCurrency(res.data.amount)}.`
          : `Đã sửa hóa đơn #${editTarget.id}. Hóa đơn chuyển về trạng thái chờ duyệt.`,
      );
      setEditTarget(null);
      setDetail(null);
      load();
    } catch (err) {
      toast.error(err.message || "Không sửa được hóa đơn.");
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove(inv) {
    try {
      setBusy(true);
      await adminService.approveInvoice(inv.id);
      toast.success(`Đã duyệt hóa đơn #${inv.id}. Bệnh nhân có thể thanh toán.`);
      setDetail(null);
      load();
    } catch (err) {
      toast.error(err.message || "Không duyệt được hóa đơn.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    if (!rejectReason.trim()) {
      toast.warning("Vui lòng nhập lý do từ chối.");
      return;
    }
    try {
      setBusy(true);
      await adminService.rejectInvoice(rejectTarget.id, rejectReason.trim());
      toast.success(`Đã từ chối hóa đơn #${rejectTarget.id}.`);
      setRejectTarget(null);
      setRejectReason("");
      setDetail(null);
      load();
    } catch (err) {
      toast.error(err.message || "Không từ chối được hóa đơn.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmPayment() {
    try {
      setBusy(true);
      await adminService.confirmPayment(confirmTarget.id);
      toast.success("Đã ghi nhận thanh toán tại quầy.");
      setConfirmTarget(null);
      setDetail(null);
      load();
    } catch (err) {
      toast.error(err.message || "Không ghi nhận được thanh toán.");
    } finally {
      setBusy(false);
    }
  }

  const totalPending = list.filter((i) => i.approvalStatus === "pending").length;
  const totalUnpaid = list.filter((i) => i.status === "unpaid").reduce((s, i) => s + i.amount, 0);
  const totalPaid = list.filter((i) => i.status === "paid").reduce((s, i) => s + i.amount, 0);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile icon={HiOutlineClock} label="Chờ duyệt" value={totalPending} />
        <StatTile icon={HiOutlineCheckCircle} label="Đã thu" value={formatCurrency(totalPaid)} />
        <StatTile icon={HiOutlineCurrencyDollar} label="Chưa thu" value={formatCurrency(totalUnpaid)} />
      </div>

      {totalPending > 0 && (
        <div className="flex items-start gap-3 rounded-card border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <HiOutlineClock aria-hidden className="mt-0.5 h-5 w-5 shrink-0" />
          <p>
            Có <strong>{totalPending}</strong> hóa đơn đang chờ duyệt. Bệnh nhân chỉ thấy và thanh toán được
            sau khi bạn duyệt.
          </p>
        </div>
      )}

      <div className="space-y-3">
        <Tabs
          tabs={INVOICE_APPROVAL_OPTIONS}
          active={approval}
          onChange={setApproval}
        />
        <Tabs
          tabs={[
            { value: "", label: "Tất cả trạng thái" },
            { value: "unpaid", label: "Chưa thanh toán" },
            { value: "paid", label: "Đã thanh toán" },
          ]}
          active={status}
          onChange={setStatus}
        />
      </div>

      {loading ? (
        <Spinner label="Đang tải danh sách hóa đơn…" />
      ) : list.length === 0 ? (
        <EmptyState title="Chưa có hóa đơn nào" />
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
                <Td className="font-semibold">{formatCurrency(inv.amount)}</Td>
                <Td><InvoiceApprovalStatusBadge status={inv.approvalStatus} /></Td>
                <Td>
                  <InvoiceStatusBadge status={inv.status} />
                  {inv.paymentMethod && (
                    <p className="mt-1 text-xs text-muted-foreground">{PAYMENT_METHOD_LABEL[inv.paymentMethod] || inv.paymentMethod}</p>
                  )}
                </Td>
                <Td>
                  <div className="flex items-center justify-end gap-1.5">
                    {inv.approvalStatus === "pending" && (
                      <>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-accent hover:bg-accent-soft"
                          onClick={() => handleApprove(inv)}
                          disabled={busy}
                          title="Duyệt hóa đơn"
                          aria-label={`Duyệt hóa đơn #${inv.id}`}
                        >
                          <HiOutlineCheckCircle />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-destructive hover:bg-destructive-soft"
                          onClick={() => { setRejectTarget(inv); setRejectReason(""); }}
                          disabled={busy}
                          title="Từ chối hóa đơn"
                          aria-label={`Từ chối hóa đơn #${inv.id}`}
                        >
                          <HiOutlineXCircle />
                        </Button>
                      </>
                    )}
                    <Button variant="ghost" size="icon" onClick={() => setDetail(inv)} title="Xem chi tiết" aria-label={`Xem hóa đơn #${inv.id}`}>
                      <HiOutlineEye />
                    </Button>
                    {inv.status === "unpaid" && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-accent hover:bg-accent-soft"
                        onClick={() => openEdit(inv)}
                        disabled={busy}
                        title="Sửa hóa đơn"
                        aria-label={`Sửa hóa đơn #${inv.id}`}
                      >
                        <HiOutlinePencil />
                      </Button>
                    )}
                    {inv.approvalStatus === "approved" && inv.status === "unpaid" && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-accent hover:bg-accent-soft"
                        onClick={() => setConfirmTarget(inv)}
                        title="Ghi nhận đã thu tiền tại quầy"
                        aria-label={`Xác nhận đã thu hóa đơn #${inv.id}`}
                      >
                        <HiOutlineCurrencyDollar />
                      </Button>
                    )}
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
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex flex-wrap items-center gap-2">
                <InvoiceApprovalStatusBadge status={detail.approvalStatus} />
                <InvoiceStatusBadge status={detail.status} />
                {detail.paymentMethod && (
                  <span className="text-sm text-muted-foreground">
                    qua {PAYMENT_METHOD_LABEL[detail.paymentMethod] || detail.paymentMethod}
                  </span>
                )}
              </span>
              {detail.approvalStatus === "pending" && (
                <span className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => { setRejectTarget(detail); setRejectReason(""); }}>
                    Từ chối
                  </Button>
                  <Button size="sm" onClick={() => handleApprove(detail)} loading={busy}>Duyệt hóa đơn</Button>
                </span>
              )}
              {detail.approvalStatus === "approved" && detail.status === "unpaid" && (
                <Button size="sm" onClick={() => setConfirmTarget(detail)}>Ghi nhận đã thu tiền</Button>
              )}
              {detail.status === "unpaid" && (
                <Button size="sm" variant="outline" onClick={() => openEdit(detail)}>
                  <HiOutlinePencil /> Sửa hóa đơn
                </Button>
              )}
            </div>
            {detail.rejectedReason && (
              <p className="rounded-tile bg-destructive-soft px-4 py-3 text-sm text-destructive">
                <strong>Lý do từ chối:</strong> {detail.rejectedReason}
              </p>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!rejectTarget} onClose={() => setRejectTarget(null)} title="Từ chối hóa đơn" subtitle={rejectTarget ? `Hóa đơn #${rejectTarget.id}` : ""}>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Bác sĩ sẽ nhận được lý do này và có thể sửa lại hóa đơn rồi gửi duyệt lần nữa.
          </p>
          <textarea
            aria-label="Lý do từ chối"
            rows={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="VD: Sai số tiền khoản mục xét nghiệm, vui lòng kiểm tra lại."
            className="w-full rounded-field border border-input bg-card px-4 py-3 text-sm focus-visible:border-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRejectTarget(null)}>Hủy</Button>
            <Button onClick={handleReject} loading={busy}>Từ chối hóa đơn</Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!editTarget}
        onClose={() => setEditTarget(null)}
        title="Sửa hóa đơn"
        subtitle={editTarget ? `Hóa đơn #${editTarget.id} · ${editTarget.patientName}` : ""}
        width="max-w-2xl"
      >
        {editTarget && (
          <div className="space-y-4">
            <p className="rounded-tile bg-tile px-4 py-3 text-sm text-muted-foreground">
              {editTarget.approvalStatus === "approved"
                ? "Hóa đơn đã được duyệt nhưng chưa thanh toán. Sau khi sửa, tổng tiền được cập nhật và hóa đơn vẫn giữ trạng thái đã duyệt."
                : "Hóa đơn đang chờ duyệt. Sau khi sửa, hóa đơn sẽ quay lại trạng thái chờ duyệt để quầy tiếp đón kiểm tra lại."}
            </p>

            <InvoiceItemsForm
              items={editItems}
              onChange={setEditItems}
              fees={fees}
              disabled={busy}
              title="Khoản mục thanh toán"
              description="Chọn nhanh từ bảng giá dịch vụ hoặc chỉnh sửa thủ công."
            />

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setEditTarget(null)} disabled={busy}>Hủy</Button>
              <Button onClick={handleSaveEdit} loading={busy}>Lưu thay đổi</Button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={!!confirmTarget}
        onClose={() => setConfirmTarget(null)}
        onConfirm={handleConfirmPayment}
        title="Ghi nhận thanh toán tại quầy"
        description={`Xác nhận đã thu ${formatCurrency(confirmTarget?.amount)} từ ${confirmTarget?.patientName}?`}
        confirmLabel="Xác nhận đã thu"
      />
    </div>
  );
}
