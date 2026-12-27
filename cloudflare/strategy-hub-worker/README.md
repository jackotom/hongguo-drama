# 红果短剧官网策略中心 Cloudflare Worker

为 `https://jaoktom.cv/api/strategies` 提供实时策略列表读取、服务端白名单校验、SHA-256 指纹去重、单 IP 限流与管理员删除接口，不改动主站 GitHub Pages 托管。

## 3 步上线

1. **把 `jaoktom.cv` DNS 迁入 Cloudflare（免费计划）**
   - 在 Cloudflare 添加站点 `jaoktom.cv`，按提示把 `ola.cv` 的 NS 改为 Cloudflare 给出的 2 条 NS。
   - 保留原有 GitHub Pages 的 4 条 `@` A 记录（`185.199.108.153` ~ `185.199.111.153`），打开橙色云朵代理（SSL/TLS 设为 `Full`）。
2. **创建 KV 并写入 `wrangler.toml`**
   ```bash
   cd cloudflare/strategy-hub-worker
   npx wrangler login
   npx wrangler kv namespace create STRATEGIES_KV
   ```
   把返回的 `id` 填入 `wrangler.toml` 并取消 `[[kv_namespaces]]` 与 `[[routes]]` 注释。
3. **设置管理密钥并部署**
   ```bash
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler deploy
   ```

## 验证命令

```bash
curl -fsS https://jaoktom.cv/api/strategies
```

清理指定社区策略：
```bash
curl -X DELETE -H "Authorization: Bearer <ADMIN_TOKEN>" https://jaoktom.cv/api/strategies/<id>
```
