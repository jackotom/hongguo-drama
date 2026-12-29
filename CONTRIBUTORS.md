<!-- 9.8 released; historical credits retained. -->
# 贡献者与问题反馈致谢

## 10.5.5 社区多语系翻译完善致谢（2026-12-28）

- **[@aslanphan](https://github.com/aslanphan)**：提交 [PR #316](https://github.com/jackotom/hongguo-drama/pull/316)，补齐 10.5.x 越南语词条与模板（新增 66 条、统一 22 条用词），并让预告片 `schedule_text`/`note` 与 `人预约`/`人在看` 计数接入多语系本地化（英/繁同步补齐）。

## 10.4.9 社区多语系翻译完善致谢（2026-12-27）

- **[@aslanphan](https://github.com/aslanphan)**：提交 [PR #310](https://github.com/jackotom/hongguo-drama/pull/310)，补齐越南语界面运行时拼接报错与文字导出多片段翻译模板，并补充服务端剧集标签与新版报错词条及回归测试。

## 10.4.5 社区搜索与多语系文档贡献致谢（2026-12-26）

- **[@wangxi73](https://github.com/wangxi73)**：提交 [PR #303](https://github.com/jackotom/hongguo-drama/pull/303)，接入红果同系列剧集接口与 `lynx_data` 系列/其他版本卡片解析，实现搜索与续作查询自动展开同系列全部季度并按季序连续展示；合并记录保留其原始提交。
- **[@aslanphan](https://github.com/aslanphan)**：提交 [PR #304](https://github.com/jackotom/hongguo-drama/pull/304)，新增越南语主页文档 `README_VI.md` 与多语系入口链接，并补齐 10.4.2 新增提示文案的越南语翻译。

## 10.4.2 社区多语系界面贡献致谢（2026-12-25）

- **[@aslanphan](https://github.com/aslanphan)**：提交 [PR #301](https://github.com/jackotom/hongguo-drama/pull/301)，新增越南语（Tiếng Việt）界面与完整翻译词典/模板、系统语系自动识别、macOS/托盘/原生弹窗与新集通知本地化、热度与计数格式化、嵌套报错翻译及多处组件遗漏翻译补齐。

## 10.4 社区贡献与问题反馈致谢（2026-12-25）

- **[@Wong-Harry](https://github.com/Wong-Harry)**：提交 [PR #299](https://github.com/jackotom/hongguo-drama/pull/299)，为 NAS Web/API 新增账号密码与 7 天 `HttpOnly; SameSite=Strict` 会话 Cookie 登录（支持与 `HONGGUO_TOKEN` 双模式平滑兼容、持久化密钥与退出轮换防复活、`Basic` 鉴权、日志脱敏与完整测试）；合并记录保留其 3 个原始提交。
- **[@boomanjing](https://github.com/boomanjing)**：提交 [Issue #300](https://github.com/jackotom/hongguo-drama/issues/300)，建议在导航/分类栏新增官方「新剧」分类，推动 10.4 补齐「新剧」分类与「新剧榜」。

## 10.2.7 社区贡献与问题反馈致谢（2026-12-24）

- **[@xixu-me](https://github.com/xixu-me)**：提交 [PR #293](https://github.com/jackotom/hongguo-drama/pull/293)，移除 `package.json` 中提前递增的 `build.buildVersion` 并补充 macOS `Info.plist` 的 `CFBundleVersion` 一致性校验，修复 Homebrew Cask 误判版本并跳过升级的问题；合并记录保留其原始提交。
- **[@eric783219](https://github.com/eric783219)**：提交 [Issue #292](https://github.com/jackotom/hongguo-drama/issues/292)，建议将 Windows 便携版 ZIP 改为未打包的解压即用目录版本，推动目录便携版打包与软件内自动更新完善。

## 10.2.2 社区贡献致谢（2026-12-22）

- **[@Tsing-duan](https://github.com/Tsing-duan)**：提交 [PR #289](https://github.com/jackotom/hongguo-drama/pull/289)，为桌面端「多集合一」新增兼容分集连续音画临时拼接播放（保留原视频帧并按需统一 MP4 时间刻度、平滑音频淡入淡出对齐消除切集停顿与爆音、原集进度与时间轴弹幕换算及组末清理报告），并附完整回归校验；合并记录保留其原始提交。

## 10.2.1 社区贡献与问题反馈致谢（2026-12-22）

- **[@Tsing-duan](https://github.com/Tsing-duan)**：提交 [PR #288](https://github.com/jackotom/hongguo-drama/pull/288)，为桌面端播放器新增「多集合一」功能（按剧记忆每组集数、组内连续播放与分段拖动、磁盘临时文件预缓存与组末按已看清理），并附完整回归校验；合并记录保留其原始提交。
- **[@williamlv](https://github.com/williamlv)**：在 [Issue #257](https://github.com/jackotom/hongguo-drama/issues/257) 及时反馈代理虚拟网卡（TUN）+ Fake-IP 模式下直连播放触发非公网地址校验拦截的问题。

## 10.0.3 社区贡献与问题反馈致谢（2026-12-19）

- **[@whieeeeee](https://github.com/whieeeeee)**：提交 [PR #276](https://github.com/jackotom/hongguo-drama/pull/276)（修复观看记录集数与播放进度滞后）、[PR #277](https://github.com/jackotom/hongguo-drama/pull/277)（统一播放器控制栏弹出面板视觉框架并修复更多选项横向溢出）、[PR #278](https://github.com/jackotom/hongguo-drama/pull/278)（关闭弹幕时隐藏发送弹幕输入框）与 [PR #279](https://github.com/jackotom/hongguo-drama/pull/279)（移除视频层上方 `backdrop-filter` 避免自动 HDR 画面闪动），并附完整回归校验；合并记录保留其全部原始提交。
- **[@hszgsj](https://github.com/hszgsj)**：提交 [Issue #275](https://github.com/jackotom/hongguo-drama/issues/275)，反馈同剧下载分集混杂 H.264 与 HEVC 导致无法无损合并的问题。

## 社区播放器体验贡献致谢（2026-12-19）

- **[@whieeeeee](https://github.com/whieeeeee)**：提交 [PR #272](https://github.com/jackotom/hongguo-drama/pull/272)（长按空格纯净 2× 播放隐藏控制栏、中上部半透明 2× 标志与跨集衔接）、[PR #273](https://github.com/jackotom/hongguo-drama/pull/273)（去除加载与缓冲全屏灰罩改为中部紧凑小标识）与 [PR #274](https://github.com/jackotom/hongguo-drama/pull/274)（播放控制栏倍速按钮弹出菜单与微调控制），并附完整回归校验与多语系翻译；合并记录保留其全部原始提交。

## 9.9.4 社区多语系翻译、本地缓存复用与问题反馈致谢（2026-12-18）

- **[@tenyi](https://github.com/tenyi)**：提交 [PR #258](https://github.com/jackotom/hongguo-drama/pull/258)，补齐繁体中文（`zh-TW`）与英文字典遗漏条目与动态模板，修复组件动态字符串翻译，并新增系统托盘右键菜单多语系实时切换；合并记录保留其原始提交。
- **[@Tsing-duan](https://github.com/Tsing-duan)**：提交 [PR #259](https://github.com/jackotom/hongguo-drama/pull/259)，修复桌面端重启后起播与后续 2 集预取未复用磁盘已校验 H.264 转码缓存的问题，并补齐缓存校验、竞态与失效回退回归测试；合并记录保留其原始提交。
- **[@HsiaoyuCheung](https://github.com/HsiaoyuCheung)**：提交 [Issue #260](https://github.com/jackotom/hongguo-drama/issues/260)，及时反馈本地记录触发 32 MB 上限后连永久移除剧库记录也无法解除的死锁问题。

## 9.8 弹幕官方表情贡献（2026-12-16）

- **[@whuib](https://github.com/whuib)**：提交 [PR #250](https://github.com/jackotom/hongguo-drama/pull/250)，让时间轴弹幕与本集评论弹幕优先显示红果官方 CDN 表情 PNG，并在加载前或不可用时无抖动回退为系统 Emoji，同时补齐 `[KISS]`、`[求爆更]`、`[求关注]` 等缺项与对应回归测试；合并记录保留其原始提交。

## 9.4 观看进度同步贡献（2026-12-14）

- **[@ekkooo233](https://github.com/ekkooo233)**：提交 [PR #244](https://github.com/jackotom/hongguo-drama/pull/244)，新增默认关闭的红果在线剧集观看进度同步、账号状态显示与相关回归测试。

## 9.0 官方收藏修复致谢（2026-12-10）

- **[@yueguang2](https://github.com/yueguang2)**：提交 [PR #234](https://github.com/jackotom/hongguo-drama/pull/234)，修复新版官方收藏读取、收藏夹合并、JSON POST 签名与 19 位剧号精度问题；合并记录保留其 3 个原始提交。
- **[@nnname117](https://github.com/nnname117)**：提交 [Issue #232](https://github.com/jackotom/hongguo-drama/issues/232)，提供收藏夹读取失败、整理需求与参考播放器信息。

## 8.6 社区代码贡献与问题修复致谢（2026-12-05）

- **[@tenyi](https://github.com/tenyi)**：提交 [PR #225](https://github.com/jackotom/hongguo-drama/pull/225) 新增繁體中文（台灣）語系、完整台灣在地化詞典與 macOS 多語系應用名稱支援。
- **[@GreenLv](https://github.com/GreenLv)**：提交 [Issue #224](https://github.com/jackotom/hongguo-drama/issues/224) 与 [PR #226](https://github.com/jackotom/hongguo-drama/pull/226) 修复 macOS 连播黑屏、播放兼容回退与 Anime4K WebGPU 资源释放问题。
- **[@SunMoonStar2000](https://github.com/SunMoonStar2000)**：提交 [Issue #223](https://github.com/jackotom/hongguo-drama/issues/223) 定位并提供 Linux Wayland 会话下隐身小窗消失的完整修复方案。

## 8.5 社区反馈与方案致谢（2026-11-27）

- **[@81199000](https://github.com/81199000)**：提交 [#217](https://github.com/jackotom/hongguo-drama/issues/217) 详尽分析官网 `vid_list` 变动及签名 App `video_detail/v1` 全集读取方案。
- **[@13-shisan](https://github.com/13-shisan)**（[#215](https://github.com/jackotom/hongguo-drama/issues/215)）、**[@lonfund](https://github.com/lonfund)**（[#216](https://github.com/jackotom/hongguo-drama/issues/216)）：及时反馈双栈 Fake-IP 校验与兼容模式重复转码问题。

## 8.3 / 8.4 社区取源与云端书架致谢（2026-11-26）

- **[@beilunyang](https://github.com/beilunyang)**：提供开源项目 [beilunyang/openhongguo](https://github.com/beilunyang/openhongguo)，为本项目提供 `openhongguo` 社区 SDK 取源通道。
- **[@xiaowangbb](https://github.com/xiaowangbb)**：提交 [PR #194](https://github.com/jackotom/hongguo-drama/pull/194) 支持读取红果账号官方收藏夹（云端书架），并长期反馈关键性能与稳定性问题（#176、#177、#193、#206）。

8.0 延续公开贡献记录；感谢 #179 的多位用户及时提供空响应、无法在线播放和下载失败现象，感谢 #178 提供弹幕表情代码的显示需求。详细署名与历史致谢保留在下方。

## 8.2 SDK 会话与批量取源致谢（2026-11-24）

- **[@hoangnecon（Hoàng Nguyễn）](https://github.com/hoangnecon)**：提交 [PR #189](https://github.com/jackotom/hongguo-drama/pull/189)，提供 Windows SDK v5 helper、跨平台文件锁和 `--serve` 会话复用；提交 [PR #190](https://github.com/jackotom/hongguo-drama/pull/190)，提供数字下载队列的 8 集批量 SDK 取源、缓存与取消方案。两项提交已以真实 merge commit 合入 8.2 修复候选，并在保留现有 V8 优先架构、创作者合集内容类型和错误原因透传的基础上调整。

## 7.5 播放修复特别致谢（2026-11-16）

这次播放恢复最关键的帮助，来自愿意公开代码、复现过程和验证证据的开发者：

- **[@N3urda（NANA）](https://github.com/N3urda)**：维护上游 hongguoTV，提交并组织 [PR #60](https://github.com/N3urda/hongguoTV/pull/60) 的播放恢复发行。
- **ermilylu**：上游纯 Kotlin Android v5 签名核心提交 [`18c37c2`](https://github.com/N3urda/hongguoTV/commit/18c37c2afd0567520135abcae312352542f09083) 及 PR #60 两个提交的公开 Git 作者。其签名实现、合成向量与真实播放验收，为本项目纯 JavaScript 移植提供了直接依据。按公开提交名署名，不推断 GitHub 账号，不展示邮箱。
- **[@WEP-56](https://github.com/WEP-56)**：在 [Issue #162](https://github.com/jackotom/hongguo-drama/issues/162#issuecomment-6915976249) 及时贴出上游 PR 链接，帮助排查转向有效协议。
- **[@alair-s](https://github.com/alair-s)**：提交 [#163](https://github.com/jackotom/hongguo-drama/pull/163)、[#164](https://github.com/jackotom/hongguo-drama/pull/164)，提供 v5/本地模型桥研究和恢复方案；本版采用独立纯 JavaScript 签名路径，未合并其外部 provider 或 SDK。

感谢以上各位把解决问题的过程分享出来，也感谢持续提交代码、报错截图和复现细节的每一位用户。7.5 将这些贡献随源码和安装包保留，发布页另列重点致谢。上游许可、原始作者和既有历史名单全部保留；列名不冒称 PR 原样合并或伪造共同作者。

7.4开放PR致谢：[@j2-cuong](https://github.com/j2-cuong)（[#159](https://github.com/jackotom/hongguo-drama/pull/159) 下载取源重试与剧集筛选）、[@aaaasssddfgh](https://github.com/aaaasssddfgh)（[#152](https://github.com/jackotom/hongguo-drama/pull/152) Windows AMD AMF编码）；[@roytjus](https://github.com/roytjus)（#92、#143）和[@xinbaojian](https://github.com/xinbaojian)（#129）继续列入。列名代表代码提交，不代表PR已原样合并。

7.3本轮公开反馈致谢：[@zzm-note](https://github.com/zzm-note)（[#156](https://github.com/jackotom/hongguo-drama/issues/156) S/D倍速调节建议，采用解决方案1）。以下保留7.2历史核对快照，不将反馈者伪列为代码作者。

7.2本轮公开反馈致谢：[@Zxiaoming90](https://github.com/Zxiaoming90)（#153外置盘）、[@zhangyibin8111](https://github.com/zhangyibin8111)（#150下载与删除）、[@darki2k](https://github.com/darki2k)（#151字幕建议，本轮仅核实来源，尚未实现）。以下保留7.1历史核对快照，不将反馈者伪列为代码作者。

核对日期：2026-11-16。收录本轮开发期间默认分支提交快照的作者，以及冻结时全部开放／已关闭 PR、Issue 的提交账号。历史快照含 264 个提交、10 个 PR、137 个 Issue；本轮回读当前列表返回的13个本仓PR，历史已核实但当前列表未返回的#140及作者继续保留；另列上游PR #60与核心作者。仅展示公开账号与提交编号，不收录邮箱等私人资料。

## 代码提交作者

- [@jackotom](https://github.com/jackotom)：263 个提交。
- [@ZainCheung](https://github.com/ZainCheung)：1 个提交。

## PR 提交者

感谢 11 位提交者提供代码方案（包括当前列表未返回、但已核实的历史 PR #140）。列出 PR 不代表已经合并或原样采用；具体采用情况以代码、提交历史与审查记录为准。

| 账号 | 提交的 PR |
| --- | --- |
| [@aaaasssddfgh](https://github.com/aaaasssddfgh) | [#152](https://github.com/jackotom/hongguo-drama/pull/152) |
| [@anupam-orbis](https://github.com/anupam-orbis) | [#140](https://github.com/jackotom/hongguo-drama/pull/140)（历史已核对，当前列表未返回，保留署名） |
| [@alair-s](https://github.com/alair-s) | [#163](https://github.com/jackotom/hongguo-drama/pull/163)、[#164](https://github.com/jackotom/hongguo-drama/pull/164) |
| [@ceco3000](https://github.com/ceco3000) | [#18](https://github.com/jackotom/hongguo-drama/pull/18) |
| [@hoangnecon](https://github.com/hoangnecon) | [#189](https://github.com/jackotom/hongguo-drama/pull/189)、[#190](https://github.com/jackotom/hongguo-drama/pull/190) |
| [@j2-cuong](https://github.com/j2-cuong) | [#159](https://github.com/jackotom/hongguo-drama/pull/159) |
| [@jackotom](https://github.com/jackotom) | [#29](https://github.com/jackotom/hongguo-drama/pull/29)、[#88](https://github.com/jackotom/hongguo-drama/pull/88) |
| [@jayeeliu](https://github.com/jayeeliu) | [#61](https://github.com/jackotom/hongguo-drama/pull/61) |
| [@jjay5520](https://github.com/jjay5520) | [#87](https://github.com/jackotom/hongguo-drama/pull/87) |
| [@roytjus](https://github.com/roytjus) | [#92](https://github.com/jackotom/hongguo-drama/pull/92)、[#143](https://github.com/jackotom/hongguo-drama/pull/143) |
| [@xinbaojian](https://github.com/xinbaojian) | [#129](https://github.com/jackotom/hongguo-drama/pull/129) |
| [@ZainCheung](https://github.com/ZainCheung) | [#133](https://github.com/jackotom/hongguo-drama/pull/133) |

## 问题反馈者

感谢以下 82 位用户提交问题、复现材料与功能建议。名单包含历史已关闭的问题；列出账号不代表采纳其全部建议。

| 账号 | 提交的 Issue |
| --- | --- |
| [@96827123](https://github.com/96827123) | [#89](https://github.com/jackotom/hongguo-drama/issues/89) |
| [@adfnaa](https://github.com/adfnaa) | [#123](https://github.com/jackotom/hongguo-drama/issues/123) |
| [@AguoofAlishan](https://github.com/AguoofAlishan) | [#35](https://github.com/jackotom/hongguo-drama/issues/35) |
| [@airwenlee](https://github.com/airwenlee) | [#55](https://github.com/jackotom/hongguo-drama/issues/55) |
| [@allenyip-blip](https://github.com/allenyip-blip) | [#58](https://github.com/jackotom/hongguo-drama/issues/58) |
| [@bigbaibai-luis](https://github.com/bigbaibai-luis) | [#40](https://github.com/jackotom/hongguo-drama/issues/40) |
| [@breadxuqiqi](https://github.com/breadxuqiqi) | [#114](https://github.com/jackotom/hongguo-drama/issues/114) |
| [@buer052594](https://github.com/buer052594) | [#23](https://github.com/jackotom/hongguo-drama/issues/23)、[#116](https://github.com/jackotom/hongguo-drama/issues/116) |
| [@caolixiang](https://github.com/caolixiang) | [#102](https://github.com/jackotom/hongguo-drama/issues/102) |
| [@ccicc-ccicc](https://github.com/ccicc-ccicc) | [#65](https://github.com/jackotom/hongguo-drama/issues/65) |
| [@ceco3000](https://github.com/ceco3000) | [#17](https://github.com/jackotom/hongguo-drama/issues/17) |
| [@ceylog](https://github.com/ceylog) | [#5](https://github.com/jackotom/hongguo-drama/issues/5) |
| [@changyidong](https://github.com/changyidong) | [#127](https://github.com/jackotom/hongguo-drama/issues/127) |
| [@chenchihcu](https://github.com/chenchihcu) | [#52](https://github.com/jackotom/hongguo-drama/issues/52) |
| [@CloudPeakBAI](https://github.com/CloudPeakBAI) | [#60](https://github.com/jackotom/hongguo-drama/issues/60) |
| [@coffeefreehans](https://github.com/coffeefreehans) | [#101](https://github.com/jackotom/hongguo-drama/issues/101) |
| [@darkj2k](https://github.com/darkj2k) | [#69](https://github.com/jackotom/hongguo-drama/issues/69) |
| [@dcxa521gi](https://github.com/dcxa521gi) | [#28](https://github.com/jackotom/hongguo-drama/issues/28) |
| [@diaobugou](https://github.com/diaobugou) | [#147](https://github.com/jackotom/hongguo-drama/issues/147) |
| [@dickyluo](https://github.com/dickyluo) | [#63](https://github.com/jackotom/hongguo-drama/issues/63)、[#67](https://github.com/jackotom/hongguo-drama/issues/67)、[#138](https://github.com/jackotom/hongguo-drama/issues/138) |
| [@eq1024](https://github.com/eq1024) | [#124](https://github.com/jackotom/hongguo-drama/issues/124) |
| [@Freeze7749](https://github.com/Freeze7749) | [#53](https://github.com/jackotom/hongguo-drama/issues/53) |
| [@fzyifeng](https://github.com/fzyifeng) | [#9](https://github.com/jackotom/hongguo-drama/issues/9) |
| [@GGreyCat](https://github.com/GGreyCat) | [#90](https://github.com/jackotom/hongguo-drama/issues/90) |
| [@gugugaga-doro](https://github.com/gugugaga-doro) | [#39](https://github.com/jackotom/hongguo-drama/issues/39)、[#120](https://github.com/jackotom/hongguo-drama/issues/120) |
| [@GuoJiKaiHehe](https://github.com/GuoJiKaiHehe) | [#84](https://github.com/jackotom/hongguo-drama/issues/84)、[#95](https://github.com/jackotom/hongguo-drama/issues/95)、[#139](https://github.com/jackotom/hongguo-drama/issues/139) |
| [@hongminzheng](https://github.com/hongminzheng) | [#83](https://github.com/jackotom/hongguo-drama/issues/83) |
| [@huihui278](https://github.com/huihui278) | [#44](https://github.com/jackotom/hongguo-drama/issues/44)、[#148](https://github.com/jackotom/hongguo-drama/issues/148)、[#149](https://github.com/jackotom/hongguo-drama/issues/149) |
| [@Ifover](https://github.com/Ifover) | [#135](https://github.com/jackotom/hongguo-drama/issues/135)、[#136](https://github.com/jackotom/hongguo-drama/issues/136) |
| [@kanonso](https://github.com/kanonso) | [#79](https://github.com/jackotom/hongguo-drama/issues/79)、[#112](https://github.com/jackotom/hongguo-drama/issues/112) |
| [@ken6678831-man](https://github.com/ken6678831-man) | [#10](https://github.com/jackotom/hongguo-drama/issues/10) |
| [@kingport](https://github.com/kingport) | [#4](https://github.com/jackotom/hongguo-drama/issues/4) |
| [@leo1300177](https://github.com/leo1300177) | [#70](https://github.com/jackotom/hongguo-drama/issues/70) |
| [@licongy](https://github.com/licongy) | [#117](https://github.com/jackotom/hongguo-drama/issues/117) |
| [@lqg5522](https://github.com/lqg5522) | [#98](https://github.com/jackotom/hongguo-drama/issues/98)、[#104](https://github.com/jackotom/hongguo-drama/issues/104)、[#110](https://github.com/jackotom/hongguo-drama/issues/110)、[#111](https://github.com/jackotom/hongguo-drama/issues/111) |
| [@LTRltr](https://github.com/LTRltr) | [#106](https://github.com/jackotom/hongguo-drama/issues/106) |
| [@lzy139822](https://github.com/lzy139822) | [#73](https://github.com/jackotom/hongguo-drama/issues/73) |
| [@macvip](https://github.com/macvip) | [#22](https://github.com/jackotom/hongguo-drama/issues/22)、[#77](https://github.com/jackotom/hongguo-drama/issues/77) |
| [@MaxeWang123](https://github.com/MaxeWang123) | [#25](https://github.com/jackotom/hongguo-drama/issues/25)、[#54](https://github.com/jackotom/hongguo-drama/issues/54) |
| [@midpoint](https://github.com/midpoint) | [#103](https://github.com/jackotom/hongguo-drama/issues/103) |
| [@Mono-dev07](https://github.com/Mono-dev07) | [#119](https://github.com/jackotom/hongguo-drama/issues/119) |
| [@Mrjoker818](https://github.com/Mrjoker818) | [#105](https://github.com/jackotom/hongguo-drama/issues/105)、[#145](https://github.com/jackotom/hongguo-drama/issues/145) |
| [@mydance-wj](https://github.com/mydance-wj) | [#93](https://github.com/jackotom/hongguo-drama/issues/93) |
| [@n2ryx](https://github.com/n2ryx) | [#121](https://github.com/jackotom/hongguo-drama/issues/121) |
| [@Noisercontrollers](https://github.com/Noisercontrollers) | [#13](https://github.com/jackotom/hongguo-drama/issues/13) |
| [@perlist](https://github.com/perlist) | [#107](https://github.com/jackotom/hongguo-drama/issues/107) |
| [@ppsbbs](https://github.com/ppsbbs) | [#21](https://github.com/jackotom/hongguo-drama/issues/21) |
| [@r5kc](https://github.com/r5kc) | [#134](https://github.com/jackotom/hongguo-drama/issues/134) |
| [@RuningLittleSnail](https://github.com/RuningLittleSnail) | [#115](https://github.com/jackotom/hongguo-drama/issues/115) |
| [@Ryan-zyg](https://github.com/Ryan-zyg) | [#46](https://github.com/jackotom/hongguo-drama/issues/46)、[#96](https://github.com/jackotom/hongguo-drama/issues/96) |
| [@ryancq1982](https://github.com/ryancq1982) | [#78](https://github.com/jackotom/hongguo-drama/issues/78) |
| [@s7c6vr9hsh-pixel](https://github.com/s7c6vr9hsh-pixel) | [#42](https://github.com/jackotom/hongguo-drama/issues/42)、[#50](https://github.com/jackotom/hongguo-drama/issues/50)、[#57](https://github.com/jackotom/hongguo-drama/issues/57) |
| [@shara2006](https://github.com/shara2006) | [#14](https://github.com/jackotom/hongguo-drama/issues/14) |
| [@superterry-svg](https://github.com/superterry-svg) | [#66](https://github.com/jackotom/hongguo-drama/issues/66) |
| [@SysuJayce](https://github.com/SysuJayce) | [#31](https://github.com/jackotom/hongguo-drama/issues/31)、[#32](https://github.com/jackotom/hongguo-drama/issues/32)、[#41](https://github.com/jackotom/hongguo-drama/issues/41)、[#100](https://github.com/jackotom/hongguo-drama/issues/100)、[#108](https://github.com/jackotom/hongguo-drama/issues/108) |
| [@sza253](https://github.com/sza253) | [#142](https://github.com/jackotom/hongguo-drama/issues/142) |
| [@Tangkage](https://github.com/Tangkage) | [#49](https://github.com/jackotom/hongguo-drama/issues/49) |
| [@tt555-1](https://github.com/tt555-1) | [#109](https://github.com/jackotom/hongguo-drama/issues/109) |
| [@TTroia](https://github.com/TTroia) | [#59](https://github.com/jackotom/hongguo-drama/issues/59) |
| [@VictorLee2077](https://github.com/VictorLee2077) | [#8](https://github.com/jackotom/hongguo-drama/issues/8)、[#19](https://github.com/jackotom/hongguo-drama/issues/19)、[#26](https://github.com/jackotom/hongguo-drama/issues/26) |
| [@Wan-ZL](https://github.com/Wan-ZL) | [#1](https://github.com/jackotom/hongguo-drama/issues/1)、[#2](https://github.com/jackotom/hongguo-drama/issues/2)、[#3](https://github.com/jackotom/hongguo-drama/issues/3) |
| [@wangfujie](https://github.com/wangfujie) | [#94](https://github.com/jackotom/hongguo-drama/issues/94) |
| [@wgsjjj](https://github.com/wgsjjj) | [#62](https://github.com/jackotom/hongguo-drama/issues/62) |
| [@winddriver](https://github.com/winddriver) | [#20](https://github.com/jackotom/hongguo-drama/issues/20) |
| [@wms888](https://github.com/wms888) | [#6](https://github.com/jackotom/hongguo-drama/issues/6) |
| [@wuhai007007](https://github.com/wuhai007007) | [#33](https://github.com/jackotom/hongguo-drama/issues/33) |
| [@wwxiaoo](https://github.com/wwxiaoo) | [#118](https://github.com/jackotom/hongguo-drama/issues/118) |
| [@xiaobai-chun](https://github.com/xiaobai-chun) | [#91](https://github.com/jackotom/hongguo-drama/issues/91) |
| [@xiaobutx](https://github.com/xiaobutx) | [#132](https://github.com/jackotom/hongguo-drama/issues/132) |
| [@xinbaojian](https://github.com/xinbaojian) | [#126](https://github.com/jackotom/hongguo-drama/issues/126) |
| [@Xinran123757](https://github.com/Xinran123757) | [#75](https://github.com/jackotom/hongguo-drama/issues/75)、[#85](https://github.com/jackotom/hongguo-drama/issues/85)、[#86](https://github.com/jackotom/hongguo-drama/issues/86)、[#128](https://github.com/jackotom/hongguo-drama/issues/128)、[#146](https://github.com/jackotom/hongguo-drama/issues/146) |
| [@xutengyang](https://github.com/xutengyang) | [#11](https://github.com/jackotom/hongguo-drama/issues/11)、[#12](https://github.com/jackotom/hongguo-drama/issues/12)、[#15](https://github.com/jackotom/hongguo-drama/issues/15) |
| [@yetonggo](https://github.com/yetonggo) | [#99](https://github.com/jackotom/hongguo-drama/issues/99)、[#131](https://github.com/jackotom/hongguo-drama/issues/131)、[#137](https://github.com/jackotom/hongguo-drama/issues/137)、[#141](https://github.com/jackotom/hongguo-drama/issues/141) |
| [@yeuemfantasy](https://github.com/yeuemfantasy) | [#122](https://github.com/jackotom/hongguo-drama/issues/122)、[#144](https://github.com/jackotom/hongguo-drama/issues/144) |
| [@yidasanqian](https://github.com/yidasanqian) | [#7](https://github.com/jackotom/hongguo-drama/issues/7)、[#27](https://github.com/jackotom/hongguo-drama/issues/27)、[#30](https://github.com/jackotom/hongguo-drama/issues/30)、[#51](https://github.com/jackotom/hongguo-drama/issues/51)、[#71](https://github.com/jackotom/hongguo-drama/issues/71)、[#72](https://github.com/jackotom/hongguo-drama/issues/72)、[#74](https://github.com/jackotom/hongguo-drama/issues/74) |
| [@yujian0222](https://github.com/yujian0222) | [#113](https://github.com/jackotom/hongguo-drama/issues/113) |
| [@yyyyyy1111wq](https://github.com/yyyyyy1111wq) | [#24](https://github.com/jackotom/hongguo-drama/issues/24) |
| [@ZainCheung](https://github.com/ZainCheung) | [#130](https://github.com/jackotom/hongguo-drama/issues/130) |
| [@zhangyibin8111](https://github.com/zhangyibin8111) | [#43](https://github.com/jackotom/hongguo-drama/issues/43)、[#47](https://github.com/jackotom/hongguo-drama/issues/47)、[#64](https://github.com/jackotom/hongguo-drama/issues/64)、[#76](https://github.com/jackotom/hongguo-drama/issues/76)、[#80](https://github.com/jackotom/hongguo-drama/issues/80)、[#81](https://github.com/jackotom/hongguo-drama/issues/81)、[#97](https://github.com/jackotom/hongguo-drama/issues/97) |
| [@Zhengs2009](https://github.com/Zhengs2009) | [#82](https://github.com/jackotom/hongguo-drama/issues/82) |
| [@zouyelin](https://github.com/zouyelin) | [#16](https://github.com/jackotom/hongguo-drama/issues/16) |
| [@ZZQ2417536071](https://github.com/ZZQ2417536071) | [#36](https://github.com/jackotom/hongguo-drama/issues/36)、[#37](https://github.com/jackotom/hongguo-drama/issues/37)、[#38](https://github.com/jackotom/hongguo-drama/issues/38)、[#45](https://github.com/jackotom/hongguo-drama/issues/45)、[#48](https://github.com/jackotom/hongguo-drama/issues/48)、[#56](https://github.com/jackotom/hongguo-drama/issues/56)、[#68](https://github.com/jackotom/hongguo-drama/issues/68) |

## 历史协作账号

- [@cursoragent](https://github.com/cursoragent)：用户提供的仓库 Contributors 页面截图；当前默认分支提交作者查询未列出该账号，不计入本次代码作者统计。

## 署名说明

本轮公开查询快照随源码及桌面包保存在 `src/native/community-credits.json`；当前查询未返回的历史贡献继续在本文及NOTICE保留。既有上游、组件和算法作者的署名继续保留在 README、NOTICE、THIRD-PARTY-NOTICES.md 及相应许可文件中。

GitHub 仓库右侧 Contributors 由平台根据实际提交历史生成，无法通过这份名单指定。Issue 反馈者和未采用 PR 的作者在此公开致谢，不伪造提交作者、共同作者或合并记录。

