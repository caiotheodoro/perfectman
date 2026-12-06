# Release-image smoke check

Round-17 static smoke: `node scripts/check-docker-workspace-manifests.mjs` verifies that both Dockerfiles copy all seven workspace package manifests before `pnpm install --frozen-lockfile`, so workspace resolution cannot silently omit `hotel`, `kb`, or `web`. A full Docker build was not assumed in this shared VM lane; when Docker is available, build the image and run the compiled health/help entrypoint before release.
