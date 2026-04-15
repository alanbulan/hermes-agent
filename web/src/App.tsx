import { ConfigProvider, App as AntApp, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import enUS from "antd/locale/en_US";
import { lazy, Suspense } from "react";
import { useI18n } from "@/i18n";
import { useAuth } from "@/lib/auth";

const LoginPage = lazy(() => import("@/pages/LoginPage"));
const SetupPage = lazy(() => import("@/pages/SetupPage"));
const ProtectedEnterpriseApp = lazy(() => import("@/ProtectedEnterpriseApp"));

function FullscreenSpinner() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--color-app-bg)]">
      <Spin size="large" />
    </div>
  );
}


export default function App() {
  const { locale } = useI18n();
  const { authenticated, loading, bootstrap, bootstrapLoading } = useAuth();

  if (loading || bootstrapLoading) {
    return <FullscreenSpinner />;
  }

  const setupRequired = !!bootstrap && (bootstrap.setup_required ?? !bootstrap.has_admin);

  return (
    <ConfigProvider
      locale={locale === "zh" ? zhCN : enUS}
      theme={{
        token: {
          colorPrimary: "#1677ff",
          borderRadius: 10,
          colorBgLayout: "#f5f7fb",
          colorBgContainer: "#ffffff",
          colorText: "#1f2937",
        },
      }}
    >
      <AntApp>
        <Suspense fallback={<FullscreenSpinner />}>
          {setupRequired ? <SetupPage /> : authenticated ? <ProtectedEnterpriseApp /> : <LoginPage />}
        </Suspense>
      </AntApp>
    </ConfigProvider>
  );
}
