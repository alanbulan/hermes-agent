import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, Col, Empty, Row, Space, Spin, Statistic, Switch, Tag, Typography } from "antd";
import { FileText, RefreshCw, SlidersHorizontal } from "lucide-react";
import { api } from "@/lib/api";
import { useI18n } from "@/i18n";

const FILES = ["agent", "errors", "gateway"] as const;
const LEVELS = ["ALL", "DEBUG", "INFO", "WARNING", "ERROR"] as const;
const COMPONENTS = ["all", "gateway", "agent", "tools", "cli", "cron"] as const;
const LINE_COUNTS = [50, 100, 200, 500] as const;
const AUTO_REFRESH_MS = 5_000;

type LogFile = (typeof FILES)[number];
type LogLevel = (typeof LEVELS)[number];
type LogComponent = (typeof COMPONENTS)[number];
type LogLineKind = ReturnType<typeof classifyLine>;

const LINE_COLORS: Record<LogLineKind, string> = {
  error: "#ff7875",
  warning: "#fadb14",
  info: "#f5f5f5",
  debug: "#8c8c8c",
};

interface FilterOption<T extends string | number> {
  label: string;
  value: T;
}

const FILE_OPTIONS: ReadonlyArray<FilterOption<LogFile>> = FILES.map((value) => ({ label: value, value }));
const LEVEL_OPTIONS: ReadonlyArray<FilterOption<LogLevel>> = LEVELS.map((value) => ({ label: value, value }));
const COMPONENT_OPTIONS: ReadonlyArray<FilterOption<LogComponent>> = COMPONENTS.map((value) => ({ label: value, value }));
const LINE_COUNT_OPTIONS: ReadonlyArray<FilterOption<(typeof LINE_COUNTS)[number]>> = LINE_COUNTS.map((value) => ({
  label: String(value),
  value,
}));

function classifyLine(line: string): "error" | "warning" | "info" | "debug" {
  const upper = line.toUpperCase();
  if (upper.includes("ERROR") || upper.includes("CRITICAL") || upper.includes("FATAL")) return "error";
  if (upper.includes("WARNING") || upper.includes("WARN")) return "warning";
  if (upper.includes("DEBUG")) return "debug";
  return "info";
}

function formatUpdatedAt(timestamp: number | null): string {
  if (!timestamp) return "-";
  return new Date(timestamp).toLocaleString();
}

function FilterGroup<T extends string | number>({
  title,
  value,
  options,
  onChange,
}: {
  title: string;
  value: T;
  options: ReadonlyArray<FilterOption<T>>;
  onChange: (nextValue: T) => void;
}) {
  return (
    <div>
      <Typography.Text strong>{title}</Typography.Text>
      <div className="mt-3 flex flex-wrap gap-2">
        {options.map((option) => (
          <Button
            key={String(option.value)}
            type={value === option.value ? "primary" : "default"}
            size="small"
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

export default function LogsPage() {
  const [file, setFile] = useState<LogFile>("agent");
  const [level, setLevel] = useState<LogLevel>("ALL");
  const [component, setComponent] = useState<LogComponent>("all");
  const [lineCount, setLineCount] = useState<(typeof LINE_COUNTS)[number]>(100);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { t } = useI18n();

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await api.getLogs({ file, lines: lineCount, level, component });
      setLines(response.lines);
      setLastUpdatedAt(Date.now());

      window.setTimeout(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
      }, 50);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [component, file, level, lineCount]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  useEffect(() => {
    if (!autoRefresh) return undefined;

    const interval = window.setInterval(() => {
      void fetchLogs();
    }, AUTO_REFRESH_MS);

    return () => window.clearInterval(interval);
  }, [autoRefresh, fetchLogs]);

  const activeFilters = useMemo(
    () => [
      { label: t.logs.file, value: `${file}.log` },
      { label: t.logs.level, value: level },
      { label: t.logs.component, value: component },
      { label: t.logs.lines, value: String(lineCount) },
    ],
    [component, file, level, lineCount, t.logs.component, t.logs.file, t.logs.level, t.logs.lines],
  );

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">
              {t.app.nav.logs}
            </Typography.Title>
            <Typography.Text type="secondary">{`${file}.log · ${level} · ${component}`}</Typography.Text>
          </div>

          <Space wrap size={[12, 12]} align="center">
            <Space size={8}>
              <Switch checked={autoRefresh} onChange={setAutoRefresh} />
              <Typography.Text>{t.logs.autoRefresh}</Typography.Text>
            </Space>
            <Tag color={autoRefresh ? "green" : "default"}>
              {autoRefresh ? `${t.common.live} · ${AUTO_REFRESH_MS / 1000}s` : t.common.off}
            </Tag>
            <Button icon={<RefreshCw className="h-4 w-4" />} loading={loading} onClick={() => void fetchLogs()}>
              {t.common.refresh}
            </Button>
          </Space>
        </div>

        <Row gutter={[16, 16]} className="mt-4">
          <Col xs={24} sm={12} xl={6}>
            <Card size="small">
              <Statistic title={t.logs.file} value={`${file}.log`} />
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small">
              <Statistic title={t.logs.level} value={level} />
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small">
              <Statistic title={t.logs.component} value={component} />
            </Card>
          </Col>
          <Col xs={24} sm={12} xl={6}>
            <Card size="small">
              <Statistic title={t.logs.lines} value={lineCount} />
            </Card>
          </Col>
        </Row>
      </Card>

      <Row gutter={[16, 16]} align="stretch">
        <Col xs={24} xl={8}>
          <Card>
            <Space direction="vertical" size={20} className="w-full">
              <div>
                <Space size={8}>
                  <SlidersHorizontal className="h-4 w-4 text-slate-500" />
                  <Typography.Title level={5} className="!mb-0">
                    {t.logs.title}
                  </Typography.Title>
                </Space>
                <div className="mt-2">
                  <Typography.Text type="secondary">
                    {`${t.status.lastUpdate}: ${formatUpdatedAt(lastUpdatedAt)}`}
                  </Typography.Text>
                </div>
              </div>

              <FilterGroup title={t.logs.file} value={file} options={FILE_OPTIONS} onChange={setFile} />
              <FilterGroup title={t.logs.level} value={level} options={LEVEL_OPTIONS} onChange={setLevel} />
              <FilterGroup
                title={t.logs.component}
                value={component}
                options={COMPONENT_OPTIONS}
                onChange={setComponent}
              />
              <FilterGroup
                title={t.logs.lines}
                value={lineCount}
                options={LINE_COUNT_OPTIONS}
                onChange={setLineCount}
              />
            </Space>
          </Card>
        </Col>

        <Col xs={24} xl={16}>
          <Card
            title={
              <Space size={8}>
                <FileText className="h-4 w-4 text-slate-500" />
                <span>{`${file}.log`}</span>
              </Space>
            }
            extra={loading ? <Spin size="small" /> : <Tag>{`${t.status.lastUpdate}: ${formatUpdatedAt(lastUpdatedAt)}`}</Tag>}
          >
            {error && <Alert type="error" showIcon message={error} className="!mb-4" />}

            <div className="mb-4 flex flex-wrap gap-2">
              {activeFilters.map((filter) => (
                <Tag key={`${filter.label}-${filter.value}`}>{`${filter.label}: ${filter.value}`}</Tag>
              ))}
            </div>

            <div ref={scrollRef} className="max-h-[720px] min-h-[360px] overflow-auto rounded-xl bg-slate-950 py-2 shadow-inner">
              {loading && lines.length === 0 ? (
                <div className="flex min-h-[360px] items-center justify-center">
                  <Spin size="large" />
                </div>
              ) : lines.length === 0 ? (
                <div className="flex min-h-[360px] items-center justify-center">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.logs.noLogLines} />
                </div>
              ) : (
                lines.map((line, index) => {
                  const lineKind = classifyLine(line);
                  return (
                    <div
                      key={`${index}-${line.slice(0, 24)}`}
                      className="grid grid-cols-[56px_minmax(0,1fr)] gap-3 px-4 py-1 font-mono-ui text-xs leading-6 hover:bg-white/5"
                    >
                      <span className="select-none text-slate-500">
                        {String(index + 1).padStart(String(lines.length).length, "0")}
                      </span>
                      <span
                        style={{ color: LINE_COLORS[lineKind], whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                      >
                        {line || "\u00a0"}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
