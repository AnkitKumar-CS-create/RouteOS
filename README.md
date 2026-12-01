# RouteOS

**Intelligent Logistics & Fleet Optimization Platform**

Plan delivery routes, compare fleets before dispatch, and follow simulated vehicles through traffic disruptions. RouteOS uses a FastAPI backend, OR-Tools, PostgreSQL/PostGIS, Redis, and a React/TypeScript workspace.

![RouteOS dispatch dashboard with seeded demo data](docs/screenshots/portfolio/dashboard.png)

## Run locally

Start Docker Desktop or a compatible Docker Engine with Compose. From this checkout, run:

```bash
cp -n .env.example .env
docker compose up --build -d
curl http://localhost:8000/health
```

Open [RouteOS](http://localhost:5173) and use the seeded dispatcher account `dispatcher@routeos.dev` with password `dispatch12345`. The backend applies Alembic migrations, enables PostGIS, and seeds one depot, 20 vehicles, and 150 synthetic Delhi NCR orders. [Swagger UI](http://localhost:8000/docs) documents the API. If an existing service uses port 5432 or 6379, change `POSTGRES_HOST_PORT` or `REDIS_HOST_PORT` in `.env`. Compose binds all published ports to the local machine.

## Demo walkthrough

1. In **Orders**, inspect or add synthetic deliveries. In **Fleet**, search by registration, driver, or type and filter by availability.
2. Open **Route Planner**, choose a depot, select orders and available vehicles, and optimize. Inspect the closed tours, the greedy baseline, and the full list of unassigned orders.
3. Save the plan for comparison, change the vehicle selection, and solve again. Compare served and unserved orders, vehicles offered and used, estimated distance, and duration. Preview either run before accepting it. The comparison stays in the current depot workspace and flags mismatched order sets or objectives.
4. Accept a feasible plan and open **Live Operations**. Start the simulation, select an active route, apply severe traffic, and re-optimize the remaining stops.
5. Review **Analytics** and adjust the summary period. The chart panels retain their own reporting windows.

![Two fleet scenarios in the RouteOS planner](docs/screenshots/portfolio/planner-comparison.png)

[Mobile dashboard](docs/screenshots/portfolio/dashboard-mobile.png) · [Live Operations during a traffic disruption](docs/screenshots/portfolio/live-operations.png)

## Portfolio contributions

| Contribution | Implementation |
| --- | --- |
| Fleet scenario comparison | The planner reuses the existing optimization jobs and compares the actual inputs and outcomes stored with each run. |
| Dispatch concurrency | PostgreSQL row locks serialize decisions for the same run and protect shared vehicles and orders across competing runs. A single transaction saves routes, stops, and assignment state. Duplicate accepts keep the existing HTTP 409 contract. |
| Infeasible plan handling | Dispatch rejects empty and stale plans. The planner exposes all unassigned orders, and the solver avoids assigning an unverified cause to a dropped stop. |
| Operations workspace | Responsive navigation, dashboard shortcuts and retry feedback, fleet search and status filtering, and a date-range analytics summary. |

The six-stop integration check exercised capacity, delivery windows, WebSocket telemetry, severe traffic, and live stop reordering. The three-second synthetic benchmark measured distance reductions of **19.7%–34.2%** versus greedy nearest neighbour across three sizes, with full assignment in each case. These measurements describe the inherited solver on fixed test inputs. See the [verification log](docs/PORTFOLIO-VERIFICATION.md) for methods, results, and limitations.

## Technical documentation

- [Architecture, data model, request flow, and optimization](docs/PORTFOLIO-ENGINEERING.md)
- [Learning notes, interview pitches, questions, and resume bullets](docs/PORTFOLIO-INTERVIEW.md)
- [Progress and verification log](docs/PORTFOLIO-VERIFICATION.md)
- [Upstream architecture](architecture/ARCHITECTURE.md), [end-to-end walkthrough](architecture/END-TO-END.md), and [troubleshooting](docs/TROUBLESHOOTING.md)
- [Original README at the upstream baseline](https://github.com/dhanoliya-ji/ROUTE-OPTIMIZATION-SYSTEM/blob/2dff8a9a816bece06620df5321ead3f063acebab/README.md)

Fleet movement is synthetic. Local distances use haversine estimates with a road factor by default. Initial plans account for delivery windows, while the inherited disruption re-optimizer focuses on the order of remaining stops. The demo uses process-local jobs and telemetry, and its WebSocket endpoint is intended for the local demo.

## Attribution

RouteOS is based on the [original project by dhanoliya-ji](https://github.com/dhanoliya-ji/ROUTE-OPTIMIZATION-SYSTEM). This branch builds on the upstream application, algorithms, tests, and documentation. Copyright © 2026 dhanoliya-ji. Distributed under the [MIT License](LICENSE).
