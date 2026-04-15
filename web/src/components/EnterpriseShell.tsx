import {
  ApartmentOutlined,
  AuditOutlined,
  ClockCircleOutlined,
  DashboardOutlined,
  KeyOutlined,
  LogoutOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { Avatar, Breadcrumb, Button, Dropdown, Layout, Menu, Space, Typography } from "antd";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { Link, useLocation } from "react-router-dom";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useI18n } from "@/i18n";
import { useAuth } from "@/lib/auth";

const { Header, Sider, Content } = Layout;

export function EnterpriseShell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { t } = useI18n();
  const { user, logout } = useAuth();

  const menuItems = useMemo(
    () => [
      { key: "/", icon: <DashboardOutlined />, label: <Link to="/">{t.app.nav.status}</Link>, title: t.app.nav.status },
      { key: "/sessions", icon: <DashboardOutlined />, label: <Link to="/sessions">{t.app.nav.sessions}</Link>, title: t.app.nav.sessions },
      { key: "/logs", icon: <DashboardOutlined />, label: <Link to="/logs">{t.app.nav.logs}</Link>, title: t.app.nav.logs },
      { key: "/analytics", icon: <DashboardOutlined />, label: <Link to="/analytics">{t.app.nav.analytics}</Link>, title: t.app.nav.analytics },
      { key: "/cron", icon: <ClockCircleOutlined />, label: <Link to="/cron">{t.app.nav.cron}</Link>, title: t.app.nav.cron },
      { key: "/skills", icon: <SettingOutlined />, label: <Link to="/skills">{t.app.nav.skills}</Link>, title: t.app.nav.skills },
      { key: "/config", icon: <SettingOutlined />, label: <Link to="/config">{t.app.nav.config}</Link>, title: t.app.nav.config },
      { key: "/env", icon: <KeyOutlined />, label: <Link to="/env">{t.app.nav.keys}</Link>, title: t.app.nav.keys },
      { key: "/admin/users", icon: <TeamOutlined />, label: <Link to="/admin/users">{t.app.nav.users}</Link>, title: t.app.nav.users },
      { key: "/admin/teams", icon: <ApartmentOutlined />, label: <Link to="/admin/teams">{t.app.nav.teams}</Link>, title: t.app.nav.teams },
      { key: "/admin/roles", icon: <SafetyCertificateOutlined />, label: <Link to="/admin/roles">{t.app.nav.roles}</Link>, title: t.app.nav.roles },
      { key: "/audit", icon: <AuditOutlined />, label: <Link to="/audit">{t.app.nav.audit}</Link>, title: t.app.nav.audit },
    ],
    [t],
  );

  const current = useMemo(() => {
    const matched = menuItems.find(
      (item) => location.pathname === item.key || (item.key !== "/" && location.pathname.startsWith(item.key)),
    );
    return matched ?? menuItems[0];
  }, [location.pathname, menuItems]);

  return (
    <Layout className="min-h-screen enterprise-shell">
      <Sider width={248} className="enterprise-sider">
        <div className="enterprise-brand">
          <Typography.Title level={4} className="!mb-0 !text-white">
            Hermes Enterprise
          </Typography.Title>
          <Typography.Text className="!text-white/65">{t.app.consoleSubtitle}</Typography.Text>
        </div>
        <Menu theme="dark" mode="inline" selectedKeys={[current.key]} items={menuItems} className="enterprise-menu" />
      </Sider>
      <Layout>
        <Header className="enterprise-header">
          <div>
            <Breadcrumb items={[{ title: t.app.consoleTitle }, { title: current.title }]} />
            <Typography.Title level={4} className="!mb-0 mt-2">
              {current.title}
            </Typography.Title>
          </div>
          <Space size={16}>
            <LanguageSwitcher />
            <Dropdown
              menu={{
                items: [
                  { key: "role", label: `${t.common.role}: ${user?.role ?? "-"}`, disabled: true },
                  { type: "divider" },
                  {
                    key: "logout",
                    icon: <LogoutOutlined />,
                    label: t.app.logout,
                    onClick: () => void logout(),
                  },
                ],
              }}
              trigger={["click"]}
            >
              <Button type="text">
                <Space>
                  <Avatar>{user?.display_name?.slice(0, 1).toUpperCase() || "A"}</Avatar>
                  <span>{user?.display_name || user?.username}</span>
                </Space>
              </Button>
            </Dropdown>
          </Space>
        </Header>
        <Content className="enterprise-content">{children}</Content>
      </Layout>
    </Layout>
  );
}
