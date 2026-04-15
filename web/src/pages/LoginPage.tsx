import { Alert, Button, Card, Form, Input, Space, Typography } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { useState } from "react";
import { useAuth } from "@/lib/auth";

export default function LoginPage() {
  const { login } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="min-h-screen enterprise-login-bg flex items-center justify-center p-6">
      <Card className="w-full max-w-md shadow-xl" bordered={false}>
        <Space direction="vertical" size={20} className="w-full">
          <div>
            <Typography.Title level={3} className="!mb-1">Hermes Enterprise Console</Typography.Title>
            <Typography.Text type="secondary">企业控制台登录</Typography.Text>
          </div>

          {error && <Alert type="error" showIcon message={error} />}

          <Form
            layout="vertical"
            onFinish={async (values) => {
              setLoading(true);
              setError(null);
              try {
                await login(values.username, values.password);
              } catch (e) {
                setError(e instanceof Error ? e.message : "登录失败");
              } finally {
                setLoading(false);
              }
            }}
          >
            <Form.Item label="用户名" name="username" rules={[{ required: true, message: "请输入用户名" }]}>
              <Input prefix={<UserOutlined />} placeholder="admin" autoComplete="username" />
            </Form.Item>
            <Form.Item label="密码" name="password" rules={[{ required: true, message: "请输入密码" }]}>
              <Input.Password prefix={<LockOutlined />} placeholder="请输入密码" autoComplete="current-password" />
            </Form.Item>
            <Button block type="primary" htmlType="submit" loading={loading}>登录企业控制台</Button>
          </Form>
        </Space>
      </Card>
    </div>
  );
}
