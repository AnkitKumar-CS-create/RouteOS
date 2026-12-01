# RouteOS progress and verification

Verification date: 2 December 2026 (Asia/Kolkata).

## Upstream baseline

- Cloned the original repository into the empty RouteOS workspace. The baseline is `2dff8a9a816bece06620df5321ead3f063acebab` with 192 reachable commits. Created `portfolio-customization` from that commit and retained the MIT license and original copyright.
- Audited the UI, FastAPI routes and services, ORM and Alembic schema, solver and benchmark, simulation and WebSocket manager, Redis cache, Docker configuration, CI, tests, and project guides. The original app already supported orders, fleet, depots, an OR-Tools versus greedy baseline, planning and dispatch, analytics, and live disruptions.
- Frontend `npm run check && npm run build` passed with **83 tests**. Node 25.8.2 produced engine-range warnings. Vite reported a main bundle above 500 kB.
- Backend `python -m pytest -q` passed **121 tests** against a dedicated PostGIS database. The baseline emitted deprecation warnings and warnings about a short test/development signing key.
- Original Docker Compose built and started nginx, the backend, PostGIS 3.4, and Redis. Verified PostgreSQL migration and demo seeding, a frontend HTTP 200, a Redis `PONG`, and a successful synthetic dispatch flow. Confirmed the Docker backend’s optimization service hash matched the upstream source.
- The initial smoke test selected a 30 kg vehicle for 120 kg of deliveries. It assigned one stop as expected but tagged the remaining windowed orders as time-window failures. The verification script now chooses a vehicle that can carry all six and the solver reports an undetermined cause when it cannot diagnose a dropped visit.
- The original acceptance check could race after reading the route count. Order and vehicle state was also read without locks. An input failure between job submission and worker reload could leave the job in `PROCESSING`.

## Customization and integration

- Final automated checks passed **83 frontend tests**, the TypeScript and Vite production build, and **125 backend tests** against PostGIS. New backend coverage exercises overlapping runs, modified order constraints, empty previews, and a worker that loses its available vehicles. Vite still reports the large bundle and the backend dependencies emit deprecation warnings.

- Added depot-aware side-by-side fleet scenarios, transaction locks and stale-input checks, honest unassigned-order labels, bounded planner polling, and persisted errors on failed worker reload. Improved navigation, dashboard, fleet filtering, and analytics.
- Bound demo ports to loopback. Local PostgreSQL already occupied port 5432, so the workspace `.env` uses `POSTGRES_HOST_PORT=55433` and `REDIS_HOST_PORT=56379`. The containers still use their standard internal ports.
- The documented end-to-end script exercised real dispatcher sign-in, six new synthetic orders, synchronous and asynchronous optimization, matching order sets across fleets, and a dispatch race across three HTTP requests. Results were one HTTP 200 and two HTTP 409 responses, with `PLAN_ALREADY_ACCEPTED` and `PLAN_STALE`. It checked each order appeared once, each estimated arrival fell inside its window, and per-route weight stayed within vehicle capacity.
- The same run received a WebSocket snapshot and vehicle-position updates, observed the severe-traffic speed factor of 0.35 and the route-delay event, then successfully reordered pending stops and received the re-optimization event. The smoke fixture stops its simulation and leaves the synthetic routes in the local demo database.
- The Docker health endpoint returned `status=ok`, `database=up`, and `redis=up`. PostGIS-backed radius and route tests exercised actual geography and PostgreSQL behaviour. An isolated PostGIS container used port 55432 so database tests never touched the running app’s database.

## Browser verification

An isolated Chrome profile exercised dispatcher sign-in, desktop navigation, fleet search, the mobile navigation menu and dashboard at 390 px, and two actual optimization jobs from the planner. The planner comparison used the same six orders and objective with different fleets. The displayed one-vehicle scenario served three orders, while the wider fleet supplied a vehicle that served all six. Swapping previews changed the map and the run offered for acceptance. Live Operations rendered vehicle markers from the socket and recorded a severe traffic event in the browser. The screenshots are captured from the running application.

## Measured solver benchmark

Executed on the local arm64 Mac in Python 3.11 using OR-Tools 9.15.6755. The inherited harness uses fixed random seed 123, uniform points around the Delhi NCR depot, 12 identical 600 kg vehicles, a three-second wall-clock budget, and the haversine road-factor estimate. These cases exclude delivery windows. The independent suite and the local six-stop dispatch check exercise windows.

```bash
cd backend
SOLVER_TIME_LIMIT_SECONDS=3 USE_OSRM=false python -m scripts.benchmark --sizes 50 100 250 --vehicles 12
```

| Orders | Upstream solve (ms) | Portfolio solve (ms) | OR-Tools distance (km) | Greedy distance (km) | Reduction | Assigned |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 50 | 3011 | 3017 | 261.6 | 346.8 | 24.6% | 50 / 50 |
| 100 | 3005 | 3007 | 379.1 | 576.4 | 34.2% | 100 / 100 |
| 250 | 3022 | 3023 | 788.0 | 981.3 | 19.7% | 250 / 250 |

Distances and coverage were identical in these two executions. The benchmark reports the solver’s runtime alone. The few milliseconds of variation around the configured budget do not establish a runtime improvement. Percentage reductions are against nearest neighbour on the same input. They do not measure operating savings or expected production results.

## Reproduce the checks

```bash
npm --prefix frontend ci
npm --prefix frontend run check
npm --prefix frontend run build
docker compose config --quiet
docker compose up --build -d
docker compose exec redis redis-cli ping
docker compose exec postgres psql -U routeos -d routeos -c 'SELECT PostGIS_Version();'
docker compose exec backend python -m scripts.verify_dispatch --origin http://localhost:8000 --check-conflicts
```

The verification script creates and dispatches orders in the running local demo. For isolated backend testing, use a dedicated test database as described in [backend/tests/README.md](../backend/tests/README.md) and run `python -m pytest -q` from the backend directory. The PostGIS fixture can recreate its test schema.
