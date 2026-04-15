# Context

你要把 `/Users/mac/dev/hermes` 从一个偏开源/本地管理面板风格的项目，升级成一个 **单组织内网部署、面向 B 端团队内部使用的完整企业版**。当前项目已经有可复用的核心能力：Python agent/gateway、配置管理、日志、会话、Cron、技能、OpenAI-compatible API、React/Vite Web 控制台；但 Web 层仍然是本地工具面板定位，不是标准企业后台。

本次已确认的方向：
- 从第一阶段就按“完整企业版”推进，而不是只做 UI 美化
- 部署形态先按 **单组织内网** 设计，不做 SaaS 多租户
- 前端采用 **Ant Design** 作为企业 UI 基础体系
- 登录方式第一版先做 **本地管理员登录**，SSO 放到下一阶段

目标不是重写 Hermes 核心，而是 **保留现有能力内核，重建企业级控制台、认证授权和治理层**。

## Recommended approach

### 1. 总体架构：保留核心，重做管理层

保留以下现有基础，不做推倒重来：
- Agent / gateway / provider / cron / skills 核心逻辑
- 现有 Web API 能力和配置/环境变量存取逻辑
- 现有 SQLite 状态库，先作为单组织内网版本的持久化基础

重点改造两层：
1. **后端管理层**：把当前 `hermes_cli/web_server.py` 从“本地 dashboard server”提升为“企业管理 API”
2. **前端控制台**：把当前 `web/` 从 stylized dashboard 升级为标准企业后台

### 2. 后端实施方向

#### 2.1 认证与会话

第一版不要继续依赖当前的临时 session token 注入方案；改成真正的后台认证：
- 新增本地管理员账号体系
- 密码哈希存储（Argon2 或 bcrypt）
- 服务端持久化登录会话（cookie/session 或签名 token + server-side session）
- 对所有敏感接口做统一鉴权与权限校验

当前要替换/重构的关键位置：
- `hermes_cli/web_server.py` — 当前 `/api/*` 中间件基于 `_SESSION_TOKEN` 做保护
- `web/src/lib/api.ts` — 当前自动注入 `window.__HERMES_SESSION_TOKEN__`

#### 2.2 权限模型与企业数据模型

虽然部署形态先是单组织，但数据模型从一开始就要为团队协作设计：
- `admin_users`
- `roles`
- `user_roles`
- `teams`
- `team_members`
- `audit_events`
- `api_tokens` / service tokens
- `auth_sessions`

建议角色先定义为：
- platform_admin
- org_admin
- operator
- analyst
- viewer

第一版无需做复杂 ABAC，但要把接口权限边界建立起来，尤其是：
- 配置修改
- 环境变量查看/修改/显示明文
- Cron 创建/暂停/触发/删除
- Skills 开关
- 会话删除

#### 2.3 审计日志

企业版必须补上“谁在什么时候做了什么”：
- 登录/登出
- 配置修改
- 密钥新增/删除/明文查看
- Cron 变更
- 技能启停
- 会话删除
- 管理员创建/角色变更

审计事件先落 SQLite；后续如果需要再加外部导出。

#### 2.4 服务端代码组织

不要继续把所有管理 API 堆在一个文件里。建议保留 `hermes_cli/web_server.py` 作为入口，但把业务拆成新的模块（目录名可在实现时确定），至少拆成：
- auth
- users
- roles/permissions
- audit
- config/env
- sessions/logs
- cron/skills

### 3. 前端实施方向

#### 3.1 企业 UI 体系

采用 **Ant Design**，不再继续扩大当前手写 `components/ui/*` 体系作为主组件系统。

建议策略：
- 以 `antd` 为主组件基础（Layout、Menu、Table、Form、Drawer、Modal、Tabs、Descriptions、Result、Tag 等）
- 现有 `web/src/components/ui/*` 不必一次性删除，可在迁移过程中逐页替换
- 保留少量 Tailwind 用于局部布局微调，但不再让它承担整套企业组件体系

需要优先改动：
- `web/package.json`
- `web/src/main.tsx`
- `web/src/App.tsx`
- `web/src/index.css`

#### 3.2 应用壳子与信息架构

当前 `web/src/App.tsx` 是顶部横向导航，不符合企业后台常见工作流。应重做为：
- 左侧侧边栏导航
- 顶部 Header（当前用户、语言、系统状态、快捷操作）
- 面包屑
- 页面标题与操作区
- 标准内容区（表格/筛选/详情抽屉）

推荐一级导航结构：
- Dashboard
- Sessions
- Logs & Analytics
- Automations（Cron）
- Skills & Toolsets
- Config Center
- Secrets / Providers
- Access Control（Users / Teams / Roles）
- Audit Log
- System

#### 3.3 页面迁移顺序

按下面顺序做，能最快形成企业版闭环：
1. 登录页 + 企业后台壳子
2. Dashboard（状态总览）
3. Sessions
4. Logs / Analytics
5. Config Center
6. Secrets / Providers
7. Cron
8. Skills / Toolsets
9. Users / Teams / Roles（新增）
10. Audit Log（新增）

### 4. 中文汉化方向

当前项目已有基础 i18n，但只是轻量级实现：
- `web/src/i18n/context.tsx`
- `web/src/i18n/en.ts`
- `web/src/i18n/zh.ts`

建议保留这套基础结构，先不引入更重的 i18n 框架；但要做一次完整汉化治理：
- 新版后台默认语言改为 `zh-CN`
- 所有页面、弹窗、空状态、错误文案、表格列名、操作文案补齐中文
- 统一术语（会话 / 技能 / 工具集 / 定时任务 / 配置 / 密钥 / 审计 / 角色 / 团队）
- 保留英文作为 fallback

### 5. 持久化策略

当前 `hermes_state.py` 已有 `SessionDB` 和 `sessions.user_id` 字段，可作为企业版数据层起点。

建议第一版继续用 SQLite，但要求：
- 为新增管理员/团队/审计表做明确 migration
- 不破坏现有 session/message/FTS 能力
- 给未来切换 Postgres 预留边界（先从 repository/service 分层做起）

## Existing code to reuse

直接复用，不要重写：
- `hermes_cli/config.py:2491` `load_config`
- `hermes_cli/config.py:2615` `save_config`
- `hermes_cli/config.py:2644` `load_env`
- `hermes_cli/config.py:2769` `save_env_value`
- `hermes_cli/config.py:2831` `remove_env_value`
- `hermes_state.py:115` `SessionDB`
- `hermes_state.py:355` `create_session`
- `hermes_state.py:1093` `search_sessions`
- `hermes_state.py:1175` `delete_session`
- `web/src/lib/api.ts:37` 现有前端 API 封装，可在权限模型改造后继续扩展
- `hermes_cli/web_server.py:363` 之后的现有 `/api/status`、`/api/sessions`、`/api/config`、`/api/env`、`/api/cron/jobs`、`/api/skills`、`/api/analytics/usage` 等接口逻辑

## Critical files to modify

后端：
- `/Users/mac/dev/hermes/hermes_cli/web_server.py`
- `/Users/mac/dev/hermes/hermes_state.py`
- `/Users/mac/dev/hermes/hermes_cli/config.py`
- `/Users/mac/dev/hermes/tests/hermes_cli/test_web_server.py`
- `/Users/mac/dev/hermes/tests/` 下新增 auth / rbac / audit 相关测试

前端：
- `/Users/mac/dev/hermes/web/package.json`
- `/Users/mac/dev/hermes/web/src/main.tsx`
- `/Users/mac/dev/hermes/web/src/App.tsx`
- `/Users/mac/dev/hermes/web/src/index.css`
- `/Users/mac/dev/hermes/web/src/lib/api.ts`
- `/Users/mac/dev/hermes/web/src/i18n/context.tsx`
- `/Users/mac/dev/hermes/web/src/i18n/en.ts`
- `/Users/mac/dev/hermes/web/src/i18n/zh.ts`
- `/Users/mac/dev/hermes/web/src/pages/*`
- `/Users/mac/dev/hermes/web/src/components/*`

## Delivery phases

### Phase 1 — 企业后台底座
- 引入 Ant Design
- 重做 `App.tsx` 为企业后台壳子
- 新增登录页 / 本地管理员登录
- 后端新增认证中间件与基础用户表
- 前后端从临时 session token 切到正式登录态

### Phase 2 — 权限与审计
- 增加 roles / teams / memberships / audit_events
- 对现有敏感接口加权限校验
- 新增 Users / Teams / Roles / Audit 页面
- 所有敏感变更写审计日志

### Phase 3 — 页面企业化迁移
- 逐页替换 Status / Sessions / Logs / Analytics / Config / Env / Cron / Skills
- 统一表格、筛选、抽屉、详情页、空状态、错误态
- 完成中文汉化补齐

### Phase 4 — 加固与可运维性
- 补齐测试矩阵
- 增加 API token / service token 管理
- 补启动引导、初始化管理员流程
- 为下一步接入企业 SSO 预留接口边界

## Verification

实现阶段完成后按下面方式验证：

### 后端
- 运行 Web API 测试，覆盖：
  - 登录/登出
  - 未授权访问拦截
  - 角色权限矩阵
  - 审计事件落库
  - 密钥明文查看权限
  - 配置/Env/Cron/Skills 敏感接口权限
- 扩展 `tests/hermes_cli/test_web_server.py`

### 前端
- 安装新增依赖并构建：Web 前端必须能正常 `build`
- 启动后端：`python -m hermes_cli.main web --no-open`
- 启动前端：`npm run dev`
- 手工验证黄金路径：
  - 管理员登录
  - 进入 Dashboard
  - 修改配置
  - 管理密钥
  - 创建/暂停/触发 Cron
  - 查看 Sessions / Logs / Analytics
  - 查看审计日志
  - 中文界面完整显示

### 集成与回归
- 确保原有 `status / sessions / config / env / cron / skills / analytics` 核心能力仍可用
- 验证 SQLite migration 对旧数据兼容
- 验证旧接口在新权限模型下不会裸露敏感能力
