# PicFlow — 前端重构计划

## 目标

将内嵌在 Worker 中的管理后台和公开页面提取为独立的 Cloudflare Pages 静态站点，部署在自定义域名下，同时集成 GoAuth 统一认证系统。

## 架构

```
pages.it0731.cn（Cloudflare Pages — 新前端）
  │
  ├── /               公开图库（fetch → worker.dev/api/albums）
  ├── /album/:key     图册详情（fetch → worker.dev/api/albums/:key）
  ├── /admin          管理面板 SPA
  └── /user           用户中心（GoAuth 认证）

          ↓ fetch + img src

worker.dev（现有 Worker — 后端 API 不变）
  ├── /proxy          图片代理
  ├── /random         随机壁纸
  ├── /api/albums/*   公开 API
  └── /admin/*        管理 API
```

## Worker 端新增改动

- [ ] `POST /admin/goauth-login` — 接收 GoAuth JWT，用 Web Crypto API 验证 RS256 签名，role=admin 时设置 `admin_token` cookie
- [ ] `getGoAuthPublicKey()` — 从 `auth.it0731.cn/api/public-key` 获取 PEM，全局缓存
- [ ] CORS 允许 Pages 域名（`Access-Control-Allow-Origin`）
- [ ] 双认证支持：优先 GoAuth JWT，回退 `admin_token`

## 新前端页面

### 公开图库 `/`

- [ ] 图册卡片网格，封面渐入动画
- [ ] 显示每个图册的图片数和调用次数
- [ ] 按更新时间/调用次数排序
- [ ] 右上角"管理中心"入口

### 图册详情 `/album/:key`

- [ ] 头部：图册名、描述、调用次数、返回按钮
- [ ] 筛选栏：分类 + 比例 + 纯度，实时筛选
- [ ] 图片网格，hover 放大效果
- [ ] 灯箱：全屏 + 缩放/旋转/拖拽 + 键盘快捷键 + 触屏手势
- [ ] [?] API 调用示例弹窗

### 管理面板 `/admin`

- [ ] 左侧固定导航栏，右侧内容区
- [ ] 批量添加（URL 文本框、分类单选、图册下拉）
- [ ] 图册管理（列表、编辑模态框、公开/私有切换、扫描补元、删除）
- [ ] 图片浏览（筛选、网格、多选/全选、批量删除/绑定图册、编辑模态框）
- [ ] Wallhaven 同步（列出收藏集、逐页同步）
- [ ] 设置（密钥、API Key、Cookie、域名白名单）
- [ ] 登录状态检查 + 未登录时跳转 GoAuth

### 用户中心 `/user`

- [ ] 通过 GoAuth `/api/auth/me` 获取用户信息
- [ ] 显示头像、用户名、邮箱、角色
- [ ] 显示 Worker 统计数据（图片总数、图册数）
- [ ] 未登录时提示并提供跳转 GoAuth 登录页的链接
- [ ] "修改密码"链接到 `auth.it0731.cn/profile`

## 技术选型

| 层 | 选型 |
|---|------|
| 构建 | 零构建，纯 HTML/CSS/JS |
| 样式 | 自定义 CSS + CSS 变量 |
| 图标 | Lucide SVG |
| 部署 | `npx wrangler pages deploy` |

## 文件结构

```
frontend/
├── index.html              # 公开图库
├── album.html              # 图册详情
├── admin.html              # 管理面板 SPA
├── user.html               # 用户中心
├── css/
│   └── style.css           # 全局样式
└── js/
    ├── api.js              # Worker API 客户端
    ├── goauth.js           # GoAuth 客户端
    ├── utils.js            # DOM 工具、模板、路由
    ├── lightbox.js         # 灯箱（公共 + 管理共用）
    ├── admin.js            # 管理面板入口 + 路由
    ├── admin-albums.js     # 图册管理
    ├── admin-images.js     # 图片浏览/编辑
    ├── admin-add.js        # 批量添加
    ├── admin-sync.js       # Wallhaven 同步
    └── admin-settings.js   # 系统设置
```
