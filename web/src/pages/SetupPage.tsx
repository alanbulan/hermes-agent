import { LockOutlined, SafetyCertificateOutlined, UserOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Form, Input, Space, Typography } from "antd";
import { useMemo, useState } from "react";
import { useAuth } from "@/lib/auth";

interface SetupValues {
  username: string;
  display_name?: string;
  password: string;
  confirmPassword: string;
}

export default function SetupPage() {
  const { bootstrap, setupAdmin } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recommendedUsername = useMemo(() => bootstrap?.default_username || "admin", [bootstrap?.default_username]);

  return (
    <div className="enterprise-login-bg min-h-screen px-6 py-10">
      <div className="mx-auto flex min-h-[calc(100vh-5rem)] max-w-6xl items-center">
        <div className="grid w-full gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <Card bordered={false} className="shadow-xl">
            <Space direction="vertical" size={20} className="w-full">
              <div>
                <Typography.Text type="secondary">Initial security setup</Typography.Text>
                <Typography.Title level={2} className="!mb-2 !mt-2">
                  Create the first enterprise administrator
                </Typography.Title>
                <Typography.Paragraph type="secondary" className="!mb-0">
                  This console is not initialized yet. Create the first admin account to replace bootstrap access and unlock the enterprise overview.
                </Typography.Paragraph>
              </div>

              {error ? <Alert type="error" showIcon message={error} /> : null}

              <Form<SetupValues>
                layout="vertical"
                initialValues={{ username: recommendedUsername }}
                onFinish={async (values) => {
                  setSubmitting(true);
                  setError(null);
                  try {
                    if (!bootstrap?.setup_token) {
                      throw new Error("Setup token unavailable. Refresh the page and try again.");
                    }
                    await setupAdmin({
                      setup_token: bootstrap.setup_token,
                      username: values.username.trim(),
                      display_name: values.display_name?.trim(),
                      password: values.password,
                    });
                  } catch (nextError) {
                    setError(nextError instanceof Error ? nextError.message : "Failed to create the initial administrator.");
                  } finally {
                    setSubmitting(false);
                  }
                }}
              >
                <Form.Item
                  label="Admin username"
                  name="username"
                  rules={[
                    { required: true, message: "Enter an admin username" },
                    { min: 3, message: "Use at least 3 characters" },
                  ]}
                >
                  <Input prefix={<UserOutlined />} autoComplete="username" placeholder={recommendedUsername} />
                </Form.Item>

                <Form.Item label="Display name" name="display_name">
                  <Input prefix={<SafetyCertificateOutlined />} autoComplete="name" placeholder="Platform Administrator" />
                </Form.Item>

                <Form.Item
                  label="Password"
                  name="password"
                  rules={[
                    { required: true, message: "Enter a password" },
                    { min: 12, message: "Use at least 12 characters" },
                  ]}
                  extra="Use a strong password for the first platform administrator."
                >
                  <Input.Password prefix={<LockOutlined />} autoComplete="new-password" placeholder="At least 12 characters" />
                </Form.Item>

                <Form.Item
                  label="Confirm password"
                  name="confirmPassword"
                  dependencies={["password"]}
                  rules={[
                    { required: true, message: "Confirm the password" },
                    ({ getFieldValue }) => ({
                      validator(_, value) {
                        if (!value || getFieldValue("password") === value) {
                          return Promise.resolve();
                        }
                        return Promise.reject(new Error("Passwords do not match"));
                      },
                    }),
                  ]}
                >
                  <Input.Password prefix={<LockOutlined />} autoComplete="new-password" placeholder="Re-enter the password" />
                </Form.Item>

                <Button block type="primary" htmlType="submit" loading={submitting}>
                  Create administrator and continue
                </Button>
              </Form>
            </Space>
          </Card>

          <div className="flex flex-col gap-6">
            <Card bordered={false} className="shadow-lg">
              <Space align="start" size={12}>
                <div className="enterprise-feature-icon bg-blue-50 text-blue-600">
                  <SafetyCertificateOutlined />
                </div>
                <div>
                  <Typography.Title level={5} className="!mb-1">
                    Secure first-run flow
                  </Typography.Title>
                  <Typography.Paragraph type="secondary" className="!mb-0">
                    The frontend expects the backend to disable fallback bootstrap credentials after successful setup and immediately issue an authenticated admin session.
                  </Typography.Paragraph>
                </div>
              </Space>
            </Card>

            <Card bordered={false} className="shadow-lg">
              <Typography.Title level={5}>What happens next</Typography.Title>
              <ul className="enterprise-setup-list">
                <li>The first administrator becomes a platform admin.</li>
                <li>The console should redirect into the enterprise overview after setup.</li>
                <li>All later admin creation continues through Access Control.</li>
              </ul>
            </Card>

            <Card bordered={false} className="shadow-lg">
              <Typography.Title level={5}>Backend contract</Typography.Title>
              <Typography.Paragraph type="secondary" className="!mb-0">
                Required endpoints: <Typography.Text code>/api/auth/bootstrap</Typography.Text> should return <Typography.Text code>setup_required</Typography.Text> when no admin is initialized, and <Typography.Text code>/api/auth/setup</Typography.Text> should create the first admin, clear bootstrap mode, and return the authenticated user payload.
              </Typography.Paragraph>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
