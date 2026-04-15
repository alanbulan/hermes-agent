import { Button, Card, Form, Input, Modal, Select, Space, Table, Tag, Typography, message } from "antd";
import { useEffect, useState } from "react";
import { api, type AdminUser } from "@/lib/api";

const ROLE_OPTIONS = [
  { label: "Platform Admin", value: "platform_admin" },
  { label: "Org Admin", value: "org_admin" },
  { label: "Operator", value: "operator" },
  { label: "Analyst", value: "analyst" },
  { label: "Viewer", value: "viewer" },
];

export default function AdminUsersPage() {
  const [items, setItems] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();

  const load = async () => {
    setLoading(true);
    try {
      const resp = await api.getAdminUsers();
      setItems(resp.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <Space className="w-full justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">管理员与访问控制</Typography.Title>
            <Typography.Text type="secondary">管理本地管理员账号和控制台访问角色。</Typography.Text>
          </div>
          <Button type="primary" onClick={() => setOpen(true)}>新增管理员</Button>
        </Space>
      </Card>

      <Card>
        <Table
          rowKey="id"
          loading={loading}
          dataSource={items}
          pagination={false}
          columns={[
            { title: "用户名", dataIndex: "username" },
            { title: "显示名", dataIndex: "display_name" },
            { title: "角色", dataIndex: "role", render: (value: string) => <Tag color="blue">{value}</Tag> },
            { title: "状态", dataIndex: "is_active", render: (v: number) => (v ? <Tag color="green">启用</Tag> : <Tag>禁用</Tag>) },
            { title: "最近登录", dataIndex: "last_login_at", render: (v: number | null) => (v ? new Date(v * 1000).toLocaleString() : "-" ) },
            { title: "创建时间", dataIndex: "created_at", render: (v: number) => new Date(v * 1000).toLocaleString() },
          ]}
        />
      </Card>

      <Modal
        title="新增管理员"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        destroyOnClose
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={async (values) => {
            await api.createAdminUser(values);
            message.success("管理员创建成功");
            setOpen(false);
            form.resetFields();
            await load();
          }}
        >
          <Form.Item name="username" label="用户名" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="display_name" label="显示名">
            <Input />
          </Form.Item>
          <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 8 }]}>
            <Input.Password />
          </Form.Item>
          <Form.Item name="role" label="角色" initialValue="viewer" rules={[{ required: true }]}>
            <Select options={ROLE_OPTIONS} />
          </Form.Item>
        </Form>
      </Modal>
    </Space>
  );
}
