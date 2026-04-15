import { CopyOutlined, DisconnectOutlined, LinkOutlined, LoginOutlined, ReloadOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, List, Space, Spin, Tag, Tooltip, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { ShieldCheck, ShieldOff, Terminal } from "lucide-react";
import { api, type OAuthProvider } from "@/lib/api";
import { OAuthLoginModal } from "@/components/OAuthLoginModal";
import { useI18n } from "@/i18n";

interface Props {
  onError?: (message: string) => void;
  onSuccess?: (message: string) => void;
}

function formatExpiresAt(expiresAt: string | null | undefined, expiresInTemplate: string): string | null {
  if (!expiresAt) return null;

  try {
    const date = new Date(expiresAt);
    if (Number.isNaN(date.getTime())) return null;

    const diff = date.getTime() - Date.now();
    if (diff < 0) return "expired";

    const minutes = Math.floor(diff / 60_000);
    if (minutes < 60) return expiresInTemplate.replace("{time}", `${minutes}m`);

    const hours = Math.floor(minutes / 60);
    if (hours < 24) return expiresInTemplate.replace("{time}", `${hours}h`);

    const days = Math.floor(hours / 24);
    return expiresInTemplate.replace("{time}", `${days}d`);
  } catch {
    return null;
  }
}

export function OAuthProvidersCard({ onError, onSuccess }: Props) {
  const [providers, setProviders] = useState<OAuthProvider[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loginFor, setLoginFor] = useState<OAuthProvider | null>(null);
  const { t } = useI18n();

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const refresh = useCallback(() => {
    setLoading(true);
    api
      .getOAuthProviders()
      .then((resp) => setProviders(resp.providers))
      .catch((err) => onErrorRef.current?.(`Failed to load providers: ${err}`))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleCopy = async (provider: OAuthProvider) => {
    try {
      await navigator.clipboard.writeText(provider.cli_command);
      setCopiedId(provider.id);
      onSuccess?.(`Copied: ${provider.cli_command}`);
      window.setTimeout(() => setCopiedId((current) => (current === provider.id ? null : current)), 1500);
    } catch {
      onError?.("Clipboard write failed — copy the command manually");
    }
  };

  const handleDisconnect = async (provider: OAuthProvider) => {
    setBusyId(provider.id);
    try {
      await api.disconnectOAuthProvider(provider.id);
      onSuccess?.(`${provider.name} ${t.oauth.disconnect.toLowerCase()}ed`);
      refresh();
    } catch (err) {
      onError?.(`${t.oauth.disconnect} failed: ${err}`);
    } finally {
      setBusyId(null);
    }
  };

  const connectedCount = providers?.filter((provider) => provider.status.logged_in).length ?? 0;
  const totalCount = providers?.length ?? 0;

  return (
    <Card
      title={t.oauth.providerLogins}
      extra={
        <Button icon={<ReloadOutlined />} onClick={refresh} loading={loading}>
          {t.common.refresh}
        </Button>
      }
    >
      <Space direction="vertical" size={16} className="w-full">
        <Alert
          type="info"
          showIcon
          message={t.oauth.description.replace("{connected}", String(connectedCount)).replace("{total}", String(totalCount))}
        />

        {loading && providers === null ? (
          <div className="flex items-center justify-center py-12">
            <Spin size="large" />
          </div>
        ) : providers && providers.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.oauth.noProviders} />
        ) : (
          <List
            itemLayout="vertical"
            dataSource={providers ?? []}
            renderItem={(provider) => {
              const expiresLabel = formatExpiresAt(provider.status.expires_at, t.oauth.expiresIn);
              const busy = busyId === provider.id;

              return (
                <List.Item
                  key={provider.id}
                  actions={[
                    provider.docs_url ? (
                      <Tooltip key="docs" title={`Open ${provider.name} docs`}>
                        <a href={provider.docs_url} target="_blank" rel="noreferrer">
                          <Button icon={<LinkOutlined />} />
                        </a>
                      </Tooltip>
                    ) : null,
                    !provider.status.logged_in && provider.flow !== "external" ? (
                      <Button key="login" type="primary" icon={<LoginOutlined />} onClick={() => setLoginFor(provider)}>
                        {t.oauth.login}
                      </Button>
                    ) : null,
                    !provider.status.logged_in ? (
                      <Button key="copy" icon={<CopyOutlined />} onClick={() => void handleCopy(provider)}>
                        {copiedId === provider.id ? t.oauth.copied : t.oauth.cli}
                      </Button>
                    ) : null,
                    provider.status.logged_in && provider.flow !== "external" ? (
                      <Button key="disconnect" danger icon={<DisconnectOutlined />} loading={busy} onClick={() => void handleDisconnect(provider)}>
                        {t.oauth.disconnect}
                      </Button>
                    ) : null,
                  ].filter(Boolean)}
                >
                  <div className="flex items-start gap-3">
                    {provider.status.logged_in ? (
                      <ShieldCheck className="mt-1 h-5 w-5 text-emerald-600" />
                    ) : (
                      <ShieldOff className="mt-1 h-5 w-5 text-slate-400" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <Typography.Text strong>{provider.name}</Typography.Text>
                        <Tag>{t.oauth.flowLabels[provider.flow]}</Tag>
                        {provider.status.logged_in && <Tag color="green">{t.oauth.connected}</Tag>}
                        {expiresLabel === "expired" && <Tag color="red">{t.oauth.expired}</Tag>}
                        {expiresLabel && expiresLabel !== "expired" && <Tag color="blue">{expiresLabel}</Tag>}
                      </div>

                      {provider.status.logged_in && provider.status.token_preview ? (
                        <Typography.Text type="secondary" className="block text-xs">
                          token <Typography.Text code>{provider.status.token_preview}</Typography.Text>
                          {provider.status.source_label ? ` · ${provider.status.source_label}` : ""}
                        </Typography.Text>
                      ) : (
                        <Typography.Text type="secondary" className="block text-xs">
                          {t.oauth.notConnected.split("{command}")[0]}
                          <Typography.Text code>{provider.cli_command}</Typography.Text>
                          {t.oauth.notConnected.split("{command}")[1]}
                        </Typography.Text>
                      )}

                      {provider.flow === "external" && provider.status.logged_in && (
                        <Tag className="mt-2" icon={<Terminal className="inline h-3 w-3" />}>
                          {t.oauth.managedExternally}
                        </Tag>
                      )}

                      {provider.status.error && (
                        <Alert type="error" showIcon className="mt-3" message={provider.status.error} />
                      )}
                    </div>
                  </div>
                </List.Item>
              );
            }}
          />
        )}
      </Space>

      {loginFor && (
        <OAuthLoginModal
          provider={loginFor}
          onClose={() => {
            setLoginFor(null);
            refresh();
          }}
          onSuccess={(message) => onSuccess?.(message)}
          onError={(message) => onError?.(message)}
        />
      )}
    </Card>
  );
}
