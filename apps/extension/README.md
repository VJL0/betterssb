# BetterSSB — Chrome extension

WXT-based MV3 extension that injects into Ellucian Self-Service Banner and ships the popup, content scripts, and background service worker.

## Commands

```bash
cp .env.example .env
pnpm install
pnpm dev          # dev build + hot reload → load .output/chrome-mv3-dev unpacked
pnpm build        # production bundle → .output/chrome-mv3
```

See the [repository root README](../../README.md) for architecture, prerequisites, backend setup, and environment variables.
