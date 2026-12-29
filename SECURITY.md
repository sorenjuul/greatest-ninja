# Security

This repository contains no secrets. Anything that must stay private at runtime — such as the
`ADMIN_KEY` Cloudflare Worker secret that gates `/api/reset` and `/api/admin/board` — is set with
`npx wrangler secret put` and never committed; when `ADMIN_KEY` is unset those endpoints return 404.

If you find a vulnerability in The Greatest Ninja or its Worker, please report it privately through
GitHub's **Report a vulnerability** button under this repository's **Security** tab (Security
Advisories) rather than opening a public issue.
