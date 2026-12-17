import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { toast } from "react-toastify";
import { HiOutlineMail, HiOutlineLockClosed, HiOutlineEye, HiOutlineEyeOff } from "react-icons/hi";
import Button from "../../components/ui/Button";
import { FormRow, Input } from "../../components/ui/Field";
import { useAuth } from "../../context/AuthContext";
import OtpVerifyForm from "../../components/app/OtpVerifyForm";
export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [showPassword, setShowPassword] = useState(false);
  // Tài khoản tồn tại nhưng chưa xác thực email → hiện form nhập OTP ngay tại đây
  const [unverifiedEmail, setUnverifiedEmail] = useState("");
  const {
    register, handleSubmit, formState: { errors, isSubmitting },
  } = useForm({ defaultValues: { email: "", password: "" } });

  async function onSubmit(values) {
    try {
      const user = await login(values.email, values.password);
      toast.success(`Chào mừng trở lại, ${user.fullName}!`);
      const from = location.state?.from?.pathname;
      navigate(from && from !== "/login" ? from : `/${user.role}`, { replace: true });
    } catch (err) {
      if (err.code === "EMAIL_NOT_VERIFIED") {
        setUnverifiedEmail(values.email);
        return;
      }
      toast.error(err.message || "Đăng nhập thất bại");
    }
  }

  if (unverifiedEmail) {
    return (
      <div className="animate-fade-in">
        <h1 className="font-display text-3xl font-extrabold text-ink">Xác thực email</h1>
        <OtpVerifyForm
          email={unverifiedEmail}
          initialCooldown={0}
          onVerified={() => setUnverifiedEmail("")}
          onBack={() => setUnverifiedEmail("")}
        />
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      <h1 className="font-display text-3xl font-extrabold text-ink">Đăng nhập</h1>
      <p className="mt-2 text-sm text-ink-faint">
        Truy cập không gian làm việc của bạn tại MediCare Hub.
      </p>

      <form onSubmit={handleSubmit(onSubmit)} className="mt-8 space-y-4">
        <FormRow label="Email" required error={errors.email?.message}>
          <div className="relative">
            <HiOutlineMail aria-hidden className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="email"
              placeholder="ban@email.com"
              className="pl-10"
              {...register("email", { required: "Vui lòng nhập email" })}
            />
          </div>
        </FormRow>

        <FormRow label="Mật khẩu" required error={errors.password?.message}>
          <div className="relative">
            <HiOutlineLockClosed aria-hidden className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type={showPassword ? "text" : "password"}
              placeholder="••••••••"
              className="pl-10 pr-12"
              {...register("password", { required: "Vui lòng nhập mật khẩu" })}
            />
            {/* Nút chỉ có icon: cần tên truy cập + vùng bấm tối thiểu 44px */}
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
              aria-pressed={showPassword}
              className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-tile hover:text-ink-soft"
            >
              {showPassword ? <HiOutlineEyeOff aria-hidden className="h-4 w-4" /> : <HiOutlineEye aria-hidden className="h-4 w-4" />}
            </button>
          </div>
        </FormRow>

        <Button type="submit" className="w-full mt-2" loading={isSubmitting}>
          Đăng nhập
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-ink-faint">
        Chưa có tài khoản?{" "}
        <Link to="/register" className="font-semibold text-teal-600 hover:text-teal-700">
          Đăng ký bệnh nhân mới
        </Link>
      </p>
    </div>
  );
}
