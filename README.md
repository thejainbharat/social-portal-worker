# Social Portal worker

The posting robot for Social Portal. The portal starts this GitHub Action with one post id; the action asks the portal for that post's details, streams the video straight from Google Drive to the platform (YouTube, Instagram, TikTok or Facebook) and reports back.

- No video is ever saved to disk and no file passes through the portal.
- Logs only say `job <id> ok` or `job <id> failed`. Tokens are masked; captions, file names and account ids are never printed.
- No dependencies: Node 22 built-ins only.

## Setup (once)

1. This repo is public so GitHub's free minutes are unlimited. It holds code only, no keys.
2. Repo Settings, Secrets and variables, Actions: add `PORTAL_URL` (for example `https://social-portal-bj.vercel.app`) and `WORKER_SECRET` (the same value as in the portal's Vercel settings).
3. The portal needs a fine-grained GitHub token with "Actions: read and write" on this repo only, saved in Vercel as `GITHUB_TOKEN`.

## Tests

```
node --test
```
