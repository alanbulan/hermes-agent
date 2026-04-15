import {
  ApartmentOutlined,
  PlusOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Drawer,
  Empty,
  Form,
  Input,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
  message,
  type TableProps,
} from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type AdminUser, type RoleDefinition, type TeamSummary } from "@/lib/api";
import { useI18n } from "@/i18n";

interface CreateTeamValues {
  key: string;
  name: string;
  description?: string;
  role_keys?: string[];
  member_user_ids?: string[];
}

function formatDateTime(timestamp?: number | null): string {
  if (!timestamp) return "-";
  return new Date(timestamp * 1000).toLocaleString();
}

function displayUser(user: Pick<AdminUser, "display_name" | "username">): string {
  return user.display_name || user.username;
}

export default function TeamsPage() {
  const { t } = useI18n();
  const [form] = Form.useForm<CreateTeamValues>();
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [availableRoles, setAvailableRoles] = useState<RoleDefinition[]>([]);
  const [availableUsers, setAvailableUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedTeam, setSelectedTeam] = useState<TeamSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTeams = useCallback(async (background = false) => {
    if (background) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    setError(null);

    try {
      const response = await api.getTeams();
      setTeams(response.items);
      setAvailableRoles(response.available_roles);
      setAvailableUsers(response.available_users);
    } catch (err) {
      const nextError = String(err);
      setError(nextError);
      setTeams([]);
      setAvailableRoles([]);
      setAvailableUsers([]);
      if (background) {
        message.error(nextError);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  const metrics = useMemo(
    () => ({
      total: teams.length,
      members: teams.reduce((sum, team) => sum + team.member_count, 0),
      roleBindings: teams.reduce((sum, team) => sum + team.roles.length, 0),
      availableUsers: availableUsers.length,
    }),
    [availableUsers.length, teams],
  );

  const roleOptions = useMemo(
    () => availableRoles.map((role) => ({ label: role.name, value: role.key })),
    [availableRoles],
  );

  const userOptions = useMemo(
    () =>
      availableUsers.map((user) => ({
        label: `${displayUser(user)} (${user.username})`,
        value: user.id,
      })),
    [availableUsers],
  );

  const handleCreate = async (values: CreateTeamValues) => {
    setCreating(true);
    try {
      await api.createTeam({
        key: values.key.trim(),
        name: values.name.trim(),
        description: values.description?.trim() || undefined,
        role_keys: values.role_keys ?? [],
        member_user_ids: values.member_user_ids ?? [],
      });
      message.success(t.teams.createSuccess);
      setCreateOpen(false);
      form.resetFields();
      await loadTeams(true);
    } catch (err) {
      message.error(`${t.config.failedToSave}: ${err}`);
    } finally {
      setCreating(false);
    }
  };

  const columns: TableProps<TeamSummary>["columns"] = [
    {
      title: t.common.name,
      dataIndex: "name",
      key: "name",
      render: (_: unknown, team: TeamSummary) => (
        <div className="min-w-[220px]">
          <Typography.Text strong>{team.name}</Typography.Text>
          <div className="mt-1">
            <Typography.Text code>{team.key}</Typography.Text>
          </div>
        </div>
      ),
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
      title: t.common.roles,
      key: "roles",
      width: 260,
      render: (_: unknown, team: TeamSummary) => (
        <div className="flex min-w-[220px] flex-wrap gap-2">
          {team.roles.length > 0 ? (
            team.roles.map((role) => <Tag key={role.key}>{role.name}</Tag>)
          ) : (
            <Typography.Text type="secondary">-</Typography.Text>
          )}
        </div>
      ),
    },
    {
      title: t.common.members,
      key: "members",
      width: 220,
      render: (_: unknown, team: TeamSummary) => (
        <div>
          <div>{team.member_count}</div>
          <Typography.Text type="secondary" className="text-xs">
            {team.members_preview.slice(0, 2).map((member) => member.display_name || member.username).join(", ") || t.teams.emptyMembers}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: t.common.updatedAt,
      dataIndex: "updated_at",
      key: "updated_at",
      width: 180,
      render: (value?: number | null) => formatDateTime(value),
    },
    {
      title: t.common.actions,
      key: "actions",
      width: 120,
      align: "right",
      render: (_: unknown, team: TeamSummary) => (
        <Button
          type="link"
          onClick={(event) => {
            event.stopPropagation();
            setSelectedTeam(team);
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
              {t.teams.title}
            </Typography.Title>
            <Typography.Text type="secondary">{t.teams.description}</Typography.Text>
          </div>

          <Space wrap>
            <Button icon={<ReloadOutlined />} loading={refreshing} onClick={() => void loadTeams(true)}>
              {t.common.refresh}
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              {t.teams.createTeam}
            </Button>
          </Space>
        </div>

        <Row gutter={[16, 16]} className="mt-4">
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.teams.title} value={metrics.total} prefix={<ApartmentOutlined />} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.teams.totalMembers} value={metrics.members} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.teams.roleBindings} value={metrics.roleBindings} />
            </Card>
          </Col>
          <Col xs={24} md={12} xl={6}>
            <Card size="small">
              <Statistic title={t.teams.availableUsers} value={metrics.availableUsers} />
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
            <Button size="small" onClick={() => void loadTeams()}>
              {t.common.retry}
            </Button>
          }
        />
      )}

      <Card title={t.teams.title} extra={<Tag>{teams.length}</Tag>}>
        <Table
          rowKey="id"
          loading={loading || refreshing}
          dataSource={teams}
          columns={columns}
          scroll={{ x: 1120 }}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.teams.noTeams} />,
          }}
          onRow={(record) => ({
            onClick: () => setSelectedTeam(record),
            style: { cursor: "pointer" },
          })}
        />
      </Card>

      <Drawer
        title={selectedTeam?.name ?? t.teams.title}
        open={!!selectedTeam}
        onClose={() => setSelectedTeam(null)}
        width={820}
        destroyOnClose
      >
        {selectedTeam && (
          <Space direction="vertical" size={16} className="w-full">
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label={t.common.name}>{selectedTeam.name}</Descriptions.Item>
              <Descriptions.Item label={t.common.key}>
                <Typography.Text code>{selectedTeam.key}</Typography.Text>
              </Descriptions.Item>
              <Descriptions.Item label={t.common.members}>{selectedTeam.member_count}</Descriptions.Item>
              <Descriptions.Item label={t.common.updatedAt}>
                {formatDateTime(selectedTeam.updated_at)}
              </Descriptions.Item>
              <Descriptions.Item label={t.common.description} span={2}>
                {selectedTeam.description || "-"}
              </Descriptions.Item>
            </Descriptions>

            <Card size="small" title={t.teams.assignedRoles}>
              <div className="flex flex-wrap gap-2">
                {selectedTeam.roles.length > 0 ? (
                  selectedTeam.roles.map((role) => <Tag key={role.key}>{role.name}</Tag>)
                ) : (
                  <Typography.Text type="secondary">-</Typography.Text>
                )}
              </div>
            </Card>

            <Card size="small" title={t.teams.membersPreview}>
              {selectedTeam.members_preview.length > 0 ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {selectedTeam.members_preview.map((member) => (
                    <Card key={member.user_id} size="small">
                      <Typography.Text strong>{member.display_name || member.username}</Typography.Text>
                      <div className="mt-1">
                        <Typography.Text type="secondary">@{member.username}</Typography.Text>
                      </div>
                      {member.role && (
                        <div className="mt-2">
                          <Tag>{member.role}</Tag>
                        </div>
                      )}
                    </Card>
                  ))}
                </div>
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.teams.emptyMembers} />
              )}
            </Card>
          </Space>
        )}
      </Drawer>

      <Drawer
        title={t.teams.createTeam}
        open={createOpen}
        onClose={() => {
          setCreateOpen(false);
          form.resetFields();
        }}
        width={720}
        destroyOnClose
      >
        <Space direction="vertical" size={16} className="w-full">
          <Alert type="info" showIcon message={t.teams.createDescription} />

          <Form<CreateTeamValues>
            form={form}
            layout="vertical"
            initialValues={{ role_keys: [], member_user_ids: [] }}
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
                    { required: true, message: t.teams.keyRequired },
                    { pattern: /^[a-z0-9_]+$/, message: t.teams.keyPattern },
                  ]}
                >
                  <Input placeholder={t.teams.keyPlaceholder} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="name"
                  label={t.common.name}
                  rules={[{ required: true, message: t.teams.nameRequired }]}
                >
                  <Input placeholder={t.teams.namePlaceholder} />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item name="description" label={t.common.description}>
              <Input.TextArea rows={3} placeholder={t.teams.descriptionPlaceholder} />
            </Form.Item>

            <Form.Item name="role_keys" label={t.common.roles}>
              <Select
                mode="multiple"
                allowClear
                options={roleOptions}
                placeholder={t.teams.rolesPlaceholder}
              />
            </Form.Item>

            <Form.Item name="member_user_ids" label={t.common.members}>
              <Select
                mode="multiple"
                allowClear
                options={userOptions}
                placeholder={t.teams.membersPlaceholder}
              />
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
