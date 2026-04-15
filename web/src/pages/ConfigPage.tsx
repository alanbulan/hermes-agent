import {
  CodeOutlined,
  DownloadOutlined,
  FileTextOutlined,
  FormOutlined,
  ImportOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  List,
  Row,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type ComponentType } from "react";
import type { TabsProps } from "antd";
import {
  Bot,
  Brain,
  ClipboardList,
  Ear,
  FileQuestion,
  Globe,
  Lock,
  MessageCircle,
  Mic,
  Monitor,
  Package,
  Palette,
  Settings,
  Volume2,
  Wrench,
  Users,
} from "lucide-react";
import { api } from "@/lib/api";
import { getNestedValue, setNestedValue } from "@/lib/nested";
import { useToast } from "@/hooks/useToast";
import { Toast } from "@/components/Toast";
import { AutoField } from "@/components/AutoField";
import { useI18n } from "@/i18n";

const CATEGORY_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  general: Settings,
  agent: Bot,
  terminal: Monitor,
  display: Palette,
  delegation: Users,
  memory: Brain,
  compression: Package,
  security: Lock,
  browser: Globe,
  voice: Mic,
  tts: Volume2,
  stt: Ear,
  logging: ClipboardList,
  discord: MessageCircle,
  auxiliary: Wrench,
};

function CategoryIcon({ category, className }: { category: string; className?: string }) {
  const Icon = CATEGORY_ICONS[category] ?? FileQuestion;
  return <Icon className={className ?? "h-4 w-4"} />;
}

function groupFieldsBySection(fields: [string, Record<string, unknown>][], activeCategory: string) {
  const sectionMap = new Map<string, [string, Record<string, unknown>][]>();

  for (const field of fields) {
    const [key] = field;
    const section = key.includes(".") ? key.split(".")[0] : activeCategory || "general";
    if (!sectionMap.has(section)) {
      sectionMap.set(section, []);
    }
    sectionMap.get(section)?.push(field);
  }

  return Array.from(sectionMap.entries()).map(([section, sectionFields]) => ({
    section,
    fields: sectionFields,
  }));
}

export default function ConfigPage() {
  const [config, setConfig] = useState<Record<string, unknown> | null>(null);
  const [schema, setSchema] = useState<Record<string, Record<string, unknown>> | null>(null);
  const [defaults, setDefaults] = useState<Record<string, unknown> | null>(null);
  const [categoryOrder, setCategoryOrder] = useState<string[]>([]);
  const [activeCategory, setActiveCategory] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [mode, setMode] = useState<"form" | "yaml">("form");
  const [yamlText, setYamlText] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [yamlLoading, setYamlLoading] = useState(false);
  const [yamlSaving, setYamlSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast, showToast } = useToast();
  const { t } = useI18n();

  const prettyCategoryName = useCallback(
    (category: string) => {
      const key = category as keyof typeof t.config.categories;
      if (t.config.categories[key]) return t.config.categories[key];
      return category.charAt(0).toUpperCase() + category.slice(1);
    },
    [t.config.categories],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [nextConfig, schemaResp, nextDefaults] = await Promise.all([
        api.getConfig(),
        api.getSchema(),
        api.getDefaults(),
      ]);
      setConfig(nextConfig);
      setSchema(schemaResp.fields as Record<string, Record<string, unknown>>);
      setCategoryOrder(schemaResp.category_order ?? []);
      setDefaults(nextDefaults);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (mode !== "yaml") return;

    setYamlLoading(true);
    api
      .getConfigRaw()
      .then((resp) => setYamlText(resp.yaml))
      .catch(() => showToast(t.config.failedToLoadRaw, "error"))
      .finally(() => setYamlLoading(false));
  }, [mode, showToast, t.config.failedToLoadRaw]);

  const categories = useMemo(() => {
    if (!schema) return [];
    const allCategories = [...new Set(Object.values(schema).map((item) => String(item.category ?? "general")))];
    const ordered = categoryOrder.filter((item) => allCategories.includes(item));
    const extra = allCategories.filter((item) => !categoryOrder.includes(item)).sort();
    return [...ordered, ...extra];
  }, [schema, categoryOrder]);

  useEffect(() => {
    if (!activeCategory && categories.length > 0) {
      setActiveCategory(categories[0]);
    }
  }, [activeCategory, categories]);

  const categoryCounts = useMemo(() => {
    if (!schema) return {} as Record<string, number>;
    const counts: Record<string, number> = {};
    for (const item of Object.values(schema)) {
      const category = String(item.category ?? "general");
      counts[category] = (counts[category] || 0) + 1;
    }
    return counts;
  }, [schema]);

  const totalFields = useMemo(
    () => Object.values(categoryCounts).reduce((sum, count) => sum + count, 0),
    [categoryCounts],
  );

  const isSearching = searchQuery.trim().length > 0;
  const loweredSearch = searchQuery.toLowerCase();

  const searchMatchedFields = useMemo(() => {
    if (!schema || !isSearching) return [] as [string, Record<string, unknown>][];

    return Object.entries(schema).filter(([key, item]) => {
      const label = key.split(".").pop() ?? key;
      const normalizedLabel = label.replace(/_/g, " ");
      return (
        key.toLowerCase().includes(loweredSearch) ||
        normalizedLabel.toLowerCase().includes(loweredSearch) ||
        String(item.category ?? "").toLowerCase().includes(loweredSearch) ||
        String(item.description ?? "").toLowerCase().includes(loweredSearch)
      );
    });
  }, [schema, isSearching, loweredSearch]);

  const activeFields = useMemo(() => {
    if (!schema || !activeCategory || isSearching) return [] as [string, Record<string, unknown>][];
    return Object.entries(schema).filter(([, item]) => String(item.category ?? "general") === activeCategory);
  }, [schema, activeCategory, isSearching]);

  const activeSections = useMemo(
    () => groupFieldsBySection(activeFields, activeCategory),
    [activeFields, activeCategory],
  );

  const handleSave = async () => {
    if (!config) return;
    setSaving(true);
    try {
      await api.saveConfig(config);
      showToast(t.config.configSaved, "success");
    } catch (err) {
      showToast(`${t.config.failedToSave}: ${err}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleYamlSave = async () => {
    setYamlSaving(true);
    try {
      await api.saveConfigRaw(yamlText);
      showToast(t.config.yamlConfigSaved, "success");
      api.getConfig().then(setConfig).catch(() => {});
    } catch (err) {
      showToast(`${t.config.failedToSaveYaml}: ${err}`, "error");
    } finally {
      setYamlSaving(false);
    }
  };

  const handleReset = () => {
    if (!defaults) return;
    setConfig(structuredClone(defaults));
    showToast(t.config.resetDefaults, "success");
  };

  const handleExport = () => {
    if (!config) return;
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "hermes-config.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result as string);
        setConfig(imported);
        showToast(t.config.configImported, "success");
      } catch {
        showToast(t.config.invalidJson, "error");
      }
    };
    reader.readAsText(file);
  };

  const renderFieldCard = ([key, item]: [string, Record<string, unknown>], showCategory = false) => {
    const category = String(item.category ?? "general");
    const section = key.includes(".") ? key.split(".")[0] : null;

    return (
      <Card
        key={key}
        size="small"
        title={
          <div className="flex flex-wrap items-center gap-2">
            <Typography.Text strong>
              {(key.split(".").pop() ?? key).replace(/_/g, " ")}
            </Typography.Text>
            {showCategory && <Tag>{prettyCategoryName(category)}</Tag>}
            {section && <Tag color="blue">{section}</Tag>}
          </div>
        }
      >
        <AutoField
          schemaKey={key}
          schema={item}
          value={config ? getNestedValue(config, key) : undefined}
          onChange={(value) => setConfig((prev) => (prev ? setNestedValue(prev, key, value) : prev))}
        />
      </Card>
    );
  };

  const formContent = (
    <Row gutter={[16, 16]} align="stretch">
      <Col xs={24} xl={7}>
        <Space direction="vertical" size={16} className="w-full">
          <Card>
            <Input
              allowClear
              size="large"
              value={searchQuery}
              prefix={<SearchOutlined />}
              placeholder={t.common.search}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <Typography.Text type="secondary">{t.config.searchResults}</Typography.Text>
                <div className="mt-1 text-2xl font-semibold">
                  {isSearching ? searchMatchedFields.length : categories.length}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <Typography.Text type="secondary">
                  {t.config.fields.replace("{s}", totalFields === 1 ? "" : "s")}
                </Typography.Text>
                <div className="mt-1 text-2xl font-semibold">{totalFields}</div>
              </div>
            </div>
          </Card>

          <Card title="Categories">
            <List
              dataSource={categories}
              renderItem={(category: string) => {
                const isActive = !isSearching && activeCategory === category;
                return (
                  <List.Item
                    className={`cursor-pointer rounded-lg px-3 transition-colors ${isActive ? "bg-blue-50" : "hover:bg-slate-50"}`}
                    onClick={() => {
                      setSearchQuery("");
                      setActiveCategory(category);
                    }}
                  >
                    <div className="flex w-full items-center justify-between gap-3">
                      <span className="flex min-w-0 items-center gap-2">
                        <CategoryIcon category={category} className="h-4 w-4" />
                        <span className="truncate">{prettyCategoryName(category)}</span>
                      </span>
                      <Tag>{categoryCounts[category] || 0}</Tag>
                    </div>
                  </List.Item>
                );
              }}
            />
          </Card>
        </Space>
      </Col>

      <Col xs={24} xl={17}>
        {isSearching ? (
          <Card
            title={
              <Space>
                <SearchOutlined />
                {t.config.searchResults}
              </Space>
            }
            extra={
              <Tag>
                {searchMatchedFields.length} {t.config.fields.replace("{s}", searchMatchedFields.length === 1 ? "" : "s")}
              </Tag>
            }
          >
            {searchMatchedFields.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t.config.noFieldsMatch.replace("{query}", searchQuery)}
              />
            ) : (
              <div className="grid gap-4">
                {searchMatchedFields.map((field) => renderFieldCard(field, true))}
              </div>
            )}
          </Card>
        ) : (
          <Space direction="vertical" size={16} className="w-full">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Space size={12}>
                  <CategoryIcon category={activeCategory} className="h-5 w-5" />
                  <div>
                    <Typography.Title level={5} className="!mb-0">
                      {prettyCategoryName(activeCategory)}
                    </Typography.Title>
                    <Typography.Text type="secondary">
                      {activeFields.length} {t.config.fields.replace("{s}", activeFields.length === 1 ? "" : "s")}
                    </Typography.Text>
                  </div>
                </Space>
                <Tag color="blue">{activeCategory || t.common.general}</Tag>
              </div>
            </Card>

            {activeSections.length === 0 ? (
              <Card>
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.common.noResults} />
              </Card>
            ) : (
              activeSections.map(({ section, fields }) => (
                <Card
                  key={section}
                  title={section.replace(/_/g, " ")}
                  extra={<Tag>{fields.length}</Tag>}
                >
                  <div className="grid gap-4">
                    {fields.map((field) => renderFieldCard(field))}
                  </div>
                </Card>
              ))
            )}
          </Space>
        )}
      </Col>
    </Row>
  );

  const yamlContent = (
    <Card
      title={
        <Space>
          <FileTextOutlined />
          {t.config.rawYaml}
        </Space>
      }
    >
      {yamlLoading ? (
        <div className="flex items-center justify-center py-20">
          <Spin size="large" />
        </div>
      ) : (
        <Input.TextArea
          value={yamlText}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setYamlText(event.target.value)}
          autoSize={{ minRows: 24 }}
          spellCheck={false}
          className="font-mono"
        />
      )}
    </Card>
  );

  const tabItems: TabsProps["items"] = [
    {
      key: "form",
      label: (
        <Space size={8}>
          <FormOutlined />
          {t.common.form}
        </Space>
      ),
      children: formContent,
    },
    {
      key: "yaml",
      label: (
        <Space size={8}>
          <CodeOutlined />
          YAML
        </Space>
      ),
      children: yamlContent,
    },
  ];

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Toast toast={toast} />

      <Card>
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">
              {t.app.nav.config}
            </Typography.Title>
            <Typography.Text type="secondary">{t.config.configPath}</Typography.Text>
          </div>

          <Space wrap>
            <Tooltip title={t.config.exportConfig}>
              <Button icon={<DownloadOutlined />} onClick={handleExport} disabled={loading || !config} />
            </Tooltip>
            <Tooltip title={t.config.importConfig}>
              <Button icon={<ImportOutlined />} onClick={() => fileInputRef.current?.click()} disabled={loading} />
            </Tooltip>
            <Tooltip title={t.config.resetDefaults}>
              <Button icon={<ReloadOutlined />} onClick={handleReset} disabled={loading || !defaults} />
            </Tooltip>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={mode === "yaml" ? yamlSaving : saving}
              disabled={loading || (mode === "yaml" && yamlLoading)}
              onClick={() => {
                if (mode === "yaml") {
                  void handleYamlSave();
                } else {
                  void handleSave();
                }
              }}
            >
              {t.common.save}
            </Button>
          </Space>
        </div>
        <input ref={fileInputRef} type="file" accept=".json" className="hidden" onChange={handleImport} />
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

      {loading && !config && !schema ? (
        <div className="flex items-center justify-center py-24">
          <Spin size="large" />
        </div>
      ) : config && schema ? (
        <Tabs
          activeKey={mode}
          onChange={(nextMode) => setMode(nextMode as "form" | "yaml")}
          items={tabItems}
        />
      ) : null}
    </Space>
  );
}
