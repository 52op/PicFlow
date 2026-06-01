# Image Proxy

基于 Cloudflare Workers + D1 的图片代理与管理平台。

## 功能

- **图片代理** `/proxy` — 代理任意图片 URL，支持 Wallhaven cookie 透传
- **随机壁纸 API** `/random` — 按分类(category)、纯净度(purity)、比例组(ratio_group)、图册(album)、标签(tag) 筛选，支持 JSON 返回或 302 跳转
- **图册管理** — 创建/重命名/删除图册，图片关联图册
- **Wallhaven 收藏同步** — 通过 API 将 Wallhaven 收藏批量导入本地图册（自动获取宽高、标签、Purity）
- **自动分类** — 根据图片宽高比自动归类: square / standard / ultrawide / superwide / portrait / tall
- **内嵌管理后台** — 无需额外部署，Worker 内置完整管理页面
- **Cookie 鉴权** — 所有管理接口使用 `admin_token` Cookie 认证（可通过管理页面修改密钥）

## 部署

### 前置条件

- [Node.js](https://nodejs.org/) >= 18
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/)

```bash
npm install -g wrangler
wrangler login
```

### 创建 D1 数据库

```bash
wrangler d1 create image-proxy-db
```

记录输出的 `database_id`。

### 部署 Worker

```bash
# 首次部署
npx wrangler deploy image-proxy-worker.js \
  --name image-proxy \
  --compatibility-date 2025-04-01 \
  --d1 DB=image-proxy-db \
  --secret ADMIN_SECRET=yoursecret \
  --secret WALLHAVEN_API_KEY=your_api_key \
  --secret WALLHAVEN_USERNAME=your_username
```

### 环境变量

| 变量 | 必须 | 说明 |
|------|------|------|
| `ADMIN_SECRET` | 首次必须 | 管理后台登录密码（部署后可进入管理页面修改） |
| `WALLHAVEN_API_KEY` | 推荐 | Wallhaven API Key，用于自动获取图片元数据 |
| `WALLHAVEN_USERNAME` | 推荐 | Wallhaven 用户名，用于同步收藏 |
| `ALLOWED_HOSTS` | 可选 | 允许代理的域名白名单（逗号分隔） |
| `ALLOWED_ORIGINS` | 可选 | CORS 允许的 Origin（逗号分隔） |
| `DISABLE_ORIGIN_CHECK` | 可选 | `true` 时关闭来源检查 |

> **提示**：部署后可通过管理后台「⚙️ 设置」TAB 修改 `ADMIN_SECRET`、`WALLHAVEN_API_KEY`、`WALLHAVEN_USERNAME` 和 Wallhaven Cookie。设置保存在 D1 `settings` 表中，优先级高于环境变量。首次部署必须通过 `--secret` 设置 `ADMIN_SECRET` 才能登录管理页面。

## 管理后台

访问 `https://your-worker.example.com/admin` 进入管理后台。

### TAB 说明

| TAB | 功能 |
|-----|------|
| 📥 批量添加 | 每行一个 URL 批量添加图片，支持 Wallhaven 自动获取元数据 |
| 📚 图册 | 查看/重命名/删除图册，点击图册跳转到浏览 |
| 🖼 浏览 | 按图册/分类/比例组筛选，查看图片信息，编辑图片属性，图片预览 |
| 🔄 Wallhaven | 列出收藏集，逐页同步到本地图册 |
| ⚙️ 设置 | 管理后台密钥、Wallhaven API Key、用户名、Cookie |

## API 接口

### 公开接口

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/` | 状态页 |
| GET | `/proxy?url=xxx` | 代理图片（支持 Wallhaven cookie 透传） |
| GET | `/random?category=&purity=&ratio_group=&album=&tag=&redirect=&proxy=` | 随机壁纸 |
| GET | `/api/albums` | 公开图册列表 |

#### `/random` 参数

| 参数 | 说明 | 可选值 |
|------|------|--------|
| `category` | 分类 | `pc`, `mobile` |
| `purity` | 纯净度 | `sfw`, `sketchy`, `nsfw` |
| `ratio_group` | 比例组 | `square`, `standard`, `ultrawide`, `superwide`, `portrait`, `tall` |
| `album` | 图册 ID | |
| `tag` | 标签（逗号分隔，AND 查询） | |
| `redirect` | `1` 时 302 跳转，否则返回 JSON | |
| `proxy` | 是否返回代理 URL | `1` 时 `url` 字段走 `/proxy` |

### 管理接口（需要 Cookie 认证 `admin_token`）

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/admin/login` | 登录，设置 Cookie |
| POST | `/admin/logout` | 退出，清除 Cookie |
| GET | `/admin/images?page=&per_page=&album_id=&category=&ratio_group=` | 图片列表 |
| GET | `/admin/images/:id` | 单张图片详情（含所属图册） |
| PATCH | `/admin/images/:id` | 更新图片信息 |
| DELETE | `/admin/images/:id` | 删除图片 |
| POST | `/admin/images/add?category=&album_id=` | 批量添加图片（Body 为换行分隔的 URL） |
| GET | `/admin/albums` | 图册列表 |
| POST | `/admin/albums` | 创建图册 |
| PUT | `/admin/albums/:id` | 重命名图册 |
| DELETE | `/admin/albums/:id` | 删除图册 |
| POST | `/admin/albums/:id/images` | 向图册添加图片 |
| DELETE | `/admin/albums/:id/images/:imgId` | 从图册移除图片 |
| POST | `/admin/sync/favorites` | 同步 Wallhaven 收藏 |
| POST | `/admin/sync/favorites?collection_id=&page=` | 同步指定收藏页 |
| GET | `/admin/settings` | 获取当前设置（敏感值掩码） |
| POST | `/admin/settings` | 保存设置 |
| GET | `/admin/set-cookie?cookie=` | 更新 Wallhaven Cookie（兼容旧版） |
| GET | `/admin/cookie-status` | Cookie 状态查询 |

## 数据库

### D1 表结构

| 表名 | 说明 |
|------|------|
| `images` | 图片元数据（URL、宽高、分类、Purity、比例组等） |
| `albums` | 图册 |
| `album_images` | 图片-图册关联 |
| `image_tags` | 图片标签 |
| `settings` | 系统设置（键值对，覆盖环境变量） |

### 设置项

| key | 说明 |
|-----|------|
| `admin_secret` | 管理后台密钥（空值时 fallback 到 env `ADMIN_SECRET`） |
| `wallhaven_api_key` | Wallhaven API Key |
| `wallhaven_username` | Wallhaven 用户名 |
| `wallhaven_cookie` | Wallhaven Cookie，用于访问 R18 图片 |

所有设置可在管理后台「⚙️ 设置」TAB 修改，保存后立即生效。修改 `admin_secret` 后需重新登录。

## 开发

```bash
# 本地开发
npx wrangler dev image-proxy-worker.js \
  --d1 DB=image-proxy-db \
  --test-scheduled \
  --env dev

# 部署
npx wrangler deploy image-proxy-worker.js \
  --name image-proxy \
  --compatibility-date 2025-04-01 \
  --d1 DB=image-proxy-db
```

## 许可证

MIT
