import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Alert, Button, Card, Col, Empty, Row, Space, Spin, Statistic, Table, Tag, Typography, type TableColumnsType } from "antd";
import { BarChart3, Cpu, Hash, TrendingUp } from "lucide-react";
import { api } from "@/lib/api";
import type { AnalyticsResponse, AnalyticsDailyEntry, AnalyticsModelEntry } from "@/lib/api";
import { useI18n } from "@/i18n";

const PERIODS = [
  { label: "7d", days: 7 },
  { label: "30d", days: 30 },
  { label: "90d", days: 90 },
] as const;

const CHART_HEIGHT_PX = 240;

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function formatDate(day: string): string {
  try {
    const date = new Date(`${day}T00:00:00`);
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return day;
  }
}

function SummaryMetric({
  title,
  value,
  icon,
  subtitle,
}: {
  title: string;
  value: string | number;
  icon: ReactNode;
  subtitle?: string;
}) {
  return (
    <Card size="small">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <Typography.Text type="secondary">{title}</Typography.Text>
          <div className="mt-2 text-3xl font-semibold leading-none">{value}</div>
          {subtitle ? (
            <Typography.Text type="secondary" className="mt-2 block text-sm">
              {subtitle}
            </Typography.Text>
          ) : null}
        </div>
        <span className="rounded-xl bg-slate-100 p-3 text-slate-600">{icon}</span>
      </div>
    </Card>
  );
}

function TokenUsageChart({ daily }: { daily: AnalyticsDailyEntry[] }) {
  const { t } = useI18n();

  const maxTokens = Math.max(...daily.map((entry) => entry.input_tokens + entry.output_tokens), 1);

  return (
    <Card
      title={
        <Space size={8}>
          <BarChart3 className="h-4 w-4 text-slate-500" />
          <span>{t.analytics.dailyTokenUsage}</span>
        </Space>
      }
      extra={
        <Space size={[8, 8]} wrap>
          <Tag color="orange">{t.analytics.input}</Tag>
          <Tag color="green">{t.analytics.output}</Tag>
        </Space>
      }
    >
      <div className="overflow-x-auto pb-2">
        <div className="flex min-w-[640px] items-end gap-2" style={{ height: CHART_HEIGHT_PX }}>
          {daily.map((entry) => {
            const total = entry.input_tokens + entry.output_tokens;
            const inputHeight = Math.max(Math.round((entry.input_tokens / maxTokens) * CHART_HEIGHT_PX), total > 0 ? 6 : 0);
            const outputHeight = Math.max(Math.round((entry.output_tokens / maxTokens) * CHART_HEIGHT_PX), entry.output_tokens > 0 ? 6 : 0);

            return (
              <div key={entry.day} className="flex min-w-0 flex-1 flex-col items-center gap-3">
                <div
                  title={`${formatDate(entry.day)} · ${t.analytics.input}: ${formatTokens(entry.input_tokens)} · ${t.analytics.output}: ${formatTokens(entry.output_tokens)} · ${t.analytics.total}: ${formatTokens(total)}`}
                  className="flex w-full items-end justify-center gap-[3px] rounded-xl bg-slate-50 px-1 py-2"
                  style={{ height: CHART_HEIGHT_PX }}
                >
                  <div
                    className="w-full rounded-t-md bg-orange-300 transition-all"
                    style={{ height: inputHeight }}
                  />
                  <div
                    className="w-full rounded-t-md bg-emerald-500 transition-all"
                    style={{ height: outputHeight }}
                  />
                </div>
                <Typography.Text type="secondary" className="text-[11px]">
                  {formatDate(entry.day)}
                </Typography.Text>
              </div>
            );
          })}
        </div>
      </div>
    </Card>
  );
}

export default function AnalyticsPage() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { t } = useI18n();

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await api.getAnalytics(days);
      setData(response);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const totalApiCalls = useMemo(
    () => data?.daily.reduce((sum, entry) => sum + entry.sessions, 0) ?? 0,
    [data],
  );

  const averageSessions = useMemo(() => {
    if (!data || days === 0) return `~0${t.analytics.perDayAvg}`;
    return `~${(data.totals.total_sessions / days).toFixed(1)}${t.analytics.perDayAvg}`;
  }, [data, days, t.analytics.perDayAvg]);

  const hasUsageData = !!data && (data.daily.length > 0 || data.by_model.length > 0);

  const dailyColumns = useMemo<TableColumnsType<AnalyticsDailyEntry>>(
    () => [
      {
        title: t.analytics.date,
        dataIndex: "day",
        key: "day",
        render: (value: string) => formatDate(value),
      },
      {
        title: t.sessions.title,
        dataIndex: "sessions",
        key: "sessions",
        align: "right",
      },
      {
        title: t.analytics.input,
        dataIndex: "input_tokens",
        key: "input_tokens",
        align: "right",
        render: (value: number) => formatTokens(value),
      },
      {
        title: t.analytics.output,
        dataIndex: "output_tokens",
        key: "output_tokens",
        align: "right",
        render: (value: number) => formatTokens(value),
      },
      {
        title: t.analytics.total,
        key: "total_tokens",
        align: "right",
        render: (_, row) => formatTokens(row.input_tokens + row.output_tokens),
      },
    ],
    [t.analytics.date, t.analytics.input, t.analytics.output, t.analytics.total, t.sessions.title],
  );

  const modelColumns = useMemo<TableColumnsType<AnalyticsModelEntry>>(
    () => [
      {
        title: t.analytics.model,
        dataIndex: "model",
        key: "model",
        render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
      },
      {
        title: t.sessions.title,
        dataIndex: "sessions",
        key: "sessions",
        align: "right",
      },
      {
        title: t.analytics.input,
        dataIndex: "input_tokens",
        key: "input_tokens",
        align: "right",
        render: (value: number) => formatTokens(value),
      },
      {
        title: t.analytics.output,
        dataIndex: "output_tokens",
        key: "output_tokens",
        align: "right",
        render: (value: number) => formatTokens(value),
      },
      {
        title: t.analytics.tokens,
        key: "combined_tokens",
        align: "right",
        render: (_, row) => formatTokens(row.input_tokens + row.output_tokens),
      },
    ],
    [t.analytics.input, t.analytics.model, t.analytics.output, t.analytics.tokens, t.sessions.title],
  );

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">
              {t.app.nav.analytics}
            </Typography.Title>
            <Typography.Text type="secondary">{t.analytics.period}</Typography.Text>
            <div className="mt-3 flex flex-wrap gap-2">
              {PERIODS.map((period) => (
                <Button
                  key={period.label}
                  type={days === period.days ? "primary" : "default"}
                  onClick={() => setDays(period.days)}
                >
                  {period.label}
                </Button>
              ))}
            </div>
          </div>

          <Space wrap size={[12, 12]}>
            <Tag color="blue">{`${days}d`}</Tag>
            <Button loading={loading} onClick={() => void loadAnalytics()}>
              {t.common.refresh}
            </Button>
          </Space>
        </div>

        <Row gutter={[16, 16]} className="mt-4">
          <Col xs={24} sm={12} xl={6}>
            <SummaryMetric
              title={t.analytics.totalTokens}
              value={formatTokens((data?.totals.total_input ?? 0) + (data?.totals.total_output ?? 0))}
              subtitle={t.analytics.inOut
                .replace("{input}", formatTokens(data?.totals.total_input ?? 0))
                .replace("{output}", formatTokens(data?.totals.total_output ?? 0))}
              icon={<Hash className="h-5 w-5" />}
            />
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <SummaryMetric
              title={t.analytics.totalSessions}
              value={String(data?.totals.total_sessions ?? 0)}
              subtitle={averageSessions}
              icon={<BarChart3 className="h-5 w-5" />}
            />
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <SummaryMetric
              title={t.analytics.apiCalls}
              value={String(totalApiCalls)}
              subtitle={t.analytics.acrossModels.replace("{count}", String(data?.by_model.length ?? 0))}
              icon={<TrendingUp className="h-5 w-5" />}
            />
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small">
              <Statistic
                title={t.analytics.model}
                value={data?.by_model.length ?? 0}
                prefix={<Cpu className="h-4 w-4 text-slate-500" />}
              />
            </Card>
          </Col>
        </Row>
      </Card>

      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={
            <Button size="small" onClick={() => void loadAnalytics()}>
              {t.common.retry}
            </Button>
          }
        />
      )}

      {loading && !data ? (
        <div className="flex items-center justify-center py-24">
          <Spin size="large" />
        </div>
      ) : hasUsageData && data ? (
        <Space direction="vertical" size={16} className="w-full">
          <TokenUsageChart daily={data.daily} />

          <Row gutter={[16, 16]} align="stretch">
            <Col xs={24} xl={14}>
              <Card
                title={
                  <Space size={8}>
                    <TrendingUp className="h-4 w-4 text-slate-500" />
                    <span>{t.analytics.dailyBreakdown}</span>
                  </Space>
                }
                extra={<Tag>{data.daily.length}</Tag>}
              >
                <Table<AnalyticsDailyEntry>
                  rowKey="day"
                  dataSource={[...data.daily].reverse()}
                  columns={dailyColumns}
                  pagination={false}
                  scroll={{ x: 640 }}
                />
              </Card>
            </Col>
            <Col xs={24} xl={10}>
              <Card
                title={
                  <Space size={8}>
                    <Cpu className="h-4 w-4 text-slate-500" />
                    <span>{t.analytics.perModelBreakdown}</span>
                  </Space>
                }
                extra={<Tag>{data.by_model.length}</Tag>}
              >
                <Table<AnalyticsModelEntry>
                  rowKey="model"
                  dataSource={[...data.by_model].sort(
                    (left, right) => right.input_tokens + right.output_tokens - (left.input_tokens + left.output_tokens),
                  )}
                  columns={modelColumns}
                  pagination={false}
                  scroll={{ x: 620 }}
                />
              </Card>
            </Col>
          </Row>
        </Space>
      ) : (
        <Card>
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t.analytics.noUsageData}
          >
            <Typography.Text type="secondary">{t.analytics.startSession}</Typography.Text>
          </Empty>
        </Card>
      )}
    </Space>
  );
}
