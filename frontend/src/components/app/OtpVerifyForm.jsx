import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "react-toastify";
import Button from "../ui/Button";
import { FormRow, Input } from "../ui/Field";
import { useAuth } from "../../context/AuthContext";

const OTP_LENGTH = 6;

/**
 * Ô nhập mã OTP dùng chung cho trang đăng ký và trang đăng nhập khi tài khoản chưa xác thực.
 * Mã chỉ được gửi tới hộp thư của người đăng ký, KHÔNG hiển thị trên giao diện.
 */
export default function OtpVerifyForm({ email, onVerified, onBack, initialCooldown = 60 }) {
  const { verifyEmail, resendOtp } = useAuth();
  // Đăng ký vừa gửi mã → chờ 60s; đăng nhập gặp tài khoản chưa xác thực thì cho gửi ngay
  const [cooldown, setCooldown] = useState(initialCooldown);
  const {
    register, handleSubmit, formState: { errors, isSubmitting },
  } = useForm({ defaultValues: { code: "" } });
  const timer = useRef(null);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    timer.current = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer.current);
  }, [cooldown]);

  async function onSubmit({ code }) {
    try {
      await verifyEmail({ email, code });
      toast.success("Xác thực email thành công!");
      onVerified?.();
    } catch (err) {
      toast.error(err.message || "Mã xác thực không đúng");
    }
  }

  async function onResend() {
    try {
      const data = await resendOtp(email);
      setCooldown(60);
      toast.success(
        data?.sent === false
          ? "Chưa gửi được mail, vui lòng thử lại sau."
          : "Đã gửi lại mã xác thực, vui lòng kiểm tra hộp thư."
      );
    } catch (err) {
      toast.error(err.message || "Không gửi lại được mã");
    }
  }

  return (
    <div>
      <p className="mt-2 text-sm text-ink-faint">
        Nhập mã {OTP_LENGTH} số đã gửi tới <span className="font-semibold text-ink-soft">{email}</span>. Mã có hiệu lực 10 phút.
      </p>

      <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4">
        <FormRow label="Mã xác thực" required error={errors.code?.message}>
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={OTP_LENGTH}
            placeholder="123456"
            className="text-center text-lg tracking-[0.5em]"
            {...register("code", {
              required: "Vui lòng nhập mã",
              pattern: { value: /^\d{6}$/, message: `Mã gồm ${OTP_LENGTH} chữ số` },
            })}
          />
        </FormRow>

        <Button type="submit" className="w-full" loading={isSubmitting}>
          Xác nhận
        </Button>
      </form>

      <div className="mt-4 flex items-center justify-between text-sm">
        {onBack ? (
          <button type="button" onClick={onBack} className="text-ink-faint hover:text-ink">
            ← Quay lại
          </button>
        ) : <span />}
        <button
          type="button"
          onClick={onResend}
          disabled={cooldown > 0}
          className="font-semibold text-teal-600 hover:text-teal-700 disabled:cursor-not-allowed disabled:text-muted-foreground"
        >
          {cooldown > 0 ? `Gửi lại sau ${cooldown}s` : "Gửi lại mã"}
        </button>
      </div>
    </div>
  );
}
