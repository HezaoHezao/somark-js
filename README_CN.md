# somark-js

[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org/)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](./LICENSE)
[![npm version](https://img.shields.io/npm/v/somark-js)](https://www.npmjs.com/package/somark-js)

[SoMark](https://somark.ai) 官方 JavaScript/TypeScript SDK 与命令行工具。

这个仓库是 SoMark SDK + CLI 统一规范的 JavaScript/TypeScript 实现。Python 实现在 [`somark-py`](https://github.com/SoMarkAI/somark-py)。同一个产品目标，两种语言生态。

## 安装

```bash
npm install somark-js
```

## 登录

```bash
somark login                    # 在浏览器里授权
somark login --region ai        # 指定站点：cn 或 ai
somark login --api-key sk-...   # 改为导入已有的 API Key
somark auth status
somark logout
```

`login` 会打开浏览器。你确认项目后，CLI 把这次会话存进系统凭据库（Windows 凭据管理器、macOS 钥匙串、Linux Secret Service），不写入任何文件。会话和 API Key 同时存在时，用配置时间更晚的那一种。`SOMARK_LANG=zh|en` 可指定语言，默认站点也随之决定。

会话只属于 CLI。在代码里请传 Key：`new SoMark({ apiKey })`。

## 文档

官方文档请阅读：[docs.somark.tech/documentation](https://docs.somark.tech/open-source-tools)。

认证、CLI、SDK 示例、异步任务、本地预览、PDF 工具、API 参数和错误处理都在那里。README 只保留入口信息，避免长成另一份更难维护的文档。

## 环境要求

- Node.js 18+
- 远程解析和用量查询需要浏览器登录（CLI）或 SoMark API Key。`somark usage` 返回整个账户的剩余页数，以及各项目已经用掉的成功页数。日期和 `--project-id` 只筛选用量，不改变剩余页数
- 本地 PDF 工具与 SoMarkDown 预览不需要登录

## 许可证

Apache-2.0
