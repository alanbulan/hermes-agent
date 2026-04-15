import {
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
  message,
  type TableProps,
} from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type RoleDefinition } from "@/lib/api";
import { useI18n } from "@/i18n";

interface CreateRoleValues {
  key: string;
  name: string;
  description?: string;
  permissions: string[];
}

interface PermissionGroup {
  scope: string;
  permissions: string[];
}

function formatScope(scope: string): string {
  return scope
    .split(/[_-]/)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
}

function groupPermissions(permissions: string[]): PermissionGroup[] {
  const groups = new Map<string, string[]>();

  for (const permission of permissions) {
    const [scope = "general"] = permission.split(":");
    const bucket = groups.get(scope) ?? [];
    bucket.push(permission);
    groups.set(scope, bucket);
  }

  return Array.from(groups.entries())
    .map(([scope, groupedPermissions]) => ({
      scope,
      permissions: [...groupedPermissions].sort((left, right) => left.localeCompare(right)),
    }))
    .sort((left, right) => left.scope.localeCompare(right.scope));
}

function getRoleSource(role: RoleDefinition): "system" | "custom" {
  return role.is_system || role.source === "system" ? "system" : "custom";
}

export default function RolesPage() {
  const { t } = useI18n();
  const [form] = Form.useForm<CreateRoleValues>();
  const [roles, setRoles] = useState<RoleDefinition[]>([]);
  const [availablePermissions, setAvailablePermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedRole, setSelectedRole] = useState<RoleDefinition | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRoles = useCallback(async (background = false) => {
    if (background) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    setError(null);

    try {
      const response = await api.getRoles();
      setRoles(response.items);
      setAvailablePermissions(
        response.available_permissions.length > 0
          ? response.available_permissions
          : Array.from(
              new Set(response.items.flatMap((item) => item.permissions)),
            ).sort((left, right) => left.localeCompare(right)),
      );
    } catch (err) {
      const nextError = String(err);
      setError(nextError);
      setRoles([]);
      setAvailablePermissions([]);
      if (background) {
        message.error(nextError);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  const permissionGroups = useMemo(
    () => groupPermissions(availablePermissions),
    [availablePermissions],
  );

  const selectedPermissionGroups = useMemo(
    () => groupPermissions(selectedRole?.permissions ?? []),
    [selectedRole],
  );

  const metrics = useMemo(
    () => ({
      total: roles.length,
      system: roles.filter((role) => getRoleSource(role) === "system").length,
      custom: roles.filter((role) => getRoleSource(role) === "custom").length,
      permissions: availablePermissions.length,
    }),
    [availablePermissions.length, roles],
  );

  const handleCreate = async (values: CreateRoleValues) => {
    setCreating(true);
    try {
      await api.createRole({
        key: values.key.trim(),
        name: values.name.trim(),
        description: values.description?.trim() || undefined,
        permissions: values.permissions,
      });
      message.success(t.roles.createSuccess);
      setCreateOpen(false);
      form.resetFields();
      await loadRoles(true);
    } catch (err) {
      message.error(`${t.config.failedToSave}: ${err}`);
    } finally {
      setCreating(false);
    }
  };

  const columns: TableProps<RoleDefinition>["columns"] = [
    {
      title: t.common.name,
      dataIndex: "name",
      key: "name",
      render: (_: unknown, role: RoleDefinition) => {
        const source = getRoleSource(role);
        return (
          <div className="min-w-[220px]">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <Typography.Text strong>{role.name}</Typography.Text>
              <Tag color={source === "system" ? "blue" : "default"}>
                {source === "system" ? t.roles.systemManaged : t.roles.customManaged}
              </Tag>
            </div>
            <Typography.Text code>{role.key}</Typography.Text>
          </div>
        );
      },
    },
    {
      title: t.common.description,
      dataIndex: "description",
      key: "description",
      render: (value?: string | null) => (
        <Typography.Paragraph className="!mb-0 text-sm" ellipsis={{ rows: 2 }}>
          {value || "-"}
        </Typography.Paragraph>
      ),
    },
    {
      title: t.common.permissions,
      key: "permissions",
      width: 280,
      render: (_: unknown, role: RoleDefinition) => (
        <div className="flex min-w-[220px] flex-wrap gap-2">
          {role.permissions.slice(0, 3).map((permission) => (
            <Tag key={permission}>{permission}</Tag>
          ))}
          {role.permissions.length > 3 && (
            <Tag>{`+${role.permissions.length - 3}`}</Tag>
          )}
        </div>
      ),
    },
    {
      title: t.roles.assignedUsers,
      dataIndex: "user_count",
      key: "user_count",
      width: 120,
      render: (value?: number) => value ?? 0,
    },
    {
      title: t.roles.assignedTeams,
      dataIndex: "team_count",
      key: "team_count",
      width: 120,
      render: (value?: number) => value ?? 0,
    },
    {
      title: t.common.actions,
      key: "actions",
      width: 120,
      align: "right",
      render: (_: unknown, role: RoleDefinition) => (
        <Button
          type="link"
          onClick={(event) => {
            event.stopPropagation();
            setSelectedRole(role);
          }}
        >
          {t.common.view}
        </Button>
      ),
    },
  ];

  return (
    <Space direction="vertical" size={16} className="w-full">
      <Card>
        <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <Typography.Title level={4} className="!mb-1">
              {t.roles.title}
            </Typography.Title>
            <Typography.Text type="secondary">{t.roles.description}</Typography.Text>
          </div>

          <Space wrap>
            <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void loadRoles(true)}>
              {t.common.refresh}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setCreateOpen(true)}
            >
              {t.roles.createRole}
            </Button>
          </Space>
        </div>

        <Row gutter={[16, 16]} className="mt-4">
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.roles.title} value={metrics.total} prefix={<SafetyCertificateOutlined />} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.roles.systemManaged} value={metrics.system} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.roles.customManaged} value={metrics.custom} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.roles.permissionsCatalog} value={metrics.permissions} />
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
            <Button size="small" onClick={() => void loadRoles()}>
              {t.common.retry}
            </Button>
          }
        />
      )}

      <Card title={t.roles.title} extra={<Tag>{roles.length}</Tag>}>
        <Table
          rowKey="key"
          loading={loading || refreshing}
          dataSource={roles}
          columns={columns}
          scroll={{ x: 1100 }}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t.roles.noRoles}
              />
            ),
          }}
          onRow={(record) => ({
            onClick: () => setSelectedRole(record),
            style: { cursor: "pointer" },
          })}
        />
      </Card>

      <Drawer
        title={selectedRole?.name ?? t.roles.title}
        open={!!selectedRole}
        onClose={() => setSelectedRole(null)}
        width={820}
        destroyOnClose
      >
        {selectedRole && (
          <Space direction="vertical" size={16} className="w-full">
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label={t.common.name}>{selectedRole.name}</Descriptions.Item>
              <Descriptions.Item label={t.common.source}>
                <Tag color={getRoleSource(selectedRole) === "system" ? "blue" : "default"}>
                  {getRoleSource(selectedRole) === "system"
                    ? t.roles.systemManaged
                    : t.roles.customManaged}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t.common.key}>
                <Typography.Text code>{selectedRole.key}</Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label={t.common.permissions}>
                {selectedRole.permissions.length}
              </Descriptions.Item>
              <Descriptions.Item label={t.roles.assignedUsers}>
                {selectedRole.user_count ?? 0}
              </Descriptions.Item>
              <Descriptions.Item label={t.roles.assignedTeams}>
                {selectedRole.team_count ?? 0}
              </Descriptions.Item>
              <Descriptions.Item label={t.common.description} span={2}>
                {selectedRole.description || "-"}
              </Descriptions.Item>
            </Descriptions>

            {selectedPermissionGroups.map((group) => (
              <Card
                key={group.scope}
                size="small"
                title={`${formatScope(group.scope)} (${group.permissions.length})`}
              >
                <div className="flex flex-wrap gap-2">
                  {group.permissions.map((permission) => (
                    <Tag key={permission}>{permission}</Tag>
                  ))}
                </div>
              </Card>
            ))}
          </Space>
        )}
      </Drawer>

      <Drawer
        title={t.roles.createRole}
        open={createOpen}
        onClose={() => {
          setCreateOpen(false);
          form.resetFields();
        }}
        width={720}
        destroyOnClose
      >
        <Space direction="vertical" size={16} className="w-full">
          <Alert type="info" showIcon message={t.roles.createDescription} />

          <Form<CreateRoleValues>
            form={form}
            layout="vertical"
            initialValues={{ permissions: [] }}
            onFinish={(values) => {
              void handleCreate(values);
            }}
          >
            <Row gutter={[16, 0]}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="key"
                  label={t.common.key}
                  rules={[
                    { required: true, message: t.roles.keyRequired },
                    { pattern: /^[a-z0-9_]+$/, message: t.roles.keyPattern },
                  ]}
                >
                  <Input placeholder={t.roles.keyPlaceholder} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="name"
                  label={t.common.name}
                  rules={[{ required: true, message: t.roles.nameRequired }]}
                >
                  <Input placeholder={t.roles.namePlaceholder} />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item name="description" label={t.common.description}>
              <Input.TextArea rows={3} placeholder={t.roles.descriptionPlaceholder} />
            </Form.Item>

            <Form.Item
              name="permissions"
              label={t.common.permissions}
              rules={[{ required: true, type: "array", min: 1, message: t.roles.permissionsRequired }]}
            >
              <Checkbox.Group className="w-full">
                <Space direction="vertical" size={20} className="w-full">
                  {permissionGroups.map((group) => (
                    <Card key={group.scope} size="small" title={formatScope(group.scope)}>
                      <div className="grid gap-2 md:grid-cols-2">
                        {group.permissions.map((permission) => (
                          <Checkbox key={permission} value={permission}>
                            {permission}
                          </Checkbox>
                        ))}
                      </div>
                    </Card>
                  ))}
                </Space>
              </Checkbox.Group>
            </Form.Item>

            <Button type="primary" htmlType="submit" icon={<PlusOutlined />} loading={creating}>
              {creating ? t.common.creating : t.common.create}
            </Button>
          </Form>
        </Space>
      </Drawer>
    </Space>
  );
}
