import { useEffect, useMemo, useState } from "react";
import { HiOutlinePlus, HiOutlineTrash, HiOutlineSparkles } from "react-icons/hi";
import { Button } from "@/components/kit/button";
import { Card, CardHeader, Tile } from "../../components/app/Surface";
import { FormRow, Input } from "../../components/app/Field";
import { ComboboxField } from "../../components/app/ComboboxField";
import { formatCurrency } from "../../utils/formatters";

/**
 * Form khai báo các khoản mục tiền của hóa đơn.
 * Bác sĩ chọn nhanh từ bảng giá dịch vụ (service_fee) hoặc gõ tay.
 *
 * items: [{ label, amount }] — amount là số (VND).
 * onChange nhận mảng items mới.
 */
export default function InvoiceItemsForm({
  items,
  onChange,
  fees = [],
  error,
  disabled = false,
  title = "Khai báo chi phí",
  description = "Các khoản mục sẽ được gửi quầy tiếp đón duyệt trước khi bệnh nhân thanh toán.",
}) {
  const [picker, setPicker] = useState("");

  // Đồng bộ khi parent đổi items (VD: nạp lại hóa đơn bị từ chối)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ reset picker khi danh sách khoản mục thực sự đổi
  }, [items.length]);

  const feeOptions = useMemo(
    () => [
      { value: "", label: fees.length ? "Chọn dịch vụ có sẵn…" : "Chưa có bảng giá — nhập tay" },
      ...fees.map((f) => ({
        value: String(f.id),
        label: `${f.name} — ${formatCurrency(Number(f.price))}${f.category ? ` (${f.category})` : ""}`,
      })),
    ],
    [fees],
  );

  const total = items.reduce((s, it) => s + (Number(it.amount) || 0), 0);

  function update(index, patch) {
    onChange(items.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  }

  function addItem(item) {
    onChange([...items, item]);
  }

  function removeItem(index) {
    onChange(items.filter((_, i) => i !== index));
  }

  function addFee() {
    if (!picker) return;
    const fee = fees.find((f) => String(f.id) === picker);
    if (!fee) return;
    addItem({ label: fee.name, amount: Number(fee.price) });
    setPicker("");
  }

  return (
    <Card>
      <CardHeader title={title} description={description} />

      <div className="space-y-4">
        {/* Chọn nhanh từ bảng giá */}
        {fees.length > 0 && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <FormRow label="Chọn dịch vụ có sẵn" className="flex-1">
              <ComboboxField options={feeOptions} value={picker} onChange={setPicker} placeholder="Chọn dịch vụ…" />
            </FormRow>
            <Button type="button" variant="outline" onClick={addFee} disabled={!picker || disabled} className="sm:mb-0">
              <HiOutlineSparkles /> Thêm vào hóa đơn
            </Button>
          </div>
        )}

        {/* Danh sách khoản mục */}
        {items.length === 0 ? (
          <p className="rounded-tile bg-tile px-4 py-6 text-center text-sm text-muted-foreground">
            Chưa có khoản mục nào. Hãy thêm ít nhất một khoản để lập hóa đơn.
          </p>
        ) : (
          <ul className="space-y-2">
            {items.map((it, index) => (
              <li key={index}>
                <Tile className="grid grid-cols-12 items-start gap-2 p-3">
                  <div className="col-span-12 sm:col-span-6">
                    <Input
                      aria-label={`Tên khoản mục dòng ${index + 1}`}
                      placeholder="Tên khoản mục (VD: Phí khám tổng quát)"
                      value={it.label}
                      disabled={disabled}
                      onChange={(e) => update(index, { label: e.target.value })}
                    />
                  </div>
                  <div className="col-span-10 sm:col-span-5">
                    <Input
                      aria-label={`Số tiền dòng ${index + 1}`}
                      type="number"
                      min={0}
                      step={1000}
                      placeholder="Số tiền (VND)"
                      value={it.amount}
                      disabled={disabled}
                      onChange={(e) => update(index, { amount: e.target.value === "" ? "" : Number(e.target.value) })}
                    />
                  </div>
                  <div className="col-span-2 flex justify-end sm:col-span-1">
                    <Button
                      variant="ghost-danger"
                      size="icon"
                      type="button"
                      disabled={disabled}
                      onClick={() => removeItem(index)}
                      aria-label={`Xóa khoản mục dòng ${index + 1}`}
                      title="Xóa khoản mục"
                    >
                      <HiOutlineTrash />
                    </Button>
                  </div>
                </Tile>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => addItem({ label: "", amount: "" })}
          >
            <HiOutlinePlus /> Thêm khoản mục
          </Button>

          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground">Tổng cộng</span>
            <span className="text-headline tabular-nums">{formatCurrency(total)}</span>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-xs font-medium text-destructive">{error}</p>
        )}
      </div>
    </Card>
  );
}
