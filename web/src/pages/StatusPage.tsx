import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  List,
  Progress,
  Row,
  Space,
  Spin,
  Statistic,
  Table,
  Tag,
  Typography,
  type TableColumnsType,
} from "antd";
import {
  AlertOutlined,
  ApiOutlined,
  ClockCircleOutlined,
  DatabaseOutlined,
  GatewayOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { api } from "@/lib/api";
import type { PlatformStatus, SessionInfo, StatusResponse } from "@/lib/api";
import { isoTimeAgo, timeAgo } from "@/lib/utils";

interface OverviewMetric {
  key: string;
  title: string;
  value: string | number;
  suffix?: string;
  status?: "success" | "warning" | "error" | "default";
  note: string;
}

interface HealthAlert {
  key: string;
  severity: "error" | "warning";
  message: string;
  detail?: string;
}

function formatSessionRate(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 100);
}

function formatGatewayState(status: StatusResponse): { label: string; color: string } {
  if (status.gateway_state === "startup_failed") return { label: "Startup failed", color: "red" };
  if (status.gateway_state === "starting") return { label: "Starting", color: "gold" };
  if (status.gateway_running) return { label: "Running", color: "green" };
  return { label: "Stopped", color: "default" };
}

export default function StatusPage() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (background = false) => {
    if (background) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const [statusResp, sessionsResp] = await Promise.all([
        api.getStatus(),
        api.getSessions(50),
      ]);
      setStatus(statusResp);
      setSessions(sessionsResp.sessions);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Failed to load dashboard status");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => {
      void load(true);
    }, 15000);
    return () => window.clearInterval(interval);
  }, []);

  const activeSessions = useMemo(() => sessions.filter((item) => item.is_active), [sessions]);
  const recentSessions = useMemo(() => sessions.filter((item) => !item.is_active).slice(0, 5), [sessions]);
  const platforms = useMemo(() => Object.entries(status?.gateway_platforms ?? {}), [status?.gateway_platforms]);
  const connectedPlatforms = useMemo(() => platforms.filter(([, item]) => item.state === "connected").length, [platforms]);
  const unhealthyPlatforms = useMemo(() => platforms.filter(([, item]) => item.state !== "connected"), [platforms]);
  const totalMessages = useMemo(() => sessions.reduce((sum, item) => sum + item.message_count, 0), [sessions]);
  const totalTools = useMemo(() => sessions.reduce((sum, item) => sum + item.tool_call_count, 0), [sessions]);

  const alerts = useMemo<HealthAlert[]>(() => {
    if (!status) return [];
    const nextAlerts: HealthAlert[] = [];

    if (status.gateway_state === "startup_failed") {
      nextAlerts.push({
        key: "gateway-failed",
        severity: "error",
        message: "Gateway startup failed",
        detail: status.gateway_exit_reason ?? undefined,
      });
    }

    if (!status.gateway_running) {
      nextAlerts.push({
        key: "gateway-stopped",
        severity: status.gateway_state === "starting" ? "warning" : "error",
        message: status.gateway_state === "starting" ? "Gateway is starting" : "Gateway is not running",
        detail: status.gateway_updated_at ? `Last state change ${isoTimeAgo(status.gateway_updated_at)}` : undefined,
      });
    }

    unhealthyPlatforms.forEach(([name, info]) => {
      nextAlerts.push({
        key: `platform-${name}`,
        severity: info.state === "fatal" ? "error" : "warning",
        message: `${name} platform is ${info.state}`,
        detail: info.error_message ?? (info.updated_at ? `Last update ${isoTimeAgo(info.updated_at)}` : undefined),
      });
    });

    if (activeSessions.length === 0) {
      nextAlerts.push({
        key: "no-active-sessions",
        severity: "warning",
        message: "No active sessions are running",
        detail: "Operators may want to confirm expected workload or automation activity.",
      });
    }

    return nextAlerts;
  }, [activeSessions.length, status, unhealthyPlatforms]);

  const overviewMetrics = useMemo<OverviewMetric[]>(() => {
    if (!status) return [];
    return [
      {
        key: "gateway",
        title: "Gateway state",
        value: formatGatewayState(status).label,
        status: status.gateway_running ? "success" : status.gateway_state === "starting" ? "warning" : "error",
        note: status.gateway_running && status.gateway_pid ? `PID ${status.gateway_pid}` : status.gateway_exit_reason ?? "Core control plane process status",
      },
      {
        key: "platforms",
        title: "Connected platforms",
        value: connectedPlatforms,
        suffix: `/ ${platforms.length || 0}`,
        status: unhealthyPlatforms.length === 0 ? "success" : unhealthyPlatforms.some(([, info]) => info.state === "fatal") ? "error" : "warning",
        note: platforms.length > 0 ? `${unhealthyPlatforms.length} platform(s) need attention` : "No gateway platforms configured",
      },
      {
        key: "sessions",
        title: "Active sessions",
        value: activeSessions.length,
        suffix: `/ ${sessions.length || 0}`,
        status: activeSessions.length > 0 ? "success" : "warning",
        note: `${totalMessages} total messages across the loaded session window`,
      },
      {
        key: "config",
        title: "Config drift",
        value: status.latest_config_version - status.config_version,
        status: status.latest_config_version === status.config_version ? "success" : "warning",
        note: `Running v${status.config_version} / latest v${status.latest_config_version}`,
      },
    ];
  }, [activeSessions.length, connectedPlatforms, platforms.length, sessions.length, status, totalMessages, unhealthyPlatforms]);

  const platformColumns = useMemo<TableColumnsType<[string, PlatformStatus]>>(
    () => [
      {
        title: "Platform",
        key: "name",
        render: (_, row) => <Typography.Text strong>{row[0]}</Typography.Text>,
      },
      {
        title: "State",
        key: "state",
        render: (_, row) => {
          const state = row[1].state;
          const color = state === "connected" ? "green" : state === "fatal" ? "red" : "gold";
          return <Tag color={color}>{state}</Tag>;
        },
      },
      {
        title: "Last update",
        key: "updated_at",
        render: (_, row) => row[1].updated_at ? isoTimeAgo(row[1].updated_at) : "-",
      },
      {
        title: "Details",
        key: "details",
        render: (_, row) => row[1].error_message || row[1].error_code || "Healthy",
      },
    ],
    [],
  );

  const sessionColumns = useMemo<TableColumnsType<SessionInfo>>(
    () => [
      {
        title: "Session",
        dataIndex: "title",
        key: "title",
        render: (value: string | null, row) => (
          <Space direction="vertical" size={0}>
            <Typography.Text strong>{value || "Untitled session"}</Typography.Text>
            <Typography.Text type="secondary" className="text-xs">{row.model?.split("/").pop() || "unknown model"}</Typography.Text>
          </Space>
        ),
      },
      {
        title: "Source",
        dataIndex: "source",
        key: "source",
        render: (value: string | null) => <Tag>{value || "local"}</Tag>,
      },
      {
        title: "Messages",
        dataIndex: "message_count",
        key: "message_count",
        align: "right",
      },
      {
        title: "Tools",
        dataIndex: "tool_call_count",
        key: "tool_call_count",
        align: "right",
      },
      {
        title: "Last active",
        dataIndex: "last_active",
        key: "last_active",
        render: (value: number) => timeAgo(value),
      },
    ],
    [],
  );

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Spin size="large" />
      </div>
    );
  }

  if (!status) {
    return (
      <Card>
        <Empty description={error || "No status data available"}>
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            Retry
          </Button>
        </Empty>
      </Card>
    );
  }

  const gatewayState = formatGatewayState(status);
  const activeShare = formatSessionRate(activeSessions.length, sessions.length);

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <Typography.Text type="secondary">Enterprise dashboard</Typography.Text>
            <Typography.Title level={3} className="!mb-1 !mt-2">Operations overview</Typography.Title>
            <Typography.Paragraph type="secondary" className="!mb-0 !max-w-3xl">
              Track runtime health, session load, platform connectivity, and control-plane drift from a single enterprise status surface.
            </Typography.Paragraph>
          </div>
          <Space size={12} wrap>
            <Tag color={gatewayState.color} icon={<GatewayOutlined />}>{gatewayState.label}</Tag>
            <Tag icon={<ClockCircleOutlined />}>Last refresh {refreshing ? "updating…" : status.gateway_updated_at ? isoTimeAgo(status.gateway_updated_at) : "just now"}</Tag>
            <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void load(true)}>Refresh</Button>
          </Space>
        </div>
      </Card>

      {alerts.length > 0 ? (
        <Alert
          type={alerts.some((item) => item.severity === "error") ? "error" : "warning"}
          showIcon
          icon={<AlertOutlined />}
          message="Attention required"
          description={
            <List
              size="small"
              dataSource={alerts}
              renderItem={(item) => (
                <List.Item className="!px-0">
                  <Space direction="vertical" size={0}>
                    <Typography.Text strong>{item.message}</Typography.Text>
                    {item.detail ? <Typography.Text type="secondary">{item.detail}</Typography.Text> : null}
                  </Space>
                </List.Item>
              )}
            />
          }
        />
      ) : null}

      <Row gutter={[16, 16]}>
        {overviewMetrics.map((metric) => (
          <Col xs={24} sm={12} xl={6} key={metric.key}>
            <Card className="h-full">
              <Statistic title={metric.title} value={metric.value} suffix={metric.suffix} />
              <Tag color={metric.status === "success" ? "green" : metric.status === "error" ? "red" : metric.status === "warning" ? "gold" : "default"} className="mt-3">
                {metric.note}
              </Tag>
            </Card>
          </Col>
        ))}
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={16}>
          <Card
            title={
              <Space size={8}>
                <ApiOutlined />
                <span>Platform connectivity</span>
              </Space>
            }
            extra={<Typography.Text type="secondary">{connectedPlatforms}/{platforms.length || 0} healthy</Typography.Text>}
          >
            {platforms.length > 0 ? (
              <Table
                rowKey={(row) => row[0]}
                columns={platformColumns}
                dataSource={platforms}
                pagination={false}
                size="small"
              />
            ) : (
              <Empty description="No connected platforms reported by the gateway" />
            )}
          </Card>
        </Col>

        <Col xs={24} xl={8}>
          <Card
            title={
              <Space size={8}>
                <ThunderboltOutlined />
                <span>Workload snapshot</span>
              </Space>
            }
          >
            <Space direction="vertical" size={20} className="w-full">
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <Typography.Text>Active share</Typography.Text>
                  <Typography.Text strong>{activeShare}%</Typography.Text>
                </div>
                <Progress percent={activeShare} status={activeShare > 0 ? "active" : "normal"} />
              </div>
              <Row gutter={[12, 12]}>
                <Col span={12}>
                  <Card size="small">
                    <Statistic title="Messages" value={totalMessages} prefix={<DatabaseOutlined />} />
                  </Card>
                </Col>
                <Col span={12}>
                  <Card size="small">
                    <Statistic title="Tool calls" value={totalTools} prefix={<SafetyCertificateOutlined />} />
                  </Card>
                </Col>
              </Row>
              <DescriptionsBlock status={status} />
            </Space>
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={14}>
          <Card
            title={
              <Space size={8}>
                <GatewayOutlined />
                <span>Active sessions</span>
              </Space>
            }
            extra={<Typography.Text type="secondary">{activeSessions.length} live</Typography.Text>}
          >
            {activeSessions.length > 0 ? (
              <Table<SessionInfo>
                rowKey="id"
                columns={sessionColumns}
                dataSource={activeSessions}
                pagination={false}
                size="small"
              />
            ) : (
              <Empty description="No active sessions in the latest dashboard window" />
            )}
          </Card>
        </Col>

        <Col xs={24} xl={10}>
          <Card
            title={
              <Space size={8}>
                <ClockCircleOutlined />
                <span>Recently completed</span>
              </Space>
            }
          >
            {recentSessions.length > 0 ? (
              <List
                dataSource={recentSessions}
                renderItem={(item) => (
                  <List.Item>
                    <Space direction="vertical" size={0} className="w-full">
                      <div className="flex items-center justify-between gap-3">
                        <Typography.Text strong>{item.title || "Untitled session"}</Typography.Text>
                        <Tag>{item.source || "local"}</Tag>
                      </div>
                      <Typography.Text type="secondary">
                        {(item.model || "unknown").split("/").pop()} · {item.message_count} messages · {timeAgo(item.last_active)}
                      </Typography.Text>
                      {item.preview ? <Typography.Paragraph className="!mb-0 !mt-1" ellipsis={{ rows: 2 }}>{item.preview}</Typography.Paragraph> : null}
                    </Space>
                  </List.Item>
                )}
              />
            ) : (
              <Empty description="No recent completed sessions in the current window" />
            )}
          </Card>
        </Col>
      </Row>
    </Space>
  );
}

function DescriptionsBlock({ status }: { status: StatusResponse }) {
  return (
    <div className="enterprise-status-details">
      <div>
        <Typography.Text type="secondary">Release</Typography.Text>
        <Typography.Paragraph className="!mb-0">v{status.version} · {status.release_date}</Typography.Paragraph>
      </div>
      <div>
        <Typography.Text type="secondary">Config path</Typography.Text>
        <Typography.Paragraph className="!mb-0 enterprise-code-path">{status.config_path}</Typography.Paragraph>
      </div>
      <div>
        <Typography.Text type="secondary">Env path</Typography.Text>
        <Typography.Paragraph className="!mb-0 enterprise-code-path">{status.env_path}</Typography.Paragraph>
      </div>
      <div>
        <Typography.Text type="secondary">Hermes home</Typography.Text>
        <Typography.Paragraph className="!mb-0 enterprise-code-path">{status.hermes_home}</Typography.Paragraph>
      </div>
    </div>
  );
}
