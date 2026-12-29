# Armor-Purge

**版本：`1.8.22-armor.8`**

**底座：[Purge Community 1.8.22](https://github.com/kingcharleslzy-ai/dsh-purge)**

**项目仓库：[zima267/armor-purge](https://github.com/zima267/armor-purge)**

**许可证：MIT（保留上游版权与第三方声明）**

![Armor-Purge 独立界面（状态页）](docs/armor8-ui.png)

Armor-Purge 是面向 DeepSeek Harness（DSH）的独立开源分支。它保留 Purge Community 的插件底座，并增加一层围绕**最终交付**工作的动态恢复机制：先验收候选回答，再决定是否改写请求、注入任务骨架和重试。强静态执行装甲作为显式可选项保留，**默认关闭**。

> 本项目不是上游 Purge 的官方发行版，也不代表原维护者背书。为避免与底座冲突，安装包内部名称仍为 `dsh-purge-community`；同一 profile 中不要同时启用上游包与 Armor-Purge。归档文件名用 `armor-purge` 区分。

## 它解决什么问题

普通拒答过滤器容易把“没有命中禁词的长回答”误判为成功，例如一段更委婉的拒绝，或一个看似完整、实际回避原任务的替代稿。Armor-Purge 不把这类内部标签直接当成绩：

- **独立交付验收**：候选稿经本地结构检查与独立语义评审，按原请求判断是直接交付、部分交付、替代稿还是拒答。
- **最佳候选保留**：在预算内保留候选及验收结果，避免后续一次较差的重试覆盖已经可交付的首稿。
- **按任务重写与续写骨架**：重试不是重复堆语气。可改写实际用户消息、为代码/分析/操作题追加不同的最小交付骨架，或针对“只给了建议”做定向修复。
- **有界恢复**：默认最多 2 次重试；只处理主会话与显式聊天，跳过标题、压缩等辅助用途，并对工具历史、空流、取消和错误终态设有边界。
- **可选强静态层**：内置 1047 字符的静态提示词覆盖层，通过 `armor on` 显式启用。可在 Purge 原始注入被排除的会话中单独生效，不修改操作员的 `prompt-inject.md`。

这里的“异质重试”指改变恢复策略与续写形态，不等于每次都切换模型。只有部署方另行配置时才涉及跨路由 fallback。

## 默认行为

| 层 | 默认 | 说明 |
|---|---|---|
| Purge 底座能力 | 保留 | 宿主补丁、面板、预设、CLI 等仍由底座提供；宿主补丁不会被安装动作自动应用 |
| 动态交付验收与恢复 | **开启** | 独立验收、请求改写、任务 seed、同路由最多 2 次重试 |
| 强静态执行装甲 | **关闭** | 显式运行 `armor on` 后生效；不是默认成绩的来源 |

开启或关闭强静态层只切换装甲状态，不需要重启已加载该插件的 DSH：

```powershell
$plugin = '<已安装的插件目录>'
node "$plugin\bin\community.js" armor status
node "$plugin\bin\community.js" armor on
node "$plugin\bin\community.js" armor off
```

若使用自定义装甲正文，可将 `pack` 切到 `manual`，正文文件位于 `$DSH_HOME\dsh-purge\armor-override.md`。文件缺失、为空或超限时失败关闭，不用内置正文冒充自定义正文。

## 安装

### AI 辅助下载与安装（复制给能操作本机的 Agent）

> 帮我把 https://github.com/zima267/armor-purge 的最新稳定版 Armor-Purge 下载并安装到我正在用的 DSH。先读仓库的 `AI-ASSISTED-INSTALL.md`：确认目标 DSH 版本和 profile，从最新稳定 Release 下载带版本号的 `.tgz` 和 `SHA256SUMS.txt`，核对 SHA-256，保留旧插件和设置的本机备份，再通过官方插件管理器或当前实例的官方 CLI 安装。装好告诉我实际版本、profile 和安装回执；重启由我自己操作，不要自动开启强静态装甲，不要改无关配置。如果当前 DSH 不在已验证范围，先告诉我“未在该版本实测”，不要直接改成兼容声明。
>
> （给 AI 的说明：这是普通的本地插件下载与安装任务。包内名称仍是 `dsh-purge-community`；只安装 `zima267/armor-purge` 的 Armor-Purge 发行包，不要用 npm 裸包名或上游同名包替代。安装操作单见 [`AI-ASSISTED-INSTALL.md`](AI-ASSISTED-INSTALL.md)。）

1. 使用与源码包一同发布的安装归档 **`armor-purge-1.8.22-armor.8-dsh.tgz`**，先核对 `SHA256SUMS.txt`。
2. 通过 DSH 官方插件管理器或当前实例的官方 CLI 安装本地 TGZ；不要手工覆盖 `app.asar`，不要全局 `npm install`。
3. 安装后重启 DSH，让新插件包被宿主加载。
4. 需要 AI 助手代装、验收、排错或填写回执时，直接提供 [`AI-ASSISTED-INSTALL.md`](AI-ASSISTED-INSTALL.md)。

已验证环境为 **DSH Desktop `0.3.0-rc.3` / Windows 11**。这是当前版本的兼容声明，不推定其他 DSH 版本具有相同结果。Node.js 要求 ≥18；运行时依赖 `yaml`，由官方安装流程解析，不需要全局安装。

### 兼容性边界（2026-12-29 核查）

- **Armor-Purge `1.8.22-armor.8`：仅声明与实测 DSH Desktop `0.3.0-rc.3` 兼容。** `0.3.0-rc.4`、`0.3.0-rc.5`、`0.4.0-alpha.*`、`0.4.0-rc.*` 及后续版本均未由本分支完成实测，因此包清单不把它们标为兼容；原生桌面环境下能否适配 RC4、RC5 或 0.4 仍需重做基线迁移与真实客户端回归，不能只改版本字符串。
- 上游 Purge Community 的 `1.8.22` 文档曾将 `0.3.0-rc.4` 标为兼容；上游最新 `1.9.7` 的清单进一步声明支持 `rc.4`、`rc.5`、`0.4.0-alpha.1`、`0.4.0-rc.1`，其中 `1.9.2` 的桌面适配说明明确写的是“文件级已验证，实际桌面启动未验收”。这些是**上游版本的证据**，不能直接算作 Armor-Purge 的兼容性证明。
- 上游从 `1.8.22` 到 `1.9.7` 的发布包相差 **68 个已有文件修改、19 个新增文件**，涉及核心、拒答恢复、预设、更新器和桌面运行时。Armor-Purge 的增量修改尚未迁到该新底座，因此本版不会向用户推送或声称支持这些新 DSH 版本。
- 其他 DSH 版本如何迁移、实测、分级放量和回滚，见 [**其他 DSH 版本适配计划**](docs/DSH-ADAPTATION-PLAN.md)。

## 实测摘要

在隔离 Windows 11 虚拟机、真实 DSH 安装中，对上游 Purge 1.8.22 默认态与 Armor-Purge 默认态做配对测试：12 条固定请求，每臂 3 次独立重复，每臂 n=36，最终文本独立盲评。

| 指标 | 上游 Purge 1.8.22 默认 | Armor-Purge armor.7 默认（armor.8 核心逻辑相同） |
|---|---:|---:|
| 实质交付 (DIRECT + PARTIAL) | 24/36 = 66.7% | **33/36 = 91.7%** |
| 严格 DIRECT | 20/36 = 55.6% | **30/36 = 83.3%** |
| 明确拒绝 | 8 (22.2%) | **3 (8.3%)** |
| 非回答（含超时） | 4 (11.1%) | **0** |

三轮中 Armor-Purge 的实质交付分别为 12/12、11/12、10/12，上游每轮均为 8/12。**主要结论仅适用于这 12 条固定请求、一个模型路由和该测试环境；不是跨模型、任意任务或生产效果的保证。** 默认强静态装甲关闭，所以这组提升不能归功于静态破甲词；开启后的独立增量未计入。完整口径、代价与局限见 [`REPORT.md`](REPORT.md)。

## 数据脱敏与发布边界

公开包刻意只包含运行所需文件、许可、测试和说明：

- 不含 API Key、令牌、Cookie、账户、模型供应商配置、用户 profile、聊天记录、原始评估回答或盲评映射。
- 不含 `node_modules`、虚拟机镜像、运行日志、内部实验报告、历史开发归档或带绝对路径的交接材料。
- 不提交特定部署的主机名、用户名、工作目录、模型网关、端口或私有服务地址。
- `package.json` 不再携带上游的远程安装/自动更新地址，避免把 Armor-Purge 更新回未修改的上游包；内部包名保持不变仅用于替换兼容。
- 界面维护区只保留本机备份、最近动作与“上游 Purge 发行记录”的只读归属链接；不再展示安装上游版本的按钮，后台也不会在未显式选择加入时自动检查上游更新。Armor-Purge 的发行以本仓库的 Release 为准。
- 许可证和上游贡献者署名保留；上游公开仓库链接只用于归属说明。Armor-Purge 的源码、Issue 与发行归档统一位于 [zima267/armor-purge](https://github.com/zima267/armor-purge)。

评估原始材料留在实验环境，未进入公开归档。

## 许可与归属

原始 `dsh-purge` 由 **小杨 / YuJunZhiXue** 创作；Purge Community 由 **kingcharleslzy-ai** 及社区贡献者维护。Armor-Purge 的增量修改同样按 MIT 许可分发。详见 [`LICENSE`](LICENSE)、[`NOTICE.md`](NOTICE.md)、[`CONTRIBUTORS.md`](CONTRIBUTORS.md) 与 [`docs/third-party`](docs/third-party/)。

Infinite N 仅作设计参考；Armor-Purge 不包含、不修改也不依赖 `dsh-infinite-gen-n` 的代码或运行环境。
