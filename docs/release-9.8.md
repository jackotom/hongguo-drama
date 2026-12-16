# 红果短剧 9.8 发行记录

- 公开版本：`9.8`（内部 `9.8.0`，桌面构建 `9.8.1`），标签 `v9.8`
- 发行方式：GitHub Actions 四平台云端构建（macOS arm64 未签名、macOS x64 未签名、Windows x64、Linux x64 AppImage），Windows / Linux 按规则使用 `build_only=true`，构建完成后直传 Draft 附件并公开。

## 本版更新（9.7 → 9.8）

1. **弹幕优先显示红果官方表情，图片不可用时保留系统 Emoji（[PR #250](https://github.com/jackotom/hongguo-drama/pull/250)，感谢 [@whuib](https://github.com/whuib)）**
   - 时间轴弹幕和「本集评论」弹幕共用表情渲染组件，为识别出的 53 个红果官方代码按需请求红果 CDN PNG（匿名跨域、不携带页面来源或弹幕原文）。
   - 图片加载前或失败时无抖动回退系统 Emoji，按官网 `16∶14` 比例缩放并预留占位宽度，连续表情按实际占宽安排轨道。
   - 补齐 `[KISS]`、`[求爆更]`、`[求关注]` 等缺项；官网 CDN 未收录的 `[马上有福]` 保留 `🐎` 回退，并加固 `danmakuLine` 对空值与非字符串输入的兼容。
