import { Card, Descriptions, Drawer, Space, Table, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import { api, type AuditEvent } from "@/lib/api";

export default function AuditPage() {
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<AuditEvent | null>(null);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        const resp = await api.getAuditEvents();
        setItems(resp.items);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <Typography.Title level={4} className="!mb-1">审计日志</Typography.Title>
        <Typography.Text type="secondary">记录管理员登录、配置修改、密钥查看、Cron 和技能变更等敏感操作。</Typography.Text>
      </Card>

      <Card>
        <Table
          rowKey="id"
          loading={loading}
          dataSource={items}
          onRow={(record) => ({ onClick: () => setSelected(record) })}
          columns={[
            { title: "时间", dataIndex: "created_at", render: (v: number) => new Date(v * 1000).toLocaleString() },
            { title: "操作者", render: (_, row) => row.actor_display_name || row.actor_username || "system" },
            { title: "动作", dataIndex: "action", render: (v: string) => <Tag color="purple">{v}</Tag> },
            { title: "资源类型", dataIndex: "resource_type" },
            { title: "资源ID", dataIndex: "resource_id", ellipsis: true },
            { title: "IP", dataIndex: "ip_address", render: (v?: string | null) => v || "-" },
          ]}
          pagination={{ pageSize: 20 }}
        />
      </Card>

      <Drawer title="审计事件详情" open={!!selected} onClose={() => setSelected(null)} width={720}>
        {selected && (
          <Descriptions bordered column={1} size="small">
            <Descriptions.Item label="事件ID">{selected.id}</Descriptions.Item>
            <Descriptions.Item label="动作">{selected.action}</Descriptions.Item>
            <Descriptions.Item label="资源类型">{selected.resource_type}</Descriptions.Item>
            <Descriptions.Item label="资源ID">{selected.resource_id || "-"}</Descriptions.Item>
            <Descriptions.Item label="操作者">{selected.actor_display_name || selected.actor_username || "system"}</Descriptions.Item>
            <Descriptions.Item label="IP">{selected.ip_address || "-"}</Descriptions.Item>
            <Descriptions.Item label="时间">{new Date(selected.created_at * 1000).toLocaleString()}</Descriptions.Item>
            <Descriptions.Item label="详情">
              <pre className="enterprise-pre">{JSON.stringify(selected.detail ?? {}, null, 2)}</pre>
            </Descriptions.Item>
          </Descriptions>
        )}
      </Drawer>
    </Space>
  );
}
