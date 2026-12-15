# Local Docker resources

Use the same commands from the repository root on each development machine. Each machine owns its own Docker images, RAM and volumes. The commands require a local Docker socket and the existing `sabalanerp-local` project.

- Run `npm run docker:local:resources` to see free host RAM, checkout disk space, the Docker engine memory ceiling and the number of eligible old images. On Windows the report also measures the host volume for Docker Desktop's configured `CustomWslDistroDir` when available. Host free space can differ from space inside Docker's virtual disk.
- Run `npm run docker:local:resources -- --databases` with local PostgreSQL running to group database sizes and session counts by ERP, recovery and QA, known test harnesses and other databases. An idle database can still be in use. The query only reads statistics.
- Run `npm run docker:local:up` for normal startup or `npm run docker:dev` for Compose Watch. Both print host resources. They reuse the current backend and frontend images only when both match the resolved build settings, Dockerfiles and local COPY inputs, including uncommitted changes. Changing modes or missing ownership labels triggers a build.
- Run `npm run docker:local:rebuild` or `npm run docker:dev -- --build` to explicitly request a build, for example after updating a base image. Docker may still use its layer cache.

Compose Watch always starts fresh backend and frontend containers from the selected images. This discards writable-layer edits from earlier sessions, including deleted migrations. PostgreSQL and Redis start with recreation disabled. Changes to either shared package rebuild both consumers. Watch rebuilds carry a separate `watch-rebuild` marker because they can no longer claim the startup fingerprint. The next managed startup rebuilds the pair if either image carries this marker.

The standard frontend runtime defaults to 4 GiB. Node defaults to 3072 MiB of old space per process to leave room for native allocations and other processes. If a workspace needs more, adjust `LOCAL_FRONTEND_MEMORY_LIMIT` and `LOCAL_FRONTEND_NODE_OPTIONS` together. The setting does not cap the Docker daemon or change unrelated WSL distributions.

After successful managed startup the launcher retains the newest eligible untagged fallback per service for each of the fingerprinted and Watch builds and removes older eligible images by immutable ID without force or parent pruning. Eligibility requires Compose ownership, the local build marker, a valid input fingerprint or the Watch marker, known labels, no tags or repository digests, and no running or stopped container references. Any additional label, including `io.sabalanerp.local.protect`, excludes the image from removal. If inspection fails, cleanup stops.

Image cleanup leaves containers, databases, volumes, backup files, legacy images without fingerprints, and build caches untouched. Shared layers and virtual disk allocation can delay visible host disk savings. This housekeeping cannot guarantee enough space for every future build.
