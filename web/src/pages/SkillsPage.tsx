import {
  AppstoreOutlined,
  ReloadOutlined,
  SearchOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  Row,
  Segmented,
  Space,
  Spin,
  Statistic,
  Switch,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type ComponentType } from "react";
import type { TableProps } from "antd";
import {
  Blocks,
  Brain,
  Code,
  Cpu,
  Eye,
  Globe,
  Paintbrush,
  Shield,
  Wrench,
  Zap,
} from "lucide-react";
import { api, type SkillInfo, type ToolsetInfo } from "@/lib/api";
import { useI18n } from "@/i18n";

const CATEGORY_LABELS: Record<string, string> = {
  mlops: "MLOps",
  "mlops/cloud": "MLOps / Cloud",
  "mlops/evaluation": "MLOps / Evaluation",
  "mlops/inference": "MLOps / Inference",
  "mlops/models": "MLOps / Models",
  "mlops/training": "MLOps / Training",
  "mlops/vector-databases": "MLOps / Vector DBs",
  mcp: "MCP",
  "red-teaming": "Red Teaming",
  ocr: "OCR",
  p5js: "p5.js",
  ai: "AI",
  ux: "UX",
  ui: "UI",
};

const TOOLSET_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  computer: Cpu,
  web: Globe,
  security: Shield,
  vision: Eye,
  design: Paintbrush,
  ai: Brain,
  integration: Blocks,
  code: Code,
  automation: Zap,
};

function prettyCategory(raw: string | null | undefined, generalLabel: string): string {
  if (!raw) return generalLabel;
  if (CATEGORY_LABELS[raw]) return CATEGORY_LABELS[raw];
  return raw
    .split(/[-_/]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function toolsetIcon(name: string): ComponentType<{ className?: string }> {
  const lower = name.toLowerCase();
  for (const [key, icon] of Object.entries(TOOLSET_ICONS)) {
    if (lower.includes(key)) return icon;
  }
  return Wrench;
}

function normalizedToolsetLabel(toolset: ToolsetInfo): string {
  return toolset.label.replace(/^[\p{Emoji}\s]+/u, "").trim() || toolset.name;
}

export default function SkillsPage() {
  const { t } = useI18n();
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [toolsets, setToolsets] = useState<ToolsetInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"skills" | "toolsets">("skills");
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [togglingSkills, setTogglingSkills] = useState<Set<string>>(new Set());

  const loadData = useCallback(
    async (background = false) => {
      if (background) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }

      setError(null);

      try {
        const [nextSkills, nextToolsets] = await Promise.all([api.getSkills(), api.getToolsets()]);
        setSkills(nextSkills);
        setToolsets(nextToolsets);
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
    void loadData();
  }, [loadData]);

  const handleToggleSkill = async (skill: SkillInfo) => {
    setTogglingSkills((prev) => new Set(prev).add(skill.name));
    try {
      await api.toggleSkill(skill.name, !skill.enabled);
      setSkills((prev) =>
        prev.map((item) =>
          item.name === skill.name ? { ...item, enabled: !item.enabled } : item,
        ),
      );
      message.success(`${skill.name} ${skill.enabled ? t.common.disabled : t.common.enabled}`);
    } catch {
      message.error(`${t.common.failedToToggle} ${skill.name}`);
    } finally {
      setTogglingSkills((prev) => {
        const next = new Set(prev);
        next.delete(skill.name);
        return next;
      });
    }
  };

  const lowerSearch = search.trim().toLowerCase();
  const isSearching = lowerSearch.length > 0;
  const enabledCount = skills.filter((skill) => skill.enabled).length;
  const enabledToolsets = toolsets.filter((toolset) => toolset.enabled).length;
  const configuredToolsets = toolsets.filter((toolset) => toolset.enabled && toolset.configured).length;

  const allCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const skill of skills) {
      const key = skill.category || "__none__";
      counts.set(key, (counts.get(key) || 0) + 1);
    }

    return [...counts.entries()]
      .sort((a, b) => {
        if (a[0] === "__none__") return -1;
        if (b[0] === "__none__") return 1;
        return a[0].localeCompare(b[0]);
      })
      .map(([key, count]) => ({
        key,
        count,
        name: prettyCategory(key === "__none__" ? null : key, t.common.general),
      }));
  }, [skills, t.common.general]);

  const displayedSkills = useMemo(() => {
    const byName = [...skills].sort((a, b) => a.name.localeCompare(b.name));
    if (isSearching) {
      return byName.filter(
        (skill) =>
          skill.name.toLowerCase().includes(lowerSearch) ||
          skill.description.toLowerCase().includes(lowerSearch) ||
          (skill.category ?? "").toLowerCase().includes(lowerSearch),
      );
    }
    if (!activeCategory) {
      return byName;
    }
    return byName.filter((skill) =>
      activeCategory === "__none__" ? !skill.category : skill.category === activeCategory,
    );
  }, [skills, isSearching, lowerSearch, activeCategory]);

  const displayedToolsets = useMemo(
    () =>
      toolsets.filter(
        (toolset) =>
          !isSearching ||
          toolset.name.toLowerCase().includes(lowerSearch) ||
          toolset.label.toLowerCase().includes(lowerSearch) ||
          toolset.description.toLowerCase().includes(lowerSearch),
      ),
    [toolsets, isSearching, lowerSearch],
  );

  const selectedCategoryLabel = activeCategory
    ? prettyCategory(activeCategory === "__none__" ? null : activeCategory, t.common.general)
    : t.skills.all;

  const skillColumns: TableProps<SkillInfo>["columns"] = [
    {
      title: t.skills.title,
      dataIndex: "name",
      key: "name",
      render: (value: string, skill: SkillInfo) => (
        <div className="min-w-[220px]">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <Typography.Text code>{value}</Typography.Text>
            <Tag color={skill.enabled ? "green" : "default"}>
              {skill.enabled ? t.common.enabled : t.common.disabled}
            </Tag>
          </div>
          <Typography.Text type="secondary" className="text-xs">
            {prettyCategory(skill.category, t.common.general)}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: t.skills.categories,
      key: "category",
      width: 220,
      render: (_: unknown, skill: SkillInfo) => <Tag>{prettyCategory(skill.category, t.common.general)}</Tag>,
    },
    {
      title: t.sessions.details,
      dataIndex: "description",
      key: "description",
      render: (value: string) => (
        <Typography.Paragraph className="!mb-0 text-sm" ellipsis={{ rows: 2 }}>
          {value || t.skills.noDescription}
        </Typography.Paragraph>
      ),
    },
    {
      title: t.common.actions,
      key: "actions",
      width: 140,
      align: "right",
      render: (_: unknown, skill: SkillInfo) => (
        <Switch
          checked={skill.enabled}
          loading={togglingSkills.has(skill.name)}
          onChange={() => void handleToggleSkill(skill)}
        />
      ),
    },
  ];

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spin size="large" />
      </div>
    );
  }

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">
              {t.app.nav.skills}
            </Typography.Title>
            <Typography.Text type="secondary">{t.skills.description}</Typography.Text>
          </div>

          <Space wrap>
            <Input
              allowClear
              size="large"
              value={search}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)}
              prefix={<SearchOutlined />}
              placeholder={t.skills.searchPlaceholder}
              className="w-full xl:w-[320px]"
            />
            <Segmented
              value={view}
              onChange={(value: string | number) => {
                const nextView = value as "skills" | "toolsets";
                setView(nextView);
                setSearch("");
                if (nextView === "skills") {
                  setActiveCategory(null);
                }
              }}
              options={[
                {
                  label: `${t.skills.title} (${skills.length})`,
                  value: "skills",
                },
                {
                  label: `${t.skills.toolsets} (${toolsets.length})`,
                  value: "toolsets",
                },
              ]}
            />
            <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void loadData(true)}>
              {t.common.refresh}
            </Button>
          </Space>
        </div>

        <Row gutter={[16, 16]} className="mt-4">
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.skills.title} value={skills.length} prefix={<AppstoreOutlined />} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.common.enabled} value={enabledCount} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.skills.categories} value={allCategories.length} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.skills.toolsets} value={enabledToolsets} suffix={`/ ${toolsets.length}`} prefix={<ToolOutlined />} />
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
            <Button size="small" onClick={() => void loadData()}>
              {t.common.retry}
            </Button>
          }
        />
      )}

      {view === "skills" ? (
        <Row gutter={[16, 16]} align="stretch">
          <Col xs={24} xl={7}>
            <Card title={t.skills.categories} extra={<Tag>{allCategories.length}</Tag>}>
              <Space direction="vertical" size={8} className="w-full">
                <Button
                  type={!activeCategory && !isSearching ? "primary" : "default"}
                  block
                  onClick={() => {
                    setSearch("");
                    setActiveCategory(null);
                  }}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span>{t.skills.all}</span>
                    <span>{skills.length}</span>
                  </div>
                </Button>

                {allCategories.map((category) => (
                  <Button
                    key={category.key}
                    type={!isSearching && activeCategory === category.key ? "primary" : "default"}
                    block
                    onClick={() => {
                      setSearch("");
                      setActiveCategory(category.key);
                    }}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate">{category.name}</span>
                      <span>{category.count}</span>
                    </div>
                  </Button>
                ))}
              </Space>
            </Card>
          </Col>

          <Col xs={24} xl={17}>
            <Card
              title={isSearching ? t.config.searchResults : selectedCategoryLabel}
              extra={
                <Space size={8}>
                  <Tag>
                    {t.skills.enabledOf
                      .replace("{enabled}", String(enabledCount))
                      .replace("{total}", String(skills.length))}
                  </Tag>
                  <Tag>{displayedSkills.length}</Tag>
                </Space>
              }
            >
              <Table
                rowKey="name"
                dataSource={displayedSkills}
                columns={skillColumns}
                scroll={{ x: 960 }}
                pagination={{ pageSize: 12, showSizeChanger: false }}
                locale={{
                  emptyText: (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={skills.length === 0 ? t.skills.noSkills : t.skills.noSkillsMatch}
                    />
                  ),
                }}
              />
            </Card>
          </Col>
        </Row>
      ) : (
        <Card
          title={t.skills.toolsets}
          extra={
            <Tag>
              {configuredToolsets} / {toolsets.length} {t.common.configured}
            </Tag>
          }
        >
          {displayedToolsets.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.skills.noToolsetsMatch} />
          ) : (
            <Row gutter={[16, 16]}>
              {displayedToolsets.map((toolset) => {
                const Icon = toolsetIcon(toolset.name);
                return (
                  <Col xs={24} md={12} xl={8} key={toolset.name}>
                    <Card size="small" className="h-full">
                      <Space direction="vertical" size={12} className="w-full">
                        <div className="flex items-start justify-between gap-3">
                          <Space align="start" size={12}>
                            <div className="rounded-lg bg-slate-100 p-2 text-slate-600">
                              <Icon className="h-5 w-5" />
                            </div>
                            <div>
                              <Typography.Text strong>{normalizedToolsetLabel(toolset)}</Typography.Text>
                              <div className="mt-1 flex flex-wrap gap-2">
                                <Tag color={toolset.enabled ? "green" : "default"}>
                                  {toolset.enabled ? t.common.active : t.common.inactive}
                                </Tag>
                                {toolset.enabled && !toolset.configured && <Tag color="gold">{t.skills.setupNeeded}</Tag>}
                              </div>
                            </div>
                          </Space>
                        </div>

                        <Typography.Paragraph className="!mb-0 text-sm" type="secondary" ellipsis={{ rows: 3 }}>
                          {toolset.description}
                        </Typography.Paragraph>

                        <div>
                          <Typography.Text type="secondary" className="text-xs">
                            {toolset.tools.length} {t.common.tools}
                          </Typography.Text>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {toolset.tools.length > 0 ? (
                              toolset.tools.map((tool) => (
                                <Tag key={tool}>{tool}</Tag>
                              ))
                            ) : (
                              <Typography.Text type="secondary" className="text-xs">
                                {toolset.enabled ? t.skills.toolsetLabel.replace("{name}", toolset.name) : t.skills.disabledForCli}
                              </Typography.Text>
                            )}
                          </div>
                        </div>
                      </Space>
                    </Card>
                  </Col>
                );
              })}
            </Row>
          )}
        </Card>
      )}
    </Space>
  );
}
