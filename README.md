# Social Portal worker

The posting robot for Social Portal. The portal starts this GitHub Action with one post id; the action asks the portal for that post's details, streams the video straight from Google Drive to the platform (YouTube, Instagram, TikTok or Facebook) and reports back.

- No video is ever saved to disk and no file passes through the portal.
- Logs only say `job <id> ok` or `job <id> failed`. Tokens are masked; captions, file names and account ids are never printed.
- No dependencies: Node 22 built-ins only.

## What it posts

- Videos (job `kind` is `video`): YouTube, Instagram Reels, TikTok and Facebook Page Reels.
- Carousels (2 to 10 pictures) and photos (1 picture), job `kind` `carousel` or `photo` with `images` in posting order (since 29 Nov 2026). Instagram and Facebook only; a picture job for YouTube or TikTok is refused.
  - Instagram (`lib/upload/instagram.js`): Instagram Login has no direct upload, so each picture is shared by a temporary Drive link (the same way as Reels). Photo: one container with `image_url` and the caption. Carousel: one child container per picture (`is_carousel_item`), then a `CAROUSEL` container with the children and the caption, wait for `FINISHED` (10 minutes at most in all), remove every link share, then `media_publish`. Instagram takes JPEG from 4:5 to 1.91:1, up to 8 MB (the portal checks this before posting).
  - Facebook Page (`lib/upload/facebook.js`): photo = the picture from Drive sent to `/{page}/photos` with the caption; carousel = each picture sent unpublished, then one `/{page}/feed` post with the caption and `attached_media`. The post id is `<page id>_<post id>`.
- Never retried when it may have published: a network error on `media_publish`, the published photo call or the `/feed` call is reported as `committed`, and the portal marks the post "It may have posted" instead of sending it again.

## Setup (once)

1. This repo is public so GitHub's free minutes are unlimited. It holds code only, no keys.
2. Repo Settings, Secrets and variables, Actions: add `PORTAL_URL` (for example `https://social-portal-bj.vercel.app`) and `WORKER_SECRET` (the same value as in the portal's Vercel settings).
3. The portal needs a fine-grained GitHub token with "Actions: read and write" on this repo only, saved in Vercel as `GITHUB_TOKEN`.

## Tests

```
node --test
```
