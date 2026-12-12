# 灰色轨迹 - 精品网址导航站

<p align="center">
  一个优雅、快速、易于部署的书签（网址）收藏与分享平台，完全基于 Cloudflare 全家桶构建。
</p>

<p align="center">
  <a href="https://github.com/jy02739244/iori-nav/stargazers"><img src="https://img.shields.io/github/stars/jy02739244/iori-nav?style=flat-square&logo=github&color=yellow" alt="Stars"></a>
  <a href="https://github.com/jy02739244/iori-nav/network/members"><img src="https://img.shields.io/github/forks/jy02739244/iori-nav?style=flat-square&logo=github&color=blue" alt="Forks"></a>
  <a href="https://github.com/jy02739244/iori-nav/blob/main/LICENSE"><img src="https://img.shields.io/github/license/jy02739244/iori-nav?style=flat-square&color=green" alt="License"></a>
  <a href="https://github.com/jy02739244/iori-nav/issues"><img src="https://img.shields.io/github/issues/jy02739244/iori-nav?style=flat-square&color=orange" alt="Issues"></a>
</p>

<p align="center">
  <a href="#-核心特性">特性</a> •
  <a href="#-版本亮点">版本亮点</a> •
  <a href="#-快速部署">快速部署</a> •
  <a href="#-本地开发">本地开发</a> •
  <a href="#-环境变量说明">变量说明</a> •
  <a href="#-常见部署问题">常见问题</a> •
  <a href="#-技术栈">技术栈</a> •
  <a href="#-更新日志">更新日志</a>
</p>

<p align="center">
  <strong>🌐 在线体验:</strong> <a href="https://iori.hidns.vip/">https://iori.hidns.vip</a>
</p>

---

## 🖼️ 效果预览

| 风格一 | 风格一 |
| :---: | :---: |
| ![风格一预览 1](./image/fengge1_1.png) | ![风格一预览 2](./image/fengge1_2.png) |

| 风格二 | 风格三 |
| :---: | :---: |
| ![风格二预览](./image/fengge2.png) | ![风格三预览](./image/fengge3.png) |

| 桌面设置界面 | 移动设置界面 |
| :---: | :---: |
| ![桌面设置界面预览](./image/setting.png) | ![移动设置界面预览](./image/phone_setting.png) |

后台设置页支持分别配置桌面端与手机端卡片，包括卡片列数、卡片风格、切换动画、是否隐藏描述/链接行/分类、毛玻璃效果、圆角以及标题和描述的字体样式。后台设置页面为 URL 后加 `/admin`。

| 手机端风格一 | 手机端风格二 | 手机端风格三 |
| :---: | :---: | :---: |
| ![手机端风格一预览](./image/phone_1.png) | ![手机端风格二预览](./image/phone_2.png) | ![手机端风格三预览](./image/phone_3.png) |

> 💡 手机端可独立设置 1/2/3/4 列布局，风格一、二、三的预设分别为 2、3、4 列，并根据卡片密度自动优化复制按钮显示；卡片的毛玻璃效果和程度也可以在后台设置里自定义。

---

## ✨ 核心特性

| 特性 | 说明 |
| :--- | :--- |
| 📱 **响应式设计** | 完美适配桌面、平板和手机等各种设备 |
| 🎨 **主题美观** | 界面简洁优雅，支持自定义主色调与夜间模式 |
| 🔍 **快速搜索** | 内置站内模糊搜索，迅速定位所需网站 |
| 🕐 **首页时钟** | 搜索框上方显示当前时间、日期与农历，可在后台设置中关闭 |
| 🌌 **全屏屏保** | 一言固定在页面最下方，悬停点击「打开屏保」全屏只显示时间和一言；一言内容来自 [Hitokoto 一言](https://hitokoto.cn/) 接口（`https://v1.hitokoto.cn`），也可在后台自定义内容 |
| 📂 **分类清晰** | 通过多级分类组织书签，浏览直观高效 |
| 🕸️ **关系图谱** | 后台以力导向图展示分类层级与书签归属，支持分类下钻、缩放、全屏与筛选联动 |
| 🔒 **安全后台** | 基于 KV 的管理员认证，提供完整的书签增删改查后台 |
| 📝 **用户提交** | 支持访客提交书签，经管理员审核后显示（可通过环境变量关闭） |
| ⚡ **性能卓越** | 利用 Cloudflare 边缘缓存，秒级加载，节省 D1 数据库读取成本 |
| 📤 **数据管理** | 支持书签数据的导入与导出，兼容 Chrome 导出的 HTML 格式，也可从公共书签库一键导入 |

---

## 🔄 版本亮点

- 🛡️ **后台会话安全升级**：登录 `/admin` 后将颁发 HttpOnly 会话 Cookie（默认 1 天，可选 1/7/30/60/90 天），凭据不再暴露在 URL 中，并新增一键退出登录。
- 🧹 **输入与展示双重校验**：新增 URL 规范化、HTML 转义与排序值归一化逻辑，前后台同时防止脏数据和潜在 XSS。
- 🔐 **访客投稿可控**：通过 `ENABLE_PUBLIC_SUBMISSION` 环境变量即可关闭前台投稿入口，相关接口自动返回 403。
- 🤖 **AI 一键自动生成描述**：提供 Workers AI、Google Gemini 和 OpenAI 接口。
- 🖼️ **Logo 自动生成**：默认使用 [faviconsnap.com](https://faviconsnap.com) 接口，可在环境变量中自定义。
- 📦 **导入导出数据**：提供书签数据的导入与导出，支持 Chrome 导出的 HTML 格式一键导入，也可直接从[公共书签库](https://github.com/jy02739244/bookmark-library)选取现成书签集导入。

---

## 🚀 快速部署

> **准备工作**：你需要一个 [Cloudflare](https://dash.cloudflare.com/) 账号。

### 步骤 1：Fork 本仓库

[![Fork on GitHub](https://img.shields.io/badge/Fork-GitHub-181717?style=for-the-badge&logo=github)](https://github.com/jy02739244/iori-nav/fork)

点击上方 **"Fork on GitHub"** 按钮，并点上 ⭐ Star！

### 步骤 2：部署到 Cloudflare Pages

[![Deploy to Cloudflare Pages](https://img.shields.io/badge/Deploy-Cloudflare%20Pages-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://dash.cloudflare.com/?to=/:account/pages/new/provider/github)

点击上方按钮跳转到 Cloudflare，然后选择连接到 GitHub，授权后选择刚才 Fork 的项目。

<img width="2252" height="1380" alt="选择项目" src="https://github.com/user-attachments/assets/0588e0d0-befb-4962-b422-922a8c895674" />

点击 **开始设置** 后，需要填写构建输出目录为 `public`，其他保持默认即可。

<img width="2112" height="1404" alt="构建设置" src="https://github.com/user-attachments/assets/654a23af-d75f-477d-848e-fea8a41740dc" />

### 步骤 3：创建 D1 数据库

1. 在 Cloudflare 控制台，进入 `存储和数据库` → `D1 SQL 数据库`。
2. 点击 `创建数据库`，数据库名称输入 `book`，然后创建。

<img width="2836" height="1298" alt="创建D1数据库" src="https://github.com/user-attachments/assets/644032c6-304c-46cc-b039-9eafbc6f7a6b" />

### 步骤 4：创建 KV 存储

1. 在 Cloudflare 控制台，进入 `存储和数据库` → `Worker KV`。
2. 点击 `创建命名空间`，名称输入 `NAV_AUTH`。

    <img width="2744" height="974" alt="创建KV命名空间" src="https://github.com/user-attachments/assets/11d08862-7887-4883-97ce-390780e7fccd" />

3. 创建后，为此 KV 添加两个条目，用于设置后台登录的 **用户名** 和 **密码**：
    - `admin_username`：你的管理员用户名（例如 `admin`）
    - `admin_password`：你的管理员密码（**长度不得超过 4096 个字符**，超长会触发配置错误提示而无法登录）

    <img width="2810" height="1188" alt="设置KV条目" src="https://github.com/user-attachments/assets/2114e42b-03d2-400f-a8f8-54dc156a7922" />

### 步骤 5：绑定服务

1. 进入你刚刚创建的 Pages 项目的 `设置` → `绑定`。
2. 点击 `添加绑定`，选择 `D1 数据库`：
    - 变量名称：`NAV_DB`
    - D1 数据库：选择你创建的 `book`
3. 点击 `添加绑定`，选择 `KV 命名空间`：
    - 变量名称：`NAV_AUTH`
    - KV 命名空间：选择你创建的 `NAV_AUTH`
4. 如需使用 Cloudflare Workers AI，继续点击 `添加绑定`，选择 `Workers AI`：
    - 变量名称：`AI`

<img width="2152" height="1236" alt="绑定服务" src="./image/bind.png" />

### 步骤 6：重新部署

点击项目的 **部署** 选项，在最后一次的部署后边选择 **重新部署**，等待部署完成，绑定自定义域名即可开始使用。

<img width="2482" height="1374" alt="重新部署" src="https://github.com/user-attachments/assets/d2f12af3-9aba-458e-9d16-00f7468c22e9" />

### 步骤 7：开启强制 HTTPS（推荐）

绑定自定义域名后，进入 **SSL/TLS → Edge Certificates**，打开 **Always Use HTTPS**。

项目本身已经通过 `Strict-Transport-Security: max-age=31536000`（不含 `includeSubDomains`）声明了 HSTS，但需要分清楚两层：

| 机制 | 作用对象 | 负责什么 |
| :--- | :--- | :--- |
| HSTS | 已经访问过一次本站的浏览器 | 之后输入 `http://` 时在浏览器内部直接改写成 `https://`，明文请求不会发出 |
| Always Use HTTPS | 首次访问、换设备、换浏览器的用户 | 服务端返回 301，把 `http://` 跳到 `https://` |

只有 HSTS 而没有面板上的 301，第一次用 `http://` 打开的人仍然会先落到明文请求上；两者叠加才是完整的强制 HTTPS。

> 开启前请确认自定义域名的证书已经签发成功（Pages 绑定域名后通常几分钟内自动完成），否则跳转后的 HTTPS 请求会直接失败。

---

## 🧪 本地开发

> 本地开发依赖 `wrangler.toml`。仓库提供了可提交的 `wrangler.example.toml` 模板，真实配置文件仍会被 `.gitignore` 忽略，避免误提交资源 ID 或密钥。

```bash
# 安装依赖（TailwindCSS / Husky）
npm install

# 复制本地配置模板，并填入你自己的 D1/KV 资源 ID
cp wrangler.example.toml wrangler.toml

# 构建 CSS（首次或修改 tailwind.css 后执行）
npm run build:css

# 启动本地开发服务器
npm run dev

# 本地执行数据库 schema（可选）
npx wrangler d1 execute book --local --file=schema.sql
```

---

## 🔑 环境变量说明

### 1) 必需绑定（Pages 项目设置 -> 绑定）

| 绑定名 | 类型 | 说明 |
| :--- | :--- | :--- |
| `NAV_DB` | D1 | 书签、设置和原子限流计数（必需） |
| `NAV_AUTH` | KV | 凭据、会话、CSRF 和缓存存储（必需） |
### 2) 条件绑定（Pages 项目设置 -> 绑定）

| 绑定名 | 类型 | 说明 |
| :--- | :--- | :--- |
| `AI` | Workers AI | 使用 Cloudflare Workers AI 生成描述时必需 |

### 3) 可选变量（Pages 项目设置 -> 变量和机密）

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `ENABLE_PUBLIC_SUBMISSION` | `false` | 是否允许访客投稿 |
| `SITE_NAME` | `灰色轨迹` | 首页站点名称（环境变量兜底） |
| `SITE_DESCRIPTION` | `一个优雅、快速、易于部署的书签（网址）收藏与分享平台，完全基于 Cloudflare 全家桶构建` | 首页副标题（环境变量兜底） |
| `FOOTER_TEXT` | `曾梦想仗剑走天涯` | 首页页脚文案 |
| `ICON_API` | `https://faviconsnap.com/api/favicon?url=` | 自动补全 logo 的接口前缀 |
| `AI_REQUEST_DELAY` | `1500` | AI 一键补全描述调用间隔（毫秒） |
| `WORKERS_AI_MODEL` | `@cf/google/gemma-4-26b-a4b-it` | Workers AI 模型兜底；后台 AI 设置中保存的模型优先 |
| `TURNSTILE_SITE_KEY` | 空 | Cloudflare Turnstile 站点密钥；与 `TURNSTILE_SECRET_KEY` 同时配置后启用后台登录与公开投稿人机验证 |
| `TURNSTILE_SECRET_KEY` | 空 | Cloudflare Turnstile 机密密钥；与 `TURNSTILE_SITE_KEY` 同时配置后启用后台登录与公开投稿人机验证 |

> `DISPLAY_CATEGORY` 已废弃，当前版本不会读取该变量。

### 3) 配置优先级说明

- 首页名称/副标题等支持后台设置项的字段，优先读取数据库 `settings`，环境变量作为兜底。
- `AI_REQUEST_DELAY` 在代码中的默认兜底为 `1500`；本地可按 API 限频自行调整。
- Workers AI 的模型可以在后台 AI 设置中手动填写；需要使用 Workers AI 的 `@cf/...` 模型名。
- Workers AI 设置推荐：`@cf/google/gemma-4-26b-a4b-it`（默认）、`@cf/mistralai/mistral-small-3.1-24b-instruct`、`@cf/qwen/qwq-32b`、`@cf/qwen/qwen3-30b-a3b-fp8`、`@cf/meta/llama-3.1-8b-instruct-fp8`。其余模型请自行测试。

> **💡 提示**：如使用免费的 Gemini API Key（模型 `gemini-2.5-flash-lite`），频率限制为 15 次/分钟，请根据实际情况调整 `AI_REQUEST_DELAY`。

### 🔐 管理后台

> 后台管理页面地址为：`https://你的域名/admin`

后台登录凭据存放在 `NAV_AUTH` KV 中的 `admin_username` 与 `admin_password` 两个键内。登录 `/admin` 时需要在页面表单中输入账号与密码，系统会返回一个 **HttpOnly 会话 Cookie（默认 1 天，可选 1/7/30/60/90 天）**，无需也不再支持在 URL 查询参数中传递凭据。点击后台右上角的 **"退出登录"** 按钮即可立即销毁会话。

如需给后台登录与公开投稿增加 Cloudflare Turnstile 人机验证，请在 Cloudflare Turnstile 控制台创建站点后，将站点密钥配置为 `TURNSTILE_SITE_KEY`，机密密钥配置为 `TURNSTILE_SECRET_KEY`。两个变量都为空时会保持原流程；只配置其中一个会提示配置不完整。

登录、公开投稿和 WebDAV 使用 D1 原子限流，同一 IP 的并发请求共用额度：登录最多 5 次，公开投稿最多 5 次，WebDAV 的备份、列表/下载、删除分别最多 10 次。每次获准请求会将等待时间刷新为登录 10 分钟、其他入口 60 秒；超额请求返回 429，且不延长等待。登录在解析表单和验证密码前占用额度，因此无效表单和人机验证失败也计数；成功登录仅在没有后续尝试时清零。限流数据库不可用时返回 503，并停止后续操作。

客户端 IP 使用 Cloudflare 提供的 `CF-Connecting-IP`；本地缺失该头时共用一个兜底额度，不信任 `X-Forwarded-For`。v13 迁移会自动创建限流表和过期索引；升级后额度重新开始，旧 KV 计数等待原 TTL 过期，已有登录会话不受影响。过期记录在后续请求中以 1% 概率、每次最多 200 条清理，低流量时可能延迟回收，但不影响额度过期。

### 🕸️ 关系图谱

后台顶部切换到 **关系图谱** 页签，即可查看由分类层级与书签归属构成的力导向图。分类节点按层级着色，书签节点围绕所属分类展开，节点大小会随连接数量变化。

- **查看与导航**：双击分类节点进入该分类的子图，双击书签节点会在新标签页打开链接；工具栏支持返回上一级、返回完整图谱、放大/缩小、适配视图和全屏。
- **筛选联动**：在书签列表选择分类后打开图谱，或双击图谱中的分类，书签列表与图谱会同步到同一个分类范围；点击「返回完整图谱」可恢复全量视图。
- **范围统计**：左上角显示当前范围内的分类数与书签数；分类或书签数量超过接口上限时，会明确提示已截断。

图谱数据会缓存 5 分钟，后台修改分类或书签后自动失效。

| 全部分类 | 常用推荐分类 |
| :---: | :---: |
| ![全部分类关系图谱](./image/admin-graph-all.png) | ![常用推荐分类关系图谱](./image/admin-graph-favorites.png) |

---

## 🔄 浏览器书签同步（Chrome / Edge）

支持 Chrome、Edge 等 Chromium 浏览器。后台「设置 → 同步」提供扩展下载、生成授权码及撤销连接。安装扩展后填写站点地址和授权码，直接选择需要同步的浏览器书签文件夹，无需寻找本地文件路径。点击「预览合并」，首次确认后开启双向同步。Chrome 在 `chrome://extensions` 安装，Edge 在 `edge://extensions` 安装。

首个正式扩展版本为 **1.0.0**，请与对应的站点代码配套使用。新浏览器可点击扩展中的「从站点选择分类」，选择书签栏或其他书签作为存放位置，勾选分类或全选，创建分类文件夹并保存连接。创建前会检查所选范围的条目数和预计请求体积（含下载恢复记录）；超限时可减少选择后重试。预览确认后下载所选分类及全部子级，并开启双向同步，原有浏览器书签保留。

- 同级同名文件夹直接合并，保留原名称及已有分类的设置；多个来源独立同步。同一连接的多个同步根不能共用一个站点分类；若重名导致冲突，请给浏览器文件夹改名后重新预览。站点同步根分类不能互相嵌套；若在后台移动分类后出现嵌套，请将根分类移回彼此独立的位置后重试。
- 支持 **浏览器 ↔ 项目双向同步**，范围限于所选的一个或多个文件夹与对应项目分类及全部子级，支持名称、网址、跨所选文件夹移动及顺序变化。父子同时选择时只保留父文件夹。浏览器书签变更自动同步；站点默认每 5 分钟检查一次，可选择 5、10、30 或 60 分钟。双方未变化时只查询授权和站点版本，不扫描书签表或提交写入；每小时核对一次实际数据，兜底缓存版本写入失败或直接 SQL 修改。
- 双方同时修改同一字段时，在预览中选择保留浏览器或项目；未解决的冲突暂不写入。从旧的单向同步配置迁移时会暂停自动同步，需要重新预览确认。
- 扩展「新同步书签可见性」默认私密，可选择公开，只影响后续新增分类和书签；私密分类内仍保持私密。范围内已有同网址书签直接关联，其他重复网址显示跳过原因，描述、图标和已有隐私设置保留。
- 新连接默认「自动同步删除（双向）」，也可选择「确认后同步删除」；已有连接保留原设置。移出范围也按删除处理。仍有未同步内容的文件夹保留。根文件夹丢失时停止同步，另一边数据保留。
- 浏览器运行时监听变更并定时重试，离线后会重新对账。每个浏览器安装与所选文件夹组使用独立授权码，已有单文件夹配置继续有效，更换已绑定范围需要新授权码。
- 完整核对时，站点详情、书签关联和待审核数据按同步及合并候选范围读取；全站仅补读 ID 和 URL 元数据，用双方查重候选的交集兼容历史地址，并在事务中校验并发变更。无改动的手动同步只读不写，快照未变化时复用本轮预览。分类与文件夹关联元数据仍完整读取，保留共享和同名合并行为。
- 沿用导入上限：2,000 个文件夹、10,000 个书签、10MB，书签名称最多 200 字符，仅支持 http/https 网址。部署后自动升级到 Schema v12，无需手动执行远程 SQL。

详细安装方法见 [扩展说明](extension/README.md)。本地可直接加载 `extension/`，运行 `npm run build:extension` 生成后台下载包和版本 JSON，并一并提交；开发启动及 CSS 构建也会自动打包，`npm run check` 会校验下载包、版本信息与源码一致。下载包作为静态资源随代码部署，兼容 Pages 不设置构建命令的配置。现阶段以「加载已解压的扩展程序」安装。

扩展在浏览器启动时及每天自动检查 [GitHub Releases](https://github.com/jy02739244/iori-nav/releases) 的最新正式扩展版本，无需保存站点连接，设置页底部提供 GitHub 发布页链接。发现新版时，扩展图标显示 `UP`（同步错误和待处理数量优先）。本地站点未启动也可检查，GitHub 无法访问或请求受限时可稍后重试，书签同步不受影响。更新时等待同步结束，暂时关闭扩展，将新版覆盖到原扩展文件夹，再重新开启并点击「重新加载」；保留原目录和扩展即可保留授权码、同步范围及同步记录，请勿卸载重装。解压安装无法自动替换本地文件。

扩展使用服务端事务内返回的完成状态建立同步基线，避免漏掉提交后的项目修改。下载中断后可恢复关联并保留离线编辑，包含待处理内容的分类会延后合并。扩展使用 `unlimitedStorage` 保存较大的双边基线；同步期间的额外排序变化会停止本轮写入并重新对账，撤销连接会清理关联并保留项目内容。

## 📦 数据导入与导出

在后台点击 **导入** 后，会先让你选择导入来源：**上传文件** 或 **公共书签库**。两种来源都会进入同一个导入预览页，可以勾选需要的书签、选择目标分类，确认后再写入数据库。

### 方式一：上传文件

支持两种格式：

- **Chrome 书签 HTML**：浏览器「书签管理器 -> 导出书签」得到的文件，书签栏的文件夹层级会被解析成分类。
- **JSON**：结构与 **导出** 功能产出的文件一致，形如 `{ "category": [...], "sites": [...] }`。

导入时同一 URL 只会保留一条（比对时会忽略末尾斜杠，`https://example.com/` 与 `https://example.com` 视为同一个）。选择覆盖已有书签时，原有的排序值会保留，不会被打乱。

### 方式二：公共书签库

公共书签库是一个独立维护的书签集合仓库，按主题分成若干书签库（如开发工具、设计资源等），可以直接选一个整包导入，省去自己从零收集。

> **仓库地址**：<https://github.com/jy02739244/bookmark-library>

后台会先读取仓库根目录的 `index.json` 清单，列出可选书签库及其书签条数；点选后再拉取对应的书签 JSON 文件并进入导入预览。数据通过 [jsDelivr](https://www.jsdelivr.com/) CDN 读取，CDN 不可用时自动回退到 `raw.githubusercontent.com`。

这两个域名都是公开只读访问，无需任何 Token；但请求由**浏览器**发出，若你所在网络无法访问 GitHub 与 jsDelivr，书签库列表会加载失败，此时请改用上传文件的方式。

欢迎向该仓库提 PR 补充书签库。

---

## ❗ 常见部署问题

- `/admin` 无法登录或反复跳回登录页：确认已绑定 `NAV_AUTH`，并在该 KV 中创建 `admin_username`、`admin_password`。
- 首页 500 或数据为空：确认 `NAV_DB` 已正确绑定到 `book` 数据库，且已执行过 `schema.sql`。
- 前台看不到投稿入口：确认 `ENABLE_PUBLIC_SUBMISSION=true`（字符串或布尔都可，代码会统一转换）。
- 修改了 `public/css/tailwind.css` 但样式未生效：先执行 `npm run build:css` 再重新部署。

---

## 🔧 技术栈

| 类别 | 技术 |
| :--- | :--- |
| **计算** | [Cloudflare Workers](https://workers.cloudflare.com/) |
| **数据库** | [Cloudflare D1](https://developers.cloudflare.com/d1/) |
| **存储** | [Cloudflare KV](https://developers.cloudflare.com/workers/runtime-apis/kv/) |
| **前端框架** | [TailwindCSS](https://tailwindcss.com/) |

---

## 📋 更新日志

<!-- changelog:start -->
- 🔧 **2026-12-11**：修复首页缓存与旧库迁移，新增持续检查并更新预览图
- 🎨 **2026-12-08**：优化卡片样式与预览设置
- 🛡️ **2026-12-07**：优化风格三布局与字号，改用 D1 原子限流
- 🔄 **2026-12-05**：完善浏览器书签同步与扩展发布
- 🔄 **2026-11-24**：新增 Chrome 书签双向同步，修复分类循环与隐私传播
- 🛡️ **2026-11-03**：美化登录页，修复缓存、AI 配置与资源版本处理并加强接口安全
- ⚡ **2026-11-01**：精简首页卡片配置，减少重复数据
- 🐞 **2026-10-31**：完善批量隐私校验，优化首页搜索与展示并补充测试
- 🕸️ **2026-10-11**：新增后台关系图谱
- ⚡ **2026-09-12**：修复后台分页，静态资源跳过函数处理
- 🧰 **2026-09-02**：修复 README Star 趋势图
- 🐞 **2026-08-29**：修复设置接口、下拉框监听与导入失败后的缓存失效
- 📦 **2026-08-17**：备份失败时提示具体书签名称
- 📦 **2026-08-16**：导入重复网址时明确提示冲突书签
- 📦 **2026-08-12**：新增 WebDAV 书签备份与恢复
- 📂 **2026-08-07**：优化单分类展示，补充公共书签库导入说明
- 📦 **2026-08-03**：支持公共书签库导入，优化网址去重与覆盖排序
- 🎨 **2026-07-17**：优化首页空状态布局
- 📂 **2026-07-14**：增加卡片风格三，风格增加默认壁纸
- 🔧 **2026-06-23**：清理 AI 设置调试日志
- 📂 **2026-06-21**：增强分类结构与私密数据支持
- 🛡️ **2026-06-20**：优化登录会话与安全防护
- 📦 **2026-06-09**：增强导入导出与批量管理能力
- 🎨 **2026-06-08**：优化卡片样式与后台界面体验
- 🎨 **2026-06-07**：增加手机卡片设置
- 🎨 **2026-06-06**：首页设置预览与页脚优化
- 🎞️ **2026-06-05**：新增卡片动画并隐藏图标
- 🔧 **2026-05-28**：拆分设置模块并补充测试
- 🛡️ **2026-05-06**：完善投稿审核与安全校验
- 🐞 **2026-05-05**：修复后台HTML转义
- 🔧 **2026-04-20**：补缓存头并清理资源
- 🔧 **2026-04-19**：精简字体与后台逻辑
- ⚡ **2026-04-17**：深度优化首页性能
- ⚡ **2026-03-31**：优化查询与缓存一致性
- 🐞 **2026-03-27**：稳定首页缓存与搜索
- 🛡️ **2026-03-15**：增加CSRF安全防护
- 🛡️ **2026-03-14**：强化SQL注入防护
- 🔧 **2026-03-07**：统一数据库迁移流程
- 🖼️ **2026-03-04**：更新图标获取接口
- ⚡ **2026-02-26**：优化首页交互与文档
- ⚡ **2026-02-24**：优化缓存策略并提升加载性能
- 🖼️ **2026-02-23**：优化壁纸功能与加载体验，并补充文档说明
- 🐞 **2026-01-24**：修复若干问题并提升稳定性，并加强登录安全
- ⚡ **2026-01-20**：优化缓存策略并提升加载性能
- ⚡ **2026-01-19**：优化缓存策略并提升加载性能
- 🔧 **2026-01-16**：美化后台管理界面，隐藏待审核列表
- 🎨 **2026-01-15**：优化卡片样式与后台界面体验
- ⚡ **2026-01-10**：优化缓存策略并提升加载性能
- 🧰 **2025-12-30**：更新文档与部署使用说明
- 🐞 **2025-12-29**：修复若干问题并提升稳定性
- 📦 **2025-12-27**：增强导入导出与批量管理能力
- 📂 **2025-12-25**：增强分类结构与私密数据支持
- 🖼️ **2025-12-24**：优化壁纸功能与加载体验
- 📦 **2025-12-23**：增强导入导出与批量管理能力，并增强分类能力
- 🐞 **2025-12-22**：修复若干问题并提升稳定性
- 🎨 **2025-12-20**：优化卡片样式与后台界面体验，并修复多项问题
- 📂 **2025-12-19**：增强分类结构与私密数据支持，并修复多项问题
- 🎨 **2025-12-18**：优化卡片样式与后台界面体验，并增强分类能力
- 🧰 **2025-12-14**：更新文档与部署使用说明
<!-- changelog:end -->

---

## 🌟 贡献

欢迎通过 Issue 或 Pull Request 为本项目贡献代码、提出问题或建议！

1. Fork 本仓库
2. 创建你的功能分支：`git checkout -b feature/amazing-feature`
3. 提交你的更改：`git commit -m 'Add some amazing feature'`
4. 推送到你的分支：`git push origin feature/amazing-feature`
5. 创建一个 Pull Request

---

## 📄 许可证

本项目采用 [MIT](LICENSE) 许可证。

---

## 📞 联系方式

- **项目作者**：[@灰色轨迹](https://github.com/jy02739244)
- **项目链接**：[https://github.com/jy02739244/iori-nav](https://github.com/jy02739244/iori-nav)

<p align="center">如果你喜欢这个项目，请给它一个 ⭐️！</p>

## ⭐ Star 趋势

[![Star History Chart](https://star-history.dera.page/svg?repos=jy02739244/iori-nav)](https://star-history.dera.page/#jy02739244/iori-nav)
