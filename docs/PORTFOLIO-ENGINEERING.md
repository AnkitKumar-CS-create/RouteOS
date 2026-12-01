# RouteOS engineering guide

## Architecture

```mermaid
flowchart LR
    U[Dispatcher browser] --> N[nginx or Vite]
    N --> R[React workspace]
    R --> Q[TanStack Query]
    R --> Z[Zustand session and toasts]
    R --> L[Leaflet maps]
    L --> OSM[OpenStreetMap tiles]
    Q -->|REST and bearer token| F[FastAPI routers and role dependencies]
    F --> D[Services and async SQLAlchemy]
    D --> P[(PostgreSQL and PostGIS)]
    D --> C[(Redis dashboard and analytics cache)]
    F --> J[Process-local asyncio optimization jobs]
    J -->|Load input and save JSONB result| P
    J -->|CPU work in worker thread| S[OR-Tools and greedy baseline]
    S --> M[Haversine or OSRM matrix]
    F --> E[Simulation engine]
    E -->|Route progress and telemetry| P
    J --> W[WebSocket manager]
    E --> W
    W -->|Snapshot and events| R
    A[Alembic and synthetic seeder] --> P
```

| Layer | Source and responsibility |
| --- | --- |
| Browser | [App.tsx](../frontend/src/App.tsx) gates routes and renders the shared navigation. [endpoints.ts](../frontend/src/api/endpoints.ts) holds REST calls. [RoutePlanner.tsx](../frontend/src/pages/RoutePlanner.tsx) manages selections, comparison, and preview. |
| API | [main.py](../backend/app/main.py) mounts REST and WebSocket routers. [auth.py](../backend/app/api/dependencies/auth.py) loads the user from a bearer token and enforces role boundaries. |
| Orchestration | [optimization_service.py](../backend/app/services/optimization_service.py) resolves inputs, runs the solver and baseline, stores the result, and commits accepted plans. |
| Storage | [0001_initial.py](../backend/alembic/versions/0001_initial.py) installs the schema and PostGIS. [session.py](../backend/app/db/session.py) owns the async connection pool and request transaction lifecycle. |
| Live operations | [engine.py](../backend/app/simulation/engine.py) interpolates positions, advances stops, and persists simulated delivery status. [simulation_service.py](../backend/app/services/simulation_service.py) handles disruptions and stop reordering. [useFleetSocket.ts](../frontend/src/hooks/useFleetSocket.ts) handles browser reconnects. |

## Relational model

```mermaid
erDiagram
    DEPOT ||--o{ ORDER : serves
    DEPOT ||--o{ VEHICLE : houses
    DEPOT ||--o{ ROUTE : originates
    DEPOT ||--o{ OPTIMIZATION_RUN : scopes
    OPTIMIZATION_RUN o|--o{ ROUTE : produces
    VEHICLE o|--o{ ROUTE : executes
    ROUTE ||--o{ ROUTE_STOP : sequences
    ORDER ||--o{ ROUTE_STOP : referenced_by
    VEHICLE ||--o{ VEHICLE_LOCATION_HISTORY : emits
    ROUTE o|--o{ VEHICLE_LOCATION_HISTORY : records
    ROUTE o|--o{ DELIVERY_EVENT : records
    ORDER o|--o{ DELIVERY_EVENT : records
```

Orders keep latitude and longitude for clients, plus a PostGIS geography point for radius and distance queries. Runs store solver summaries and the proposed route/stop data in JSONB. An accepted run becomes relational routes and stops, which the engine can update independently. Redis caches dashboard and analytics results with short TTLs. PostgreSQL owns operational state. See [ORM models](../backend/app/models/README.md), [geospatial queries](../backend/app/geospatial/queries.py), and [cache helpers](../backend/app/core/redis.py).

## End-to-end path

```mermaid
sequenceDiagram
    participant UI as React planner
    participant API as FastAPI
    participant DB as PostgreSQL
    participant Job as OR-Tools worker
    participant WS as Simulation and WebSocket
    UI->>API: POST /api/v1/optimization/jobs
    API->>DB: Validate depot, pending orders, available vehicles
    API-->>UI: 202 and run ID
    API->>Job: Run optimizer and greedy baseline
    par Progress
        API-->>UI: WebSocket progress events
    and Result
        Job-->>API: Feasible routes, metrics, and unassigned stops
        API->>DB: Save completed JSONB preview
        UI->>API: GET /api/v1/optimization/runs/{id}
        API-->>UI: Stored preview
    end
    UI->>API: POST /api/v1/optimization/runs/{id}/accept
    API->>DB: Lock, revalidate, write routes and assignments, commit
    API-->>UI: Routes with ordered stops
    UI->>API: Start simulation and apply traffic
    API->>WS: Advance vehicles and estimate delay
    WS-->>UI: Location, route-delay and re-optimization events
```

The planner derives both comparison columns from completed runs. The API stores the resolved order and vehicle IDs so the UI can flag a changed order set even when the counts match. Either column can become the active map preview. A run is only materialized when explicitly accepted.

During acceptance, a lock on the run serializes accept and discard. Each request then locks the referenced vehicles and orders in ID order. After obtaining those locks it verifies that resources are still eligible and that stored order constraints still match for new runs. Runs created before this branch remain readable and use available fields for acceptance checks. The transaction writes everything at once. An overlapping plan receives `PLAN_STALE` if another accepted plan has taken its resources. A duplicate dispatch receives `PLAN_ALREADY_ACCEPTED`. Route codes derived from run ID and position can be generated safely by different accepts.

## How routing works

1. **Model a graph.** Node 0 is the depot. Each order is another node. The travel matrix estimates distance and duration for every ordered pair. The default matrix uses haversine distance times a configurable road factor. Optional OSRM supplies road-network costs with fallback. The matrix has quadratic space in the number of nodes. [matrix.py](../backend/app/optimization/matrix.py)
2. **Define constraints.** OR-Tools maps its internal routing indices to delivery nodes. A capacity dimension accumulates integer kilograms, with demands rounded up and capacities rounded down. A distance dimension caps the complete tour, including the final leg. The time dimension includes travel and service minutes and can wait for an opening window. Arrival windows limit service start. [solver.py](../backend/app/optimization/solver.py)
3. **Search and score.** A first-solution heuristic builds a starting assignment. Guided local search explores alternatives under a wall-clock budget. Depending on the objective, arc cost emphasizes distance, time, or both. Fixed vehicle costs discourage opening additional routes. Priority-scaled disjunction penalties let the solver drop infeasible or expensive stops while favouring high-priority service. The budget limits how long it searches for a better solution.
4. **Compare against greedy.** Nearest neighbour visits the closest next feasible stop for each vehicle using the same business inputs. The service compares coverage first, then a cost proxy, and offers the preferred feasible plan. Distance savings on partial plans should be read alongside coverage. The direct benchmark reports OR-Tools and greedy separately. [baseline.py](../backend/app/optimization/baseline.py) · [optimization_service.py](../backend/app/services/optimization_service.py)
5. **Execute in simulation.** The engine uses persisted routes, publishes location events, and updates delivery state. A disruption changes simulated speed. A dispatcher can ask the service to re-sequence pending stops for the same vehicle from its current position. It uses a single-vehicle solve and retains the original completed stops.

## Current limits

- Solver times and distances are estimates. The integer-minute planning model rounds travel, and the map renders straight segments between stops.
- The inherited re-optimizer omits initial delivery-window constraints. Traffic delay and late-order estimates are approximate.
- Optimization tasks and WebSockets live in a single API process. A process restart can leave an unfinished run in history. The planner ends polling after five minutes and reports the run ID for follow-up.
- The original demo seeds public demo accounts. The WebSocket telemetry stream accepts a local connection without authentication. Compose exposes ports on loopback.
- Driver shifts, mandatory breaks, and CSV order imports are outside this branch’s selected scope.
