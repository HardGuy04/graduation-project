import { useEffect, useMemo, useState } from "react";
import { HiOutlineCurrencyDollar, HiOutlineUserGroup, HiOutlineTrendingUp } from "react-icons/hi";
import Card, { CardHeader } from "../../components/ui/Card";
import StatCard from "../../components/common/StatCard";
import TrendAreaChart from "../../components/charts/TrendAreaChart";
import SimpleBarChart from "../../components/charts/SimpleBarChart";
import { ComboboxField } from "../../components/app/ComboboxField";
import { TableShell, Th, Td, Tr } from "../../components/ui/Table";
import { Spinner, EmptyState } from "../../components/ui/Feedback";
import Avatar from "../../components/ui/Avatar";
import { CHART_SECONDARY } from "../../components/charts/theme";
import { adminService } from "../../services/adminService";
import { clinicToday, formatCurrency } from "../../utils/formatters";

function monthLabel(m) {
  const [y, mo] = m.split("-");
  return `Tháng ${mo}/${y}`;
}

function lastMonths(n) {
  const out = [];
  const [y, m] = clinicToday().split("-").map(Number);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.unshift(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

export default function AdminStatistics() {
  const [loading, setLoading] = useState(true);
  const [month, setMonth] = useState(() => lastMonths(1)[0]);
  const [appointmentsTrend, setAppointmentsTrend] = useState([]);
  const [revenueTrend, setRevenueTrend] = useState([]);
  const [byDoctor, setByDoctor] = useState([]);
  const [specialties, setSpecialties] = useState([]);

  const monthRange = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(lastDay).padStart(2, "0")}` };
  }, [month]);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      const { from, to } = monthRange;
      const [a, r, d, s] = await Promise.all([
        adminService.getStatsAppointments({ from, to, groupBy: "day" }),
        adminService.getStatsRevenue({ from, to, groupBy: "day" }),
        adminService.getStatsByDoctor({ from, to }),
        commonService.getSpecialties(),
      ]);
      if (!active) return;
      setAppointmentsTrend(a.data);
      setRevenueTrend(r.data);
      setByDoctor(d.data.map((x) => ({ name: x.doctorName.replace(/^(BS\.?\s?(CKI|CKII)?\.?)/i, "").trim(), value: x.totalAppointments })));
      setSpecialties(s.data.map((x) => ({ name: x.name, value: x.doctorCount || 1 })));
      setLoading(false);
    })();
    return () => { active = false; };
  }, [monthRange]);

  const monthOptions = useMemo(() => lastMonths(12).map((m) => ({ value: m, label: monthLabel(m) })), []);

  if (loading) return <Spinner label="Đang tổng hợp số liệu thống kê…" />;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Số liệu lượt khám, doanh thu và phân bổ bác sĩ theo tháng đã chọn
        </p>
        <ComboboxField
          className="shrink-0 sm:w-[220px]"
          aria-label="Chọn tháng"
          value={month}
          onChange={(v) => v && setMonth(v)}
          options={monthOptions}
          placeholder="Chọn tháng"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={`Số lượt khám theo ngày — ${monthLabel(month)}`} subtitle="Tổng số lịch hẹn ghi nhận" />
          <TrendAreaChart data={appointmentsTrend} dataKey="total" />
        </Card>
        <Card>
          <CardHeader title={`Doanh thu theo ngày — ${monthLabel(month)}`} subtitle="Tổng tiền đã thanh toán" />
          <TrendAreaChart data={revenueTrend} dataKey="revenue" color={CHART_SECONDARY} valueFormatter={formatCurrency} />
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader title={`Số lượt khám theo bác sĩ — ${monthLabel(month)}`} subtitle="Tổng số lịch hẹn mỗi bác sĩ đã tiếp nhận" />
          <SimpleBarChart data={byDoctor} dataKey="value" xKey="name" />
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title="Phân bổ bác sĩ theo chuyên khoa" />
          <DonutChart data={specialties} />
        </Card>
      </div>
    </div>
  );
}
