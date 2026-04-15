import {
  DeleteOutlined,
  EditOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  KeyOutlined,
  LinkOutlined,
  PlusOutlined,
  SaveOutlined,
  SettingOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import { Alert, Button, Card, Col, Descriptions, Drawer, Empty, Input, Row, Segmented, Space, Spin, Table, Tag, Tooltip, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import { MessageSquare, Zap } from "lucide-react";
import { api } from "@/lib/api";
import type { EnvVarInfo } from "@/lib/api";
import { useToast } from "@/hooks/useToast";
import { Toast } from "@/components/Toast";
import { OAuthProvidersCard } from "@/components/OAuthProvidersCard";
import { useI18n } from "@/i18n";

const PROVIDER_GROUPS: { prefix: string; name: string; priority: number }[] = [
  { prefix: "NOUS_", name: "Nous Portal", priority: 0 },
  { prefix: "ANTHROPIC_", name: "Anthropic", priority: 1 },
  { prefix: "DASHSCOPE_", name: "DashScope (Qwen)", priority: 2 },
  { prefix: "HERMES_QWEN_", name: "DashScope (Qwen)", priority: 2 },
  { prefix: "DEEPSEEK_", name: "DeepSeek", priority: 3 },
  { prefix: "GOOGLE_", name: "Gemini", priority: 4 },
  { prefix: "GEMINI_", name: "Gemini", priority: 4 },
  { prefix: "GLM_", name: "GLM / Z.AI", priority: 5 },
  { prefix: "ZAI_", name: "GLM / Z.AI", priority: 5 },
  { prefix: "Z_AI_", name: "GLM / Z.AI", priority: 5 },
  { prefix: "HF_", name: "Hugging Face", priority: 6 },
  { prefix: "KIMI_", name: "Kimi / Moonshot", priority: 7 },
  { prefix: "MINIMAX_", name: "MiniMax", priority: 8 },
  { prefix: "MINIMAX_CN_", name: "MiniMax (China)", priority: 9 },
  { prefix: "OPENCODE_GO_", name: "OpenCode Go", priority: 10 },
  { prefix: "OPENCODE_ZEN_", name: "OpenCode Zen", priority: 11 },
  { prefix: "OPENROUTER_", name: "OpenRouter", priority: 12 },
  { prefix: "XIAOMI_", name: "Xiaomi MiMo", priority: 13 },
];

interface ProviderGroup {
  name: string;
  priority: number;
  entries: [string, EnvVarInfo][];
  hasAnySet: boolean;
}

function getProviderGroup(key: string): string {
  for (const group of PROVIDER_GROUPS) {
    if (key.startsWith(group.prefix)) return group.name;
  }
  return "Other";
}

function getProviderPriority(groupName: string): number {
  const match = PROVIDER_GROUPS.find((group) => group.name === groupName);
  return match?.priority ?? 99;
}

export default function EnvPage() {
  const [vars, setVars] = useState<Record<string, EnvVarInfo> | null>(null);
  const [loading, setLoading] = useState(true);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(true);
  const { toast, showToast } = useToast();
  const { t } = useI18n();

  useEffect(() => {
    setLoading(true);
    api
      .getEnvVars()
      .then(setVars)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (key: string) => {
    const value = edits[key];
    if (!value) return;

    setSavingKey(key);
    try {
      await api.setEnvVar(key, value);
      setVars((prev) =>
        prev
          ? {
              ...prev,
              [key]: {
                ...prev[key],
                is_set: true,
                redacted_value: `${value.slice(0, 4)}...${value.slice(-4)}`,
              },
            }
          : prev,
      );
      setEdits((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      showToast(`${key} ${t.common.save.toLowerCase()}d`, "success");
    } catch (err) {
      showToast(`${t.config.failedToSave} ${key}: ${err}`, "error");
    } finally {
      setSavingKey(null);
    }
  };

  const handleClear = async (key: string) => {
    setSavingKey(key);
    try {
      await api.deleteEnvVar(key);
      setVars((prev) =>
        prev
          ? {
              ...prev,
              [key]: { ...prev[key], is_set: false, redacted_value: null },
            }
          : prev,
      );
      setEdits((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      showToast(`${key} ${t.common.removed}`, "success");
      setSelectedKey((current) => (current === key ? null : current));
    } catch (err) {
      showToast(`${t.common.failedToRemove} ${key}: ${err}`, "error");
    } finally {
      setSavingKey(null);
    }
  };

  const handleReveal = async (key: string) => {
    if (revealed[key]) {
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      return;
    }

    try {
      const response = await api.revealEnvVar(key);
      setRevealed((prev) => ({ ...prev, [key]: response.value }));
    } catch {
      showToast(`${t.common.failedToReveal} ${key}`, "error");
    }
  };

  const cancelEdit = (key: string) => {
    setEdits((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const providerGroups = useMemo(() => {
    if (!vars) return [] as ProviderGroup[];

    const providerEntries = Object.entries(vars).filter(
      ([, info]) => info.category === "provider" && (showAdvanced || !info.advanced),
    );

    const groupMap = new Map<string, [string, EnvVarInfo][]>();
    for (const entry of providerEntries) {
      const groupName = getProviderGroup(entry[0]);
      if (!groupMap.has(groupName)) {
        groupMap.set(groupName, []);
      }
      groupMap.get(groupName)?.push(entry);
    }

    return Array.from(groupMap.entries())
      .map(([name, entries]) => ({
        name,
        priority: getProviderPriority(name),
        entries,
        hasAnySet: entries.some(([, info]) => info.is_set),
      }))
      .sort((a, b) => a.priority - b.priority);
  }, [showAdvanced, vars]);

  const nonProviderGroups = useMemo(() => {
    if (!vars) return [] as Array<{ category: string; label: string; entries: [string, EnvVarInfo][] }>;

    const categoryLabels: Record<string, string> = {
      tool: t.app.nav.keys,
      messaging: t.common.messaging,
      setting: t.app.nav.config,
    };

    return ["tool", "messaging", "setting"]
      .map((category) => ({
        category,
        label: categoryLabels[category] ?? category,
        entries: Object.entries(vars).filter(
          ([, info]) => info.category === category && (showAdvanced || !info.advanced),
        ),
      }))
      .filter((group) => group.entries.length > 0);
  }, [showAdvanced, t.app.nav.config, t.app.nav.keys, t.common.messaging, vars]);

  const providerRows = useMemo(
    () => providerGroups.map((group) => ({
      key: group.name,
      name: group.name,
      configured: group.entries.filter(([, info]) => info.is_set).length,
      total: group.entries.length,
      status: group.hasAnySet,
      entries: group.entries,
    })),
    [providerGroups],
  );

  const envRows = useMemo(() => {
    if (!vars) return [] as Array<{ key: string; info: EnvVarInfo; category: string; provider: string }>;
    return Object.entries(vars)
      .filter(([, info]) => showAdvanced || !info.advanced)
      .map(([key, info]) => ({
        key,
        info,
        category: info.category,
        provider: info.category === "provider" ? getProviderGroup(key) : info.category,
      }));
  }, [showAdvanced, vars]);

  const selectedVar = selectedKey && vars ? vars[selectedKey] : null;
  const totalProviders = providerGroups.length;
  const configuredProviders = providerGroups.filter((group) => group.hasAnySet).length;
  const configuredKeys = envRows.filter((row) => row.info.is_set).length;

  const categoryStats = [
    {
      title: t.env.llmProviders,
      value: configuredProviders,
      suffix: `/ ${totalProviders}`,
      icon: <Zap className="h-5 w-5 text-blue-500" />,
    },
    {
      title: t.common.configured,
      value: configuredKeys,
      suffix: `/ ${envRows.length}`,
      icon: <KeyOutlined className="text-emerald-600" />,
    },
    {
      title: t.oauth.providerLogins,
      value: nonProviderGroups.length,
      icon: <ToolOutlined className="text-violet-600" />,
    },
  ];

  if (loading || !vars) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Toast toast={toast} />

      <Card>
        <div className="flex flex-col gap-6 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">
              {t.app.nav.keys}
            </Typography.Title>
            <Typography.Text type="secondary">
              {t.env.description} <code>~/.hermes/.env</code>
            </Typography.Text>
            <div className="mt-2">
              <Typography.Text type="secondary">{t.env.changesNote}</Typography.Text>
            </div>
          </div>

          <Segmented
            value={showAdvanced ? "all" : "standard"}
            onChange={(value) => setShowAdvanced(value === "all")}
            options={[
              { label: t.env.showAdvanced, value: "all" },
              { label: t.env.hideAdvanced, value: "standard" },
            ]}
          />
        </div>

        <Row gutter={[16, 16]} className="mt-4">
          {categoryStats.map((stat) => (
            <Col xs={24} md={8} key={stat.title}>
              <Card size="small">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Typography.Text type="secondary">{stat.title}</Typography.Text>
                    <div className="mt-1 text-2xl font-semibold">
                      {stat.value}
                      {stat.suffix ? <span className="ml-1 text-sm font-normal text-slate-500">{stat.suffix}</span> : null}
                    </div>
                  </div>
                  {stat.icon}
                </div>
              </Card>
            </Col>
          ))}
        </Row>
      </Card>

      <OAuthProvidersCard
        onError={(message) => showToast(message, "error")}
        onSuccess={(message) => showToast(message, "success")}
      />

      <Row gutter={[16, 16]} align="stretch">
        <Col xs={24} xl={10}>
          <Card
            title={t.env.llmProviders}
            extra={<Tag>{t.env.providersConfigured.replace("{configured}", String(configuredProviders)).replace("{total}", String(totalProviders))}</Tag>}
          >
            <Table
              rowKey="name"
              dataSource={providerRows}
              pagination={false}
              scroll={{ x: 520 }}
              locale={{
                emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.common.noResults} />,
              }}
              expandable={{
                expandedRowRender: (record) => (
                  <div className="grid gap-3">
                    {record.entries.map(([key, info]) => (
                      <Card key={key} size="small">
                        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                          <div className="min-w-0 flex-1">
                            <div className="mb-1 flex flex-wrap items-center gap-2">
                              <Typography.Text code>{key}</Typography.Text>
                              <Tag color={info.is_set ? "green" : "default"}>{info.is_set ? t.common.set : t.env.notSet}</Tag>
                            </div>
                            <Typography.Text type="secondary" className="block text-sm">
                              {info.description}
                            </Typography.Text>
                            {info.tools.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-2">
                                {info.tools.map((tool) => (
                                  <Tag key={tool}>{tool}</Tag>
                                ))}
                              </div>
                            )}
                          </div>
                          <Space wrap>
                            {info.url && (
                              <Tooltip title={t.env.getKey}>
                                <a href={info.url} target="_blank" rel="noreferrer">
                                  <Button icon={<LinkOutlined />} />
                                </a>
                              </Tooltip>
                            )}
                            <Button icon={<EditOutlined />} onClick={() => {
                              setSelectedKey(key);
                              setEdits((prev) => ({ ...prev, [key]: prev[key] ?? "" }));
                            }}>
                              {info.is_set ? t.common.replace : t.common.set}
                            </Button>
                            {info.is_set && (
                              <Button icon={revealed[key] ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={() => void handleReveal(key)}>
                                {revealed[key] ? t.env.hideValue : t.env.showValue}
                              </Button>
                            )}
                          </Space>
                        </div>
                      </Card>
                    ))}
                  </div>
                ),
              }}
              columns={[
                {
                  title: t.env.llmProviders,
                  dataIndex: "name",
                  render: (value: string) => <Typography.Text strong>{value === "Other" ? t.common.other : value}</Typography.Text>,
                },
                {
                  title: t.common.configured,
                  key: "configured",
                  render: (_, record) => `${record.configured} / ${record.total}`,
                },
                {
                  title: t.sessions.status,
                  dataIndex: "status",
                  width: 120,
                  render: (value: boolean) => <Tag color={value ? "green" : "default"}>{value ? t.common.active : t.common.inactive}</Tag>,
                },
              ]}
            />
          </Card>
        </Col>

        <Col xs={24} xl={14}>
          <Card title={t.app.nav.keys}>
            <Table
              rowKey="key"
              dataSource={envRows}
              scroll={{ x: 920 }}
              pagination={{ pageSize: 12 }}
              onRow={(record) => ({
                onClick: () => setSelectedKey(record.key),
                style: { cursor: "pointer" },
              })}
              columns={[
                {
                  title: "Key",
                  dataIndex: "key",
                  render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
                },
                {
                  title: t.app.nav.config,
                  key: "meta",
                  render: (_, record) => (
                    <div>
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <Tag icon={record.category === "provider" ? <KeyOutlined /> : record.category === "tool" ? <ToolOutlined /> : record.category === "messaging" ? <MessageSquare className="inline h-3 w-3" /> : <SettingOutlined /> }>
                          {record.provider === "Other" ? t.common.other : record.provider}
                        </Tag>
                        {record.info.advanced && <Tag color="gold">Advanced</Tag>}
                      </div>
                      <Typography.Text type="secondary" className="text-sm">
                        {record.info.description}
                      </Typography.Text>
                    </div>
                  ),
                },
                {
                  title: t.sessions.status,
                  dataIndex: ["info", "is_set"],
                  width: 120,
                  render: (value: boolean) => <Tag color={value ? "green" : "default"}>{value ? t.common.set : t.env.notSet}</Tag>,
                },
                {
                  title: t.sessions.usage,
                  key: "preview",
                  width: 220,
                  render: (_, record) => (
                    <Typography.Text type="secondary" className="text-xs">
                      {record.info.is_set ? revealed[record.key] ?? record.info.redacted_value ?? "***" : "---"}
                    </Typography.Text>
                  ),
                },
                {
                  title: t.common.save,
                  key: "actions",
                  width: 180,
                  render: (_, record) => (
                    <Space onClick={(event) => event.stopPropagation()}>
                      <Button size="small" icon={<EditOutlined />} onClick={() => {
                        setSelectedKey(record.key);
                        setEdits((prev) => ({ ...prev, [record.key]: prev[record.key] ?? "" }));
                      }}>
                        {record.info.is_set ? t.common.replace : t.common.set}
                      </Button>
                      {record.info.is_set && (
                        <Button size="small" icon={revealed[record.key] ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={() => void handleReveal(record.key)} />
                      )}
                    </Space>
                  ),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>

      <Drawer
        title={selectedKey ?? t.app.nav.keys}
        open={!!selectedKey}
        onClose={() => setSelectedKey(null)}
        width={700}
        destroyOnClose
      >
        {selectedKey && selectedVar && (
          <Space direction="vertical" size={16} className="w-full">
            <Descriptions
              bordered
              size="small"
              column={1}
              items={[
                {
                  key: "status",
                  label: t.sessions.status,
                  children: <Tag color={selectedVar.is_set ? "green" : "default"}>{selectedVar.is_set ? t.common.set : t.env.notSet}</Tag>,
                },
                {
                  key: "category",
                  label: t.app.nav.config,
                  children: selectedVar.category === "provider" ? getProviderGroup(selectedKey) : selectedVar.category,
                },
                {
                  key: "description",
                  label: t.sessions.details,
                  children: selectedVar.description,
                },
                {
                  key: "tools",
                  label: t.common.tools,
                  children: selectedVar.tools.length > 0 ? selectedVar.tools.join(", ") : "-",
                },
                {
                  key: "value",
                  label: "Value",
                  children: revealed[selectedKey] ?? selectedVar.redacted_value ?? "---",
                },
              ]}
            />

            {selectedVar.url && (
              <Alert
                type="info"
                showIcon
                message={
                  <a href={selectedVar.url} target="_blank" rel="noreferrer">
                    {t.env.getKey}
                  </a>
                }
              />
            )}

            <Card title="Update value">
              <Space direction="vertical" size={12} className="w-full">
                <Input.Password
                  value={edits[selectedKey] ?? ""}
                  onChange={(event) => setEdits((prev) => ({ ...prev, [selectedKey]: event.target.value }))}
                  placeholder={selectedVar.is_set ? t.env.replaceCurrentValue.replace("{preview}", selectedVar.redacted_value ?? "---") : t.env.enterValue}
                />
                <Space wrap>
                  <Button
                    type="primary"
                    icon={selectedVar.is_set ? <SaveOutlined /> : <PlusOutlined />}
                    loading={savingKey === selectedKey}
                    disabled={!edits[selectedKey]}
                    onClick={() => void handleSave(selectedKey)}
                  >
                    {t.common.save}
                  </Button>
                  <Button onClick={() => cancelEdit(selectedKey)}>{t.common.cancel}</Button>
                  {selectedVar.is_set && (
                    <Button icon={revealed[selectedKey] ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={() => void handleReveal(selectedKey)}>
                      {revealed[selectedKey] ? t.env.hideValue : t.env.showValue}
                    </Button>
                  )}
                  {selectedVar.is_set && (
                    <Button danger icon={<DeleteOutlined />} loading={savingKey === selectedKey} onClick={() => void handleClear(selectedKey)}>
                      {t.common.clear}
                    </Button>
                  )}
                </Space>
              </Space>
            </Card>
          </Space>
        )}
      </Drawer>
    </Space>
  );
}
