# Next Machine Claude Start Prompt

将下面这段话直接发给下一台机器上的 Claude Code：

---

你现在接手的是一个已经推进到中后期的企业版改造仓库，请先不要自由发挥，先严格按仓库内已有计划和进度继续。

仓库里的关键文件请按以下顺序阅读：

1. `handoff/approved-enterprise-roadmap.md`
   - 这是最初批准的完整企业版开发计划，代表原始目标和范围。

2. `.plans/enterprise-dashboard-progress.md`
   - 这是执行过程中的 spec/progress tracker，代表当前真实进度和下一批待做事项。
   - 你后续的工作必须以它为 source of truth，防止跑偏。

3. `handoff/BASELINE_STATUS.md`
   - 这是面向接力开发的基线总结，包含当前完成情况、验证结果、启动方式和建议下一步。

4. `handoff/claude-project-state/`
   - 这里包含上台机器的 Claude 连续开发资料（会话 JSONL、subagent 记录、tool-results、memory）。
   - 如果需要回溯上下文、判断为什么做过某些实现、查找之前的分析过程，就到这里看。

## 当前开发原则

- 不要脱离企业版控制台这个主方向去加无关功能。
- 每一批实现前，先把任务映射到 `.plans/enterprise-dashboard-progress.md` 里的当前 next batch。
- 优先模块化和分层，不要重新把逻辑堆回大文件。
- 后端保持现有 enterprise 路线：
  - `hermes_state.py`
  - `hermes_cli/enterprise_auth.py`
  - `hermes_cli/web_server_enterprise.py`
  - `hermes_cli/web_server_config_env.py`
  - `hermes_cli/web_server_sessions_logs.py`
  - `hermes_cli/web_server_cron_skills.py`
- 前端保持现有 enterprise 路线：
  - Ant Design
  - `web/src/App.tsx`
  - `web/src/ProtectedEnterpriseApp.tsx`
  - `web/src/lib/auth.tsx`
  - `web/src/lib/api.ts`
  - enterprise shell + enterprise pages

## 当前已知状态（高层）

- 企业后台壳子、登录、首次 setup、审计、roles/teams 后端、teams/roles 页面、以及主要运营页面企业化已经完成。
- 后端测试已经通过。
- 前端 build 已经通过。
- 已经做过一部分 browser/smoke 验证。
- 当前剩余重点请以 `.plans/enterprise-dashboard-progress.md` 为准。

## 接手后的第一步要求

请按下面顺序行动：

1. 阅读上述 3 个核心文件
2. 总结当前做到哪一步
3. 明确下一批任务是否仍与 tracker 对齐
4. 再开始实现

如果你要继续开发，请优先保持：
- spec 跟踪
- 分层实现
- 可验证的增量推进

---

## 当前本机可参考命令

### 后端
```bash
cd /path/to/hermes
source .venv/bin/activate
python -m hermes_cli.main dashboard --no-open
```

### 前端开发
```bash
cd /path/to/hermes/web
npm run dev
```

### 后端测试
```bash
cd /path/to/hermes
.venv/bin/pytest tests/test_hermes_state.py tests/hermes_cli/test_web_server.py -q
```

### 前端构建
```bash
cd /path/to/hermes/web
npm run build
```
