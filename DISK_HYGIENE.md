# 磁盘占用治理（DISK_HYGIENE）

> 2026-10-18 首次治理。项目目录从 **37.55 GB 降到 5.05 GB**，释放约 32.5 GB。
> 证据：`output/disk-audit-2026-10-18.json`（清理前）、`output/disk-audit-after-2026-10-18.json`（清理后）。

## 1. 为什么会膨胀

不是资料库变大，而是**打包产物与测试沙箱从未回收**。

打包一次的成本是固定的：`release/` 下每个版本目录都是 793 MB 的完整副本，构成为

| 组成 | 体积 | 说明 |
| --- | --- | --- |
| `resources/` | 449 MB | app.asar 43 MB + Python worker + 离线翻译模型 |
| `Local Reader.exe` | 213 MB | Electron 运行时 |
| `locales/` | 46 MB | Chromium 语言包 |
| 其余 dll / pak | 85 MB | |

在这个基数上，四类写入叠加成了 32 GB：

1. **31 个版本目录，23.65 GB**。`package.json` 的 `build.directories.output` 写死成 `release/v0.5.16` 这种带版本号的路径，与 `version` 字段不联动；每升一版打包就多一整个 793 MB 目录，且没有任何保留策略。
2. **9 个打包中转目录，7.0 GB**。`tmp/build-0515a`…`i` 是同步到 `release/` 之前的中转产物，同步完成后从不删除。已核验 `build-0515i` 的 `app.asar` SHA256 与 `release/v0.5.15` 完全一致，属于纯冗余。
3. **约 3000 个测试沙箱，3.4 GB**。测试按 `tmp/<名称>-<时间戳>` 建立隔离库，单次只有几十 MB，但每天几十次运行、从不清理，累积成主要负担之一。
4. **构建缓存 0.61 GB**。`.cache/npm` 289 MB、Electron 压缩包 136 MB、`.cache/pip` 131 MB、翻译模型 67 MB。这部分是**有界的**，作用是避免重复下载，不属于失控增长。

资料库本身不是问题：23 篇文档共 367 MB（约 16 MB/篇），其中历史版本 101 MB、图片资产 182 MB，受 30 版快照上限约束，增长线性可控。

## 2. 这次删了什么，保留了什么

### 已删除（约 32.5 GB）

- `release/` 下 29 个旧版本目录（v0.2.0 至 v0.5.13），22.1 GB
- `tmp/` 下 3046 个打包中转与测试沙箱目录、32 个散落临时文件，10.4 GB

### 明确保留

| 对象 | 体积 | 理由 |
| --- | --- | --- |
| `release/win-unpacked/data` | 378 MB | **正式资料库**（`documents` + `application`）。见下文数据根目录机制 |
| `release/v0.5.15` | 793 MB | 当前发布版，启动脚本的目标 |
| `release/v0.5.14` | 793 MB | 上一正式版，唯一回退选项 |
| `release/win-unpacked` 程序主体 | 793 MB | 启动脚本的最后兜底分支；且与正式资料库同目录，删它有误伤风险 |
| `tmp/opt-1017` | 154 MB | 诊断脚本与一致性证据（`baseline.json`、`runs/`、`compare/`） |
| `src` `electron` `backend` `runtime` `models` `tests` `output` `.git` `node_modules` `.venv` `.cache` | — | 源码、运行时、模型、证据、依赖 |

### 数据根目录机制（改这条逻辑前必读）

`electron/main.cjs:666-669`：打包后 `dataRoot` 优先取 **`<exe 上两级>/win-unpacked/data`**，只要该目录下有 `documents` 就用它。

即 `release/v0.5.15/win-unpacked/` 的 exe，写入的仍是 `release/win-unpacked/data`。**所有版本共用同一份正式资料库，版本目录里都没有自己的 `data`。** 因此：

- 删除任何版本目录都不会碰到资料库；
- 反之，任何直接对 `release/win-unpacked/` 执行 `npm run package` 的操作都会覆盖资料库，必须禁止。

## 3. 防止再次膨胀

### 保留策略

**同时保留 2 个版本目录**（当前发布版 + 上一正式版），超出即回收。可用 `READER_KEEP_VERSIONS` 覆盖。

### 工具

```powershell
npm run audit:disk          # 只读审计，写 output/disk-audit.json
npm run clean               # 打印 release/tmp 清理计划，不删除
npm run clean:apply         # 执行 release/tmp 清理
npm run prune:tmp           # 打印 tmp 沙箱回收计划（24 小时窗口）
npm run prune:tmp:apply     # 执行 tmp 沙箱回收
```

或直接调用，便于指定参数：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\disk-audit.ps1 -Json output\disk-audit.json
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\cleanup-builds.ps1 -KeepVersions 2 -IncludeTmp
```

`scripts/cleanup-builds.ps1` 内置硬性保护，不依赖使用者记忆：

- `release\win-unpacked\data` 永远不是删除候选；找不到 `data\documents` 直接报错退出；
- 最新 `-KeepVersions` 个版本必须存在 `Local Reader.exe`，否则退出；
- 若某版本目录自带 `win-unpacked\data\documents`，跳过并警告（防误删私有资料库副本）；
- `tmp/opt-*` 永远保留；
- 删除前后比对 `documents` 目录数，不一致立即抛错。

### 打包侧护栏

`scripts/package.ps1` 在打包成功后检查 `release/` 的版本目录数，超过保留策略就打印警告与回收命令。**它不自动删除**——新包必须先通过验收，再回收旧包。

### 测试沙箱护栏

`npm test` 的 `posttest` 会以 24 小时为窗口统计 `tmp/` 里可回收的沙箱目录并**打印数量，不删除**。需要真正回收时执行 `npm run prune:tmp:apply`。

这条规则刻意做成只报告：自动删除在无人确认的情况下风险高于收益。判断口径是

- 只回收**目录**，不碰散落文件（`tmp/` 下的 `table-migrated-*.json` 这类是真实文档的迁移证据）；
- `tmp/opt-*` 永远跳过；
- 24 小时内新建的沙箱保留，便于失败排查。

### 版本硬编码已清除

这次清理暴露了测试脚本钉死旧版本路径的脆弱点（5 个脚本引用 v0.3.4 / v0.5.2 / v0.5.3 / v0.5.5）。新增 `tests/exe-path.cjs` 统一解析最新可用版本，可用 `READER_TEST_EXE` 指定特例。后续再清理版本目录不会破坏测试。

注意：`tests/db-payload-real.cjs` 内部仍有 `['0.5.4','0.5.5']` 的 A/B 循环，属于一次性真实 API 对比，重跑需要先把这两个版本重新打包。

## 4. 本次未做与边界

1. **应用回收站未清空**：`release\win-unpacked\data\trash` 仍有 5 个已删文档，211 MB。删除请求被取消，保留现状；可在应用内清空。
2. **本轮测试新建的 60 个沙箱目录未回收**：约 6 MB，删除请求被取消。留着不影响，可执行 `npm run prune:tmp:apply` 回收。
2. **未验证 GUI 启动**：Electron 41 拒绝 Playwright 所需的远程调试端口，自动化启动测试不可用。可用性是通过以下静态证据确认的：v0.5.15 的 `Local Reader.exe` 存在、`resources/app.asar` SHA256 前缀 `50CBDF845514AEB1` 与清理前一致、资料库 23 篇文档与 9 个设置文件齐全、`npm test` 234/234 通过。**仍需手动双击 `启动拾页.cmd` 确认一次。**
3. **`.cache` 未动**：0.61 GB 属可重建缓存，删掉只会让下次 `npm install` 重新下载约 205 MB 的 npm/pip 包和 136 MB Electron 压缩包，且它会自我限制，不构成膨胀风险。
4. **`output/` 31 MB 未动**：验证证据按项目约定保留。
