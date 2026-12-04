# 01: Container image runs the app locally

**What to build:** A developer can `docker build` the repository and `docker run` the result, and the Next.js app serves on port 3000. The image is hardened to match the Beanstalk platform: Node 24 base, listens on all interfaces (`HOSTNAME=0.0.0.0` set in the image itself, not in Dockerrun), runs as the non-root `node` user. A `.dockerignore` keeps `infra/`, `.git`, `.env*`, `node_modules` and `.next` out of the build context. The app gains a `/api/health` route that returns 200 without calling AppSync, so the load balancer can check the container without depending on the legacy API.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Base image is `node:24-alpine` in both stages
- [ ] `HOSTNAME=0.0.0.0` and `PORT=3000` are set in the image
- [ ] The container process runs as the `node` user, not root
- [ ] `.dockerignore` excludes `infra/`, `.git`, `.env*`, `node_modules`, `.next`
- [ ] `docker build` then `docker run -p 3000:3000` serves the home page
- [ ] `GET /api/health` returns 200 with no AppSync settings present
- [ ] `npm run build` and lint still pass
