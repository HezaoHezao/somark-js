# somark-js

[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org/)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](./LICENSE)
[![npm version](https://img.shields.io/npm/v/somark-js)](https://www.npmjs.com/package/somark-js)

The official JavaScript/TypeScript SDK and CLI for [SoMark](https://somark.ai).

This repository is the JavaScript/TypeScript implementation of the shared SoMark SDK + CLI contract. The Python implementation lives in [`somark-py`](https://github.com/SoMarkAI/somark-py). Same product, different runtime.

## Install

```bash
npm install somark-js
```

## Log in

```bash
somark login                    # authorize in the browser
somark login --region ai        # choose the site: cn or ai
somark login --api-key sk-...   # import an API key instead
somark login --url <private-base> --api-key <key>   # a private deployment
somark use auto                 # or oxr (free tier), private
somark auth status
somark logout
```

`login` opens the browser. After you confirm a project, the CLI stores that session in the system credential store (Windows Credential Manager, macOS Keychain, Linux Secret Service) and never in a file. When a session and an API key are both present, the one configured later is used. `SOMARK_LANG=zh|en` overrides the detected language, which also decides the default site. `use` switches `auto` (official API), `oxr`, or `private`; `login` switches back to `auto`. `auth status` reports whether the active tier is ready.

The session belongs to the CLI. In code, pass a key: `new SoMark({ apiKey })`.

## Documentation

Read the official documentation at [docs.somark.tech/documentation](https://docs.somark.tech/open-source-tools).

The docs cover authentication, CLI usage, SDK examples, async tasks, local preview, PDF utilities, API parameters, and error handling. This README stays intentionally short so it does not become a second, worse documentation site.

## Requirements

- Node.js 18+
- A browser login (CLI) or a SoMark API key for remote parsing and usage queries. `somark usage` reports remaining pages for the whole account, plus successful pages used by each project. Dates and `--project-id` filter only the usage, not the remaining pages
- No login required for local PDF utilities or SoMarkDown preview
- Docker/Ubuntu Python PDF rendering may require system libraries: `apt-get install -y --no-install-recommends libxcb1 libgl1 libglib2.0-0`

## License

Apache-2.0
