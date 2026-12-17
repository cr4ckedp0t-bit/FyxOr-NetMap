# Contributing to FyxOr NetMap

Contributions, bug reports, and feature ideas are welcome!

## Development Setup

Requirements: **Node.js >= 18.19.0** (tested on Node 18 LTS and Node 20/22).

```bash
git clone <your-repo-url>
cd fyxor-netmap
npm install
FYXOR_ALLOW_LOCAL_SCAN=1 npm run dev
```

## Verification Before Opening a PR

Please run the following checks before submitting:

```bash
npm run lint          # TypeScript type-check (tsc --noEmit)
npm run build         # Production client + single-file server bundle
bash -n install-linux.sh
```

## Coding Guidelines

- **Stay slim & zero-bloat**: Prefer built-in Node.js modules (`node:crypto`, `node:dgram`, `node:net`, `node:fs/promises`) over adding heavyweight runtime dependencies.
- **Node 18.19+ compatibility**: Ensure server-side code runs cleanly on Ubuntu 24.04's stock Node 18.19.1 runtime.
- **Security by default**:
  - Never expose stored credentials or passphrases in API responses.
  - Validate and bound all network targets, OIDs, ports, and user inputs on the server.
  - Never pass unsanitized user input to shell commands (always use `execFile` / `spawn` with explicit argument arrays).
  - Never commit `.env` files, TLS certificates, or local state stores.

## Pull Requests

1. Fork the repository and create a descriptive feature or fix branch.
2. Keep PRs focused on a single topic.
3. Include a brief summary of what changed and how you verified it.
