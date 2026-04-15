import { DeleteOutlined, SearchOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Descriptions, Drawer, Empty, Input, Popconfirm, Space, Spin, Statistic, Table, Tag, Typography } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Clock,
  Globe,
  Hash,
  MessageCircle,
  MessageSquare,
  Terminal,
  Wrench,
} from "lucide-react";
import { api } from "@/lib/api";
import type { SessionInfo, SessionMessage, SessionSearchResult } from "@/lib/api";
import { timeAgo } from "@/lib/utils";
import { Markdown } from "@/components/Markdown";
import { useI18n } from "@/i18n";

const PAGE_SIZE = 20;

const SOURCE_CONFIG: Record<string, { icon: typeof Terminal; color: string }> = {
  cli: { icon: Terminal, color: "#1677ff" },
  telegram: { icon: MessageCircle, color: "#722ed1" },
  discord: { icon: Hash, color: "#531dab" },
  slack: { icon: MessageSquare, color: "#389e0d" },
  whatsapp: { icon: Globe, color: "#13c2c2" },
  cron: { icon: Clock, color: "#fa8c16" },
};

function formatDateTime(timestamp?: number | null): string {
  if (!timestamp) return "-";
  return new Date(timestamp * 1000).toLocaleString();
}

function SnippetHighlight({ snippet }: { snippet: string }) {
  const parts: ReactNode[] = [];
  const regex = />>>(.*?)<<</g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;

  while ((match = regex.exec(snippet)) !== null) {
    if (match.index > last) {
      parts.push(snippet.slice(last, match.index));
    }
    parts.push(
      <mark key={i++} className="rounded bg-warning/20 px-0.5 text-warning">
        {match[1]}
      </mark>,
    );
    last = regex.lastIndex;
  }

  if (last < snippet.length) {
    parts.push(snippet.slice(last));
  }

  return <span className="text-xs text-muted-foreground">{parts}</span>;
}

function ToolCallBlock({ toolCall }: { toolCall: { id: string; function: { name: string; arguments: string } } }) {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();

  let args = toolCall.function.arguments;
  try {
    args = JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    // Keep raw args as-is.
  }

  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-amber-200 bg-amber-50/60">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-amber-800"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={`${open ? t.common.collapse : t.common.expand} tool call ${toolCall.function.name}`}
      >
        <span className="flex items-center gap-2 font-mono-ui">
          <Wrench className="h-3.5 w-3.5" />
          {toolCall.function.name}
        </span>
        <span className="text-[11px] text-amber-700/70">{toolCall.id}</span>
      </button>
      {open && (
        <pre className="border-t border-amber-200 px-3 py-2 text-xs text-amber-900/80 whitespace-pre-wrap">
          {args}
        </pre>
      )}
    </div>
  );
}

function MessageBubble({ msg, highlight }: { msg: SessionMessage; highlight?: string }) {
  const { t } = useI18n();

  const roleMeta: Record<string, { tone: string; label: string }> = {
    user: { tone: "border-blue-200 bg-blue-50/70 text-blue-700", label: t.sessions.roles.user },
    assistant: { tone: "border-emerald-200 bg-emerald-50/70 text-emerald-700", label: t.sessions.roles.assistant },
    system: { tone: "border-slate-200 bg-slate-50/80 text-slate-600", label: t.sessions.roles.system },
    tool: { tone: "border-amber-200 bg-amber-50/80 text-amber-700", label: t.sessions.roles.tool },
  };

  const meta = roleMeta[msg.role] ?? roleMeta.system;
  const label = msg.tool_name ? `${t.sessions.roles.tool}: ${msg.tool_name}` : meta.label;
  const highlightTerms = highlight?.split(/\s+/).filter(Boolean);
  const isHit = !!highlightTerms?.some((term) => msg.content?.toLowerCase().includes(term.toLowerCase()));

  return (
    <div
      className={`rounded-xl border p-4 shadow-sm ${meta.tone} ${isHit ? "ring-1 ring-amber-300" : ""}`}
      data-search-hit={isHit || undefined}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Tag bordered={false} className="m-0 text-[11px] font-medium">
          {label}
        </Tag>
        {isHit && (
          <Tag color="gold" className="m-0 text-[11px]">
            {t.common.match}
          </Tag>
        )}
        {msg.timestamp && (
          <Typography.Text type="secondary" className="text-[11px]">
            {timeAgo(msg.timestamp)}
          </Typography.Text>
        )}
      </div>

      {msg.content && (
        msg.role === "system" ? (
          <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{msg.content}</div>
        ) : (
          <Markdown content={msg.content} highlightTerms={highlightTerms} />
        )
      )}

      {msg.tool_calls && msg.tool_calls.length > 0 && (
        <div className="mt-1">
          {msg.tool_calls.map((toolCall) => (
            <ToolCallBlock key={toolCall.id} toolCall={toolCall} />
          ))}
        </div>
      )}
    </div>
  );
}

function MessageList({ messages, highlight }: { messages: SessionMessage[]; highlight?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!highlight || !containerRef.current) return;

    const timer = window.setTimeout(() => {
      const hit = containerRef.current?.querySelector("[data-search-hit]");
      if (hit) {
        hit.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 50);

    return () => window.clearTimeout(timer);
  }, [messages, highlight]);

  return (
    <div ref={containerRef} className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto pr-1">
      {messages.map((msg, index) => (
        <MessageBubble key={`${msg.timestamp ?? "msg"}-${index}`} msg={msg} highlight={highlight} />
      ))}
    </div>
  );
}

export default function SessionsPage() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<SessionSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedSession, setSelectedSession] = useState<SessionInfo | null>(null);
  const [messages, setMessages] = useState<SessionMessage[] | null>(null);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(null);
  const { t } = useI18n();

  const loadSessions = useCallback((nextPage: number) => {
    setLoading(true);
    setError(null);

    api
      .getSessions(PAGE_SIZE, nextPage * PAGE_SIZE)
      .then((resp) => {
        setSessions(resp.sessions);
        setTotal(resp.total);
      })
      .catch((err) => setError(String(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadSessions(page);
  }, [loadSessions, page]);

  useEffect(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }

    if (!search.trim()) {
      setSearchResults(null);
      setSearching(false);
      return;
    }

    setSearching(true);
    debounceRef.current = setTimeout(() => {
      api
        .searchSessions(search.trim())
        .then((resp) => setSearchResults(resp.results))
        .catch(() => setSearchResults(null))
        .finally(() => setSearching(false));
    }, 300);

    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, [search]);

  useEffect(() => {
    if (!selectedSession) {
      setMessages(null);
      setMessagesError(null);
      return;
    }

    setMessagesLoading(true);
    setMessagesError(null);
    setMessages(null);

    api
      .getSessionMessages(selectedSession.id)
      .then((resp) => setMessages(resp.messages))
      .catch((err) => setMessagesError(String(err)))
      .finally(() => setMessagesLoading(false));
  }, [selectedSession]);

  const handleDelete = async (id: string) => {
    try {
      await api.deleteSession(id);
      setSessions((prev) => prev.filter((session) => session.id !== id));
      setTotal((prev) => Math.max(prev - 1, 0));
      setSelectedSession((prev) => (prev?.id === id ? null : prev));
    } catch {
      // Preserve existing fire-and-forget behavior.
    }
  };

  const snippetMap = useMemo(() => {
    const nextMap = new Map<string, string>();
    if (searchResults) {
      for (const result of searchResults) {
        nextMap.set(result.session_id, result.snippet);
      }
    }
    return nextMap;
  }, [searchResults]);

  const filteredSessions = searchResults
    ? sessions.filter((session) => snippetMap.has(session.id))
    : sessions;

  const activeSessions = sessions.filter((session) => session.is_active).length;
  const totalPages = Math.max(Math.ceil(total / PAGE_SIZE), 1);
  const selectedSnippet = selectedSession ? snippetMap.get(selectedSession.id) : undefined;

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <div className="flex flex-col gap-6 xl:flex-row xl:items-center xl:justify-between">
          <div className="grid gap-4 sm:grid-cols-3 xl:min-w-[520px] xl:flex-1">
            <Statistic title={t.sessions.title} value={total} />
            <Statistic title={t.common.live} value={activeSessions} />
            <Statistic title={search ? t.common.match : t.common.page} value={search ? filteredSessions.length : `${page + 1}/${totalPages}`} />
          </div>

          <div className="w-full xl:max-w-md">
            <Input
              allowClear
              size="large"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t.sessions.searchPlaceholder}
              prefix={searching ? <Spin size="small" /> : <SearchOutlined />}
            />
          </div>
        </div>
      </Card>

      {error && (
        <Alert
          type="error"
          showIcon
          message={error}
          action={
            <Button size="small" onClick={() => loadSessions(page)}>
              {t.common.retry}
            </Button>
          }
        />
      )}

      <Card>
        <Table
          rowKey="id"
          loading={loading}
          dataSource={filteredSessions}
          scroll={{ x: 980 }}
          pagination={{
            current: page + 1,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: (nextPage) => setPage(nextPage - 1),
            showTotal: (count, range) => `${range[0]}-${range[1]} ${t.common.of} ${count}`,
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={search ? t.sessions.noMatch : t.sessions.noSessions}
              >
                {!search && (
                  <Typography.Text type="secondary">{t.sessions.startConversation}</Typography.Text>
                )}
              </Empty>
            ),
          }}
          onRow={(record) => ({
            onClick: () => setSelectedSession(record),
            style: { cursor: "pointer" },
          })}
          columns={[
            {
              title: t.sessions.title,
              key: "title",
              render: (_, session: SessionInfo) => {
                const sourceInfo = (session.source ? SOURCE_CONFIG[session.source] : null) ?? {
                  icon: Globe,
                  color: "#8c8c8c",
                };
                const SourceIcon = sourceInfo.icon;
                const title = session.title && session.title !== "Untitled"
                  ? session.title
                  : session.preview?.slice(0, 80) || t.sessions.untitledSession;
                const snippet = snippetMap.get(session.id);

                return (
                  <div className="min-w-[240px]">
                    <div className="mb-1 flex items-center gap-2">
                      <SourceIcon className="h-4 w-4 shrink-0" style={{ color: sourceInfo.color }} />
                      <Typography.Text strong ellipsis className="max-w-[320px]">
                        {title}
                      </Typography.Text>
                      {session.is_active && <Tag color="green">{t.common.live}</Tag>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span>{session.message_count} {t.common.msgs}</span>
                      <span>{session.tool_call_count} {t.common.tools}</span>
                      <span>{timeAgo(session.last_active)}</span>
                    </div>
                    {snippet && (
                      <div className="mt-1">
                        <SnippetHighlight snippet={snippet} />
                      </div>
                    )}
                  </div>
                );
              },
            },
            {
              title: t.sessions.source,
              dataIndex: "source",
              width: 120,
              render: (value: string | null) => <Tag>{value ?? "local"}</Tag>,
            },
            {
              title: t.analytics.model,
              dataIndex: "model",
              width: 180,
              render: (value: string | null) => (
                <Typography.Text className="text-xs" code>
                  {(value ?? t.common.unknown).split("/").pop()}
                </Typography.Text>
              ),
            },
            {
              title: t.sessions.activity,
              key: "activity",
              width: 180,
              render: (_, session: SessionInfo) => (
                <div className="text-sm">
                  <div>{timeAgo(session.last_active)}</div>
                  <Typography.Text type="secondary" className="text-xs">
                    {formatDateTime(session.started_at)}
                  </Typography.Text>
                </div>
              ),
            },
            {
              title: t.sessions.usage,
              key: "usage",
              width: 180,
              render: (_, session: SessionInfo) => (
                <div className="text-sm">
                  <div>{session.message_count} {t.common.msgs}</div>
                  <Typography.Text type="secondary" className="text-xs">
                    {session.tool_call_count} {t.common.tools} · {session.input_tokens + session.output_tokens} {t.sessions.tokens}
                  </Typography.Text>
                </div>
              ),
            },
            {
              title: t.common.delete,
              key: "actions",
              width: 88,
              align: "center",
              render: (_, session: SessionInfo) => (
                <Popconfirm
                  title={t.sessions.deleteConfirm}
                  okText={t.common.delete}
                  cancelText={t.common.cancel}
                  onConfirm={(event) => {
                    event?.stopPropagation();
                    void handleDelete(session.id);
                  }}
                >
                  <Button
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={(event) => event.stopPropagation()}
                    aria-label={t.sessions.deleteSession}
                  />
                </Popconfirm>
              ),
            },
          ]}
        />
      </Card>

      <Drawer
        title={selectedSession?.title || selectedSession?.preview?.slice(0, 80) || t.sessions.untitledSession}
        open={!!selectedSession}
        onClose={() => setSelectedSession(null)}
        width={920}
        destroyOnClose
        extra={selectedSession ? (
          <Popconfirm
            title={t.sessions.deleteConfirm}
            okText={t.common.delete}
            cancelText={t.common.cancel}
            onConfirm={() => handleDelete(selectedSession.id)}
          >
            <Button danger icon={<DeleteOutlined />}>
              {t.common.delete}
            </Button>
          </Popconfirm>
        ) : undefined}
      >
        {selectedSession && (
          <Space direction="vertical" size={16} className="w-full">
            <Descriptions
              bordered
              size="small"
              column={2}
              items={[
                {
                  key: "status",
                  label: t.sessions.status,
                  children: selectedSession.is_active ? <Tag color="green">{t.common.live}</Tag> : <Tag>{t.common.inactive}</Tag>,
                },
                {
                  key: "source",
                  label: t.sessions.source,
                  children: <Tag>{selectedSession.source ?? "local"}</Tag>,
                },
                {
                  key: "model",
                  label: t.analytics.model,
                  children: (
                    <Typography.Text code>
                      {selectedSession.model ?? t.common.unknown}
                    </Typography.Text>
                  ),
                },
                {
                  key: "messages",
                  label: t.sessions.usage,
                  children: `${selectedSession.message_count} ${t.common.msgs} · ${selectedSession.tool_call_count} ${t.common.tools}`,
                },
                {
                  key: "tokens",
                  label: t.sessions.tokens,
                  children: `${selectedSession.input_tokens + selectedSession.output_tokens}`,
                },
                {
                  key: "startedAt",
                  label: t.sessions.startedAt,
                  children: formatDateTime(selectedSession.started_at),
                },
                {
                  key: "lastActive",
                  label: t.sessions.lastActive,
                  children: formatDateTime(selectedSession.last_active),
                },
                {
                  key: "endedAt",
                  label: t.sessions.endedAt,
                  children: formatDateTime(selectedSession.ended_at),
                },
              ]}
            />

            {selectedSnippet && (
              <Alert
                type="info"
                showIcon
                message={t.sessions.details}
                description={<SnippetHighlight snippet={selectedSnippet} />}
              />
            )}

            <Card title={t.sessions.details}>
              {messagesLoading && (
                <div className="flex items-center justify-center py-12">
                  <Spin />
                </div>
              )}

              {!messagesLoading && messagesError && (
                <Alert type="error" showIcon message={messagesError} />
              )}

              {!messagesLoading && !messagesError && messages && messages.length === 0 && (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.sessions.noMessages} />
              )}

              {!messagesLoading && !messagesError && messages && messages.length > 0 && (
                <MessageList messages={messages} highlight={search || undefined} />
              )}
            </Card>
          </Space>
        )}
      </Drawer>
    </Space>
  );
}
