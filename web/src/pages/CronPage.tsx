import {
  ClockCircleOutlined,
  DeleteOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  Row,
  Select,
  Space,
  message,
  Statistic,
  Table,
  Tag,
  Typography,
} from "antd";
import { useCallback, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { TableProps } from "antd";
import { api, type CronJob } from "@/lib/api";
import { useI18n } from "@/i18n";

interface CreateCronValues {
  name?: string;
  prompt: string;
  schedule: string;
  deliver: string;
}

type PendingAction = "pause" | "resume" | "trigger" | "delete";

const ACTIVE_STATES = new Set(["enabled", "scheduled"]);

function formatTime(iso?: string | null): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleString();
}

function getStateColor(state: string): string {
  if (ACTIVE_STATES.has(state)) return "green";
  if (state === "paused") return "gold";
  if (state === "error" || state === "completed") return "red";
  return "default";
}

function getJobLabel(job: CronJob): string {
  if (job.name?.trim()) return job.name.trim();
  if (job.prompt.length <= 60) return job.prompt;
  return `${job.prompt.slice(0, 60)}...`;
}

export default function CronPage() {
  const [form] = Form.useForm<CreateCronValues>();
  const { t } = useI18n();
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [pendingAction, setPendingAction] = useState<{
    jobId: string;
    action: PendingAction;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(
    async (background = false) => {
      if (background) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }

      setError(null);

      try {
        const nextJobs = await api.getCronJobs();
        setJobs(nextJobs);
      } catch (err) {
        const nextError = String(err);
        setError(nextError);
        if (background) {
          message.error(nextError);
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [message],
  );

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const deliveryOptions = useMemo(
    () => [
      { label: t.cron.delivery.local, value: "local" },
      { label: t.cron.delivery.telegram, value: "telegram" },
      { label: t.cron.delivery.discord, value: "discord" },
      { label: t.cron.delivery.slack, value: "slack" },
      { label: t.cron.delivery.email, value: "email" },
    ],
    [t],
  );

  const metrics = useMemo(
    () => ({
      total: jobs.length,
      active: jobs.filter((job) => ACTIVE_STATES.has(job.state)).length,
      paused: jobs.filter((job) => job.state === "paused").length,
      failing: jobs.filter((job) => job.state === "error" || !!job.last_error).length,
    }),
    [jobs],
  );

  const runJobAction = useCallback(
    async (job: CronJob, action: PendingAction, request: () => Promise<unknown>, successMessage: string) => {
      setPendingAction({ jobId: job.id, action });
      try {
        await request();
        message.success(successMessage);
        await loadJobs(true);
      } catch (err) {
        message.error(`${t.status.error}: ${err}`);
      } finally {
        setPendingAction((current) =>
          current?.jobId === job.id && current.action === action ? null : current,
        );
      }
    },
    [loadJobs, message, t.status.error],
  );

  const handleCreate = async (values: CreateCronValues) => {
    setCreating(true);
    try {
      await api.createCronJob({
        prompt: values.prompt.trim(),
        schedule: values.schedule.trim(),
        name: values.name?.trim() || undefined,
        deliver: values.deliver,
      });
      message.success(`${t.common.create} ✓`);
      form.resetFields();
      form.setFieldValue("deliver", "local");
      await loadJobs(true);
    } catch (err) {
      message.error(`${t.config.failedToSave}: ${err}`);
    } finally {
      setCreating(false);
    }
  };

  const columns: TableProps<CronJob>["columns"] = [
    {
      title: t.cron.nameOptional,
      key: "job",
      render: (_: unknown, job: CronJob) =>(
        <div className="min-w-[260px]">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <Typography.Text strong ellipsis className="max-w-[320px]">
              {getJobLabel(job)}
            </Typography.Text>
            <Tag color={getStateColor(job.state)}>{job.state}</Tag>
            {(job.deliver ?? "local") !== "local" && <Tag>{job.deliver}</Tag>}
          </div>
          <Typography.Paragraph className="!mb-0 text-sm" type="secondary" ellipsis={{ rows: 2 }}>
            {job.prompt}
          </Typography.Paragraph>
          {job.last_error && (
            <Typography.Text type="danger" className="mt-2 block text-xs">
              {job.last_error}
            </Typography.Text>
          )}
        </div>
      ),
    },
    {
      title: t.cron.schedule,
      key: "schedule",
      width: 220,
      render: (_: unknown, job: CronJob) =>(
        <Space direction="vertical" size={2}>
          <Typography.Text code>{job.schedule_display || job.schedule?.display || "-"}</Typography.Text>
          {job.schedule?.expr && job.schedule.expr !== job.schedule_display && (
            <Typography.Text type="secondary" className="text-xs">
              {job.schedule.expr}
            </Typography.Text>
          )}
        </Space>
      ),
    },
    {
      title: t.cron.deliverTo,
      key: "deliver",
      width: 140,
      render: (_: unknown, job: CronJob) => <Tag>{job.deliver ?? "local"}</Tag>,
    },
    {
      title: t.cron.last,
      key: "last",
      width: 180,
      render: (_: unknown, job: CronJob) => formatTime(job.last_run_at),
    },
    {
      title: t.cron.next,
      key: "next",
      width: 180,
      render: (_: unknown, job: CronJob) => formatTime(job.next_run_at),
    },
    {
      title: t.common.actions,
      key: "actions",
      width: 180,
      align: "right",
      render: (_: unknown, job: CronJob) => {
        const pauseAction = job.state === "paused" ? "resume" : "pause";
        const pauseLabel = job.state === "paused" ? t.cron.resume : t.cron.pause;

        return (
          <Space size="small" onClick={(event: ReactMouseEvent<HTMLElement>) => event.stopPropagation()}>
            <Button
              type="text"
              icon={job.state === "paused" ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
              loading={pendingAction?.jobId === job.id && pendingAction?.action === pauseAction}
              onClick={() =>
                void runJobAction(
                  job,
                  pauseAction,
                  () => (job.state === "paused" ? api.resumeCronJob(job.id) : api.pauseCronJob(job.id)),
                  `${pauseLabel}: "${getJobLabel(job)}"`,
                )
              }
              aria-label={pauseLabel}
              title={pauseLabel}
            />
            <Button
              type="text"
              icon={<ThunderboltOutlined />}
              loading={pendingAction?.jobId === job.id && pendingAction?.action === "trigger"}
              onClick={() =>
                void runJobAction(
                  job,
                  "trigger",
                  () => api.triggerCronJob(job.id),
                  `${t.cron.triggerNow}: "${getJobLabel(job)}"`,
                )
              }
              aria-label={t.cron.triggerNow}
              title={t.cron.triggerNow}
            />
            <Button
              type="text"
              danger
              icon={<DeleteOutlined />}
              loading={pendingAction?.jobId === job.id && pendingAction?.action === "delete"}
              onClick={() =>
                void runJobAction(
                  job,
                  "delete",
                  () => api.deleteCronJob(job.id),
                  `${t.common.delete}: "${getJobLabel(job)}"`,
                )
              }
              aria-label={t.common.delete}
              title={t.common.delete}
            />
          </Space>
        );
      },
    },
  ];

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">
              {t.app.nav.cron}
            </Typography.Title>
            <Typography.Text type="secondary">{t.cron.description}</Typography.Text>
          </div>

          <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void loadJobs(true)}>
            {t.common.refresh}
          </Button>
        </div>

        <Row gutter={[16, 16]} className="mt-4">
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.cron.scheduledJobs} value={metrics.total} prefix={<ClockCircleOutlined />} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.cron.activeJobs} value={metrics.active} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.cron.pausedJobs} value={metrics.paused} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.cron.needsAttention} value={metrics.failing} />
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
            <Button size="small" onClick={() => void loadJobs()}>
              {t.common.retry}
            </Button>
          }
        />
      )}

      <Row gutter={[16, 16]} align="stretch">
        <Col xs={24} xl={9}>
          <Card
            title={
              <Space>
                <PlusOutlined />
                {t.cron.newJob}
              </Space>
            }
          >
            <Form<CreateCronValues>
              form={form}
              layout="vertical"
              initialValues={{ deliver: "local" }}
              onFinish={(values: CreateCronValues) => {
                void handleCreate(values);
              }}
            >
              <Form.Item name="name" label={t.cron.nameOptional}>
                <Input placeholder={t.cron.namePlaceholder} />
              </Form.Item>

              <Form.Item
                name="prompt"
                label={t.cron.prompt}
                rules={[{ required: true, message: t.cron.prompt }]}
              >
                <Input.TextArea autoSize={{ minRows: 5, maxRows: 10 }} placeholder={t.cron.promptPlaceholder} />
              </Form.Item>

              <Row gutter={[16, 0]}>
                <Col xs={24} lg={12}>
                  <Form.Item
                    name="schedule"
                    label={t.cron.schedule}
                    rules={[{ required: true, message: t.cron.schedule }]}
                  >
                    <Input placeholder={t.cron.schedulePlaceholder} />
                  </Form.Item>
                </Col>
                <Col xs={24} lg={12}>
                  <Form.Item name="deliver" label={t.cron.deliverTo}>
                    <Select options={deliveryOptions} />
                  </Form.Item>
                </Col>
              </Row>

              <Button type="primary" htmlType="submit" icon={<PlusOutlined />} loading={creating}>
                {creating ? t.common.creating : t.common.create}
              </Button>
            </Form>
          </Card>
        </Col>

        <Col xs={24} xl={15}>
          <Card
            title={
              <Space>
                <ClockCircleOutlined />
                {t.cron.scheduledJobs}
              </Space>
            }
            extra={<Tag>{jobs.length}</Tag>}
          >
            <Table
              rowKey="id"
              loading={loading || refreshing}
              dataSource={jobs}
              columns={columns}
              scroll={{ x: 1080 }}
              pagination={{ pageSize: 8, showSizeChanger: false }}
              locale={{
                emptyText: (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.cron.noJobs} />
                ),
              }}
            />
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
