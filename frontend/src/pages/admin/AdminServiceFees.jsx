import { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { HiOutlinePlus, HiOutlineTrash, HiOutlineCurrencyDollar } from "react-icons/hi";
import Button from "../../components/ui/Button";
import { TableShell, Th, Td, Tr } from "../../components/ui/Table";
import { EmptyState, Spinner } from "../../components/ui/Feedback";
import ConfirmDialog from "../../components/ui/ConfirmDialog";
import { Input } from "../../components/app/Field";
import { adminService } from "../../services/adminService";
import { formatCurrency } from "../../utils/formatters";

/**
 * Quản lý bảng giá dịch vụ.
 * Bác sĩ chọn nhanh từ đây khi khai báo khoản mục hóa đơn.
 */
export default function AdminServiceFees() {
  const [loading, setLoading] = useState(true);
  const [fees, setFees] = useState([]);
  const [draft, setDraft] = useState({ name: "", price: "", category: "" });
  const [editingId, setEditingId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setLoading(true);
      const res = await adminService.getServiceFees();
      setFees(res.data);
    } catch (err) {
      toast.error(err.message || "Không tải được bảng giá dịch vụ.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  function startEdit(fee) {
    setEditingId(fee.id);
    setDraft({ name: fee.name, price: String(fee.price), category: fee.category || "" });
  }

  function cancelEdit() {
    setEditingId(null);
    setDraft({ name: "", price: "", category: "" });
  }

  async function handleSave() {
    if (!draft.name.trim()) {
      toast.warning("Vui lòng nhập tên dịch vụ.");
      return;
    }
    const price = Number(draft.price);
    if (!Number.isFinite(price) || price < 0) {
      toast.warning("Giá phải là số không âm.");
      return;
    }
    try {
      setBusy(true);
      if (editingId) {
        await adminService.updateServiceFee(editingId, {
          name: draft.name.trim(),
          price,
          category: draft.category.trim() || undefined,
        });
        toast.success("Đã cập nhật khoản mục phí.");
      } else {
        await adminService.createServiceFee({
          name: draft.name.trim(),
          price,
          category: draft.category.trim() || undefined,
        });
        toast.success("Đã thêm khoản mục phí.");
      }
      cancelEdit();
      load();
    } catch (err) {
      toast.error(err.message || "Không lưu được khoản mục phí.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    try {
      setBusy(true);
      await adminService.deleteServiceFee(deleteTarget.id);
      toast.success(`Đã xóa «${deleteTarget.name}».`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      toast.error(err.message || "Không xóa được khoản mục phí.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Form thêm / sửa */}
      <div className="rounded-card border border-border bg-card p-5 sm:p-6">
        <h2 className="text-title">{editingId ? "Sửa khoản mục phí" : "Thêm khoản mục phí"}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Bác sĩ sẽ chọn nhanh các khoản mục này khi khai báo hóa đơn.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_180px_1fr_auto]">
          <div>
            <label htmlFor="fee-name" className="mb-1.5 block text-sm font-semibold">Tên dịch vụ</label>
            <Input
              id="fee-name"
              placeholder="VD: Xét nghiệm máu tổng quát"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="fee-price" className="mb-1.5 block text-sm font-semibold">Giá (VND)</label>
            <Input
              id="fee-price"
              type="number"
              min={0}
              step={1000}
              placeholder="80000"
              value={draft.price}
              onChange={(e) => setDraft({ ...draft, price: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="fee-category" className="mb-1.5 block text-sm font-semibold">Nhóm</label>
            <Input
              id="fee-category"
              placeholder="VD: Xét nghiệm"
              value={draft.category}
              onChange={(e) => setDraft({ ...draft, category: e.target.value })}
            />
          </div>
          <div className="flex items-end gap-2">
            <Button onClick={handleSave} loading={busy}>
              <HiOutlinePlus /> {editingId ? "Lưu" : "Thêm"}
            </Button>
            {editingId && (
              <Button variant="outline" onClick={cancelEdit}>Hủy</Button>
            )}
          </div>
        </div>
      </div>

      {loading ? (
        <Spinner label="Đang tải bảng giá dịch vụ…" />
      ) : fees.length === 0 ? (
        <EmptyState title="Chưa có khoản mục phí nào" />
      ) : (
        <TableShell>
          <thead>
            <tr>
              <Th>Tên dịch vụ</Th><Th>Nhóm</Th><Th>Giá</Th><Th className="text-right">Thao tác</Th>
            </tr>
          </thead>
          <tbody>
            {fees.map((fee) => (
              <Tr key={fee.id}>
                <Td className="font-semibold">{fee.name}</Td>
                <Td className="text-muted-foreground">{fee.category || "—"}</Td>
                <Td className="font-semibold tabular-nums">{formatCurrency(Number(fee.price))}</Td>
                <Td>
                  <div className="flex items-center justify-end gap-1.5">
                    <Button variant="ghost" size="sm" onClick={() => startEdit(fee)}>Sửa</Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:bg-destructive-soft"
                      onClick={() => setDeleteTarget(fee)}
                      title="Xóa"
                      aria-label={`Xóa khoản mục phí ${fee.name}`}
                    >
                      <HiOutlineTrash />
                    </Button>
                  </div>
                </Td>
              </Tr>
            ))}
          </tbody>
        </TableShell>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Xóa khoản mục phí"
        description={`Xóa «${deleteTarget?.name}»? Hóa đơn đã tạo vẫn giữ nguyên khoản mục cũ.`}
        confirmLabel="Xóa"
      />
    </div>
  );
}
