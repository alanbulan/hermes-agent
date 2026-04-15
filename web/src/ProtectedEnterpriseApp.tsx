import { Spin } from "antd";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { EnterpriseShell } from "@/components/EnterpriseShell";

const StatusPage = lazy(() => import("@/pages/StatusPage"));
const ConfigPage = lazy(() => import("@/pages/ConfigPage"));
const EnvPage = lazy(() => import("@/pages/EnvPage"));
const SessionsPage = lazy(() => import("@/pages/SessionsPage"));
const LogsPage = lazy(() => import("@/pages/LogsPage"));
const AnalyticsPage = lazy(() => import("@/pages/AnalyticsPage"));
const CronPage = lazy(() => import("@/pages/CronPage"));
const SkillsPage = lazy(() => import("@/pages/SkillsPage"));
const AdminUsersPage = lazy(() => import("@/pages/AdminUsersPage"));
const AuditPage = lazy(() => import("@/pages/AuditPage"));
const TeamsPage = lazy(() => import("@/pages/TeamsPage"));
const RolesPage = lazy(() => import("@/pages/RolesPage"));

function RouteContentSpinner() {
  return (
    <div className="min-h-[40vh] flex items-center justify-center">
      <Spin size="large" />
    </div>
  );
}

export default function ProtectedEnterpriseApp() {
  return (
    <EnterpriseShell>
      <Suspense fallback={<RouteContentSpinner />}>
        <Routes>
          <Route path="/" element={<StatusPage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/analytics" element={<AnalyticsPage />} />
          <Route path="/logs" element={<LogsPage />} />
          <Route path="/cron" element={<CronPage />} />
          <Route path="/skills" element={<SkillsPage />} />
          <Route path="/config" element={<ConfigPage />} />
          <Route path="/env" element={<EnvPage />} />
          <Route path="/admin/users" element={<AdminUsersPage />} />
          <Route path="/admin/teams" element={<TeamsPage />} />
          <Route path="/admin/roles" element={<RolesPage />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </EnterpriseShell>
  );
}
