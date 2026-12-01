# RouteOS learning and interview notes

## Start with one workflow

Run the app, choose six nearby orders from one depot, and compare a one-vehicle solve with a solve that offers a second vehicle. Look at order coverage before kilometres. Preview the run you want and accept it. Try accepting the same run again through Swagger while signed in and inspect the HTTP 409. Move to Live Operations and watch a vehicle position change as you apply traffic.

| Concept | What to inspect | Exercise |
| --- | --- | --- |
| Graphs | [matrix.py](../backend/app/optimization/matrix.py) turns geographic points into a complete weighted graph. Weights represent distance or travel time. | Draw a depot and three orders. List the legs in a closed route, including the return. |
| Optimization | [baseline.py](../backend/app/optimization/baseline.py) makes local greedy decisions. [solver.py](../backend/app/optimization/solver.py) searches many possible assignments. | Reduce vehicle capacity and predict which orders become individually impossible. Then solve and compare. |
| OR-Tools | [types.py](../backend/app/optimization/types.py) defines solver inputs. Cumulative capacity, distance, and time limit each vehicle route. | Trace one order's weight from the API to the capacity callback. Explain why an integer model rounds demand up. |
| FastAPI | [optimization.py](../backend/app/api/routes/optimization.py) maps HTTP endpoints to services. Pydantic validates input, while dependencies supply the user and database session. | Open Swagger and compare the synchronous route-run endpoint with the 202 job endpoint. |
| React | [RoutePlanner.tsx](../frontend/src/pages/RoutePlanner.tsx) uses state for the current selections and result. TanStack Query owns the server-side lists, and mutations submit commands. | Switch depots and explain why using the depot ID as the workspace component key resets the selection. |
| PostGIS | [queries.py](../backend/app/geospatial/queries.py) uses geography and meter-based distance and radius operations. | Call the nearby-orders endpoint with two different radii and compare the returned orders. |
| WebSockets | [manager.py](../backend/app/websocket/manager.py) broadcasts messages, and [useFleetSocket.ts](../frontend/src/hooks/useFleetSocket.ts) connects and retries on disconnect. | Inspect the network frames, identify the initial snapshot, then trigger traffic and locate the delay event. |
| Transactions | [optimization_service.py](../backend/app/services/optimization_service.py) locks the run, vehicles, and orders before writing assignments. | Draw a timeline for two requests that want the same vehicle. Mark where one waits and where it returns a conflict. |

## 60-second pitch

RouteOS is a delivery-planning and fleet-simulation project built on an open-source FastAPI and React application. A dispatcher selects a depot, orders, and vehicles. OR-Tools builds routes subject to capacity, travel, and delivery windows, and the service compares them against greedy nearest neighbour.

My portfolio branch adds fleet scenario comparison and strengthens the dispatch transaction. A dispatcher can solve the same orders with two fleets, compare assignment and distance, then choose which map preview to accept. I used PostgreSQL row locks and eligibility checks to prevent competing plans from claiming the same resources. I verified that with concurrent HTTP requests, then checked the accepted route’s capacity, delivery windows, live WebSocket tracking, and response to simulated traffic.

## 90-second pitch

RouteOS helps a dispatcher turn pending deliveries into checked routes and track their execution in a simulation. The upstream application includes OR-Tools, PostGIS, Redis, and a FastAPI WebSocket stream. I extended that workflow in a portfolio branch.

I started by running the original stack and testing it against a real PostGIS instance. Then I added a depot-aware planner with a side-by-side comparison of fleet capacity choices. It records the actual order IDs and vehicle IDs used in each run so the UI can flag input changes. The table shows order coverage with distance and duration so fewer kilometres do not hide missed deliveries.

The reliability change was more important than the UI. Two requests could both see a resource as available and try to dispatch it. I lock the run and shared resources, then recheck eligibility inside the transaction that writes the routes, stops, and assignments. I verified competing requests against PostgreSQL and ran the full workflow through a traffic incident and live stop reordering. I also measured the inherited solver versus its greedy baseline on fixed synthetic data and documented the run time, assignment counts, and distance.

## Interview questions and answers

**Why is vehicle routing harder than finding a shortest path?**  
A shortest path chooses how to move between two vertices. This vehicle routing problem also chooses which vehicle serves each order and the order of its visits. Capacity, deadlines, service time, and vehicle limits constrain those choices. The pairwise matrix supplies the cost of a move inside that larger problem.

**What does an OR-Tools dimension do?**  
A dimension constrains a value that accumulates along a route. For example, the capacity value grows when a vehicle serves an order, and its upper bound is that vehicle’s capacity. Time grows by travel and service duration. Time slack permits waiting, and constrained arrival values enforce windows.

**How can a solution be feasible with unassigned orders?**  
Each visit is optional at a penalty. A feasible plan satisfies the constraints on the visited stops. It can leave a stop out when servicing it would break a constraint or cost more than the configured penalty. The solver does not return a dependable cause for every dropped node, so the UI reports confirmed capacity failures and leaves ambiguous cases undetermined.

**Why compare with nearest neighbour?**  
A greedy plan is a quick, understandable baseline. Starting from the depot, it favours the closest next stop that fits the route it is constructing. The solver can take a different order of visits or redistribute work across vans. Measure both on the same inputs and inspect assignment first. A shorter plan that serves fewer deliveries can be worse.

**Why persist a preview?**  
The dispatcher reviews a concrete result, including estimated arrival times. Solving again at dispatch could produce different routes. Saving the preview as JSONB makes it possible to replay that result, and saving operational records as rows makes individual stops easy to update.

**How do the row locks protect dispatch?**  
The run lock serializes accept and discard decisions for that run. Locks on shared vehicles and orders serialize conflicts across different runs. The second transaction checks eligibility after it acquires the locks and observes assignments committed by the first. A fixed resource lock order lowers deadlock risk. PostgreSQL also enforces the uniqueness of route codes.

**What happens if the client retries after the commit?**  
The server sees routes for the run and returns `PLAN_ALREADY_ACCEPTED` with HTTP 409. The retry has no duplicate side effect. A caller can refresh active routes to recover the committed state.

**Why use both HTTP and WebSockets?**  
HTTP is convenient for commands, authentication, and fetching durable run results. WebSockets allow the server to push transient events such as a vehicle position. Polling the run over HTTP still yields its completed result if progress events are missed.

**What do Redis and PostGIS contribute?**  
PostGIS stores geography points and answers meter-based spatial queries in the database. Redis holds short-lived aggregates so frequent dashboard reads avoid repeating costly queries. Durable orders, runs, routes, stops, and telemetry are stored in PostgreSQL.

**How would you scale the demo to multiple API workers?**  
Move job ownership and progress to a durable queue or worker system. Introduce shared event fan-out and a durable simulation owner per route. Add authenticated WebSocket admission, and add a recovery policy for in-flight jobs after process failure. The database locks can already coordinate accepts across API workers connected to the same PostgreSQL database.

**What do the benchmark numbers establish?**  
They measure the solver against greedy on three fixed synthetic input sizes under a configured three-second budget. All orders were assigned in those runs. The run does not estimate production fuel savings or generalize to other geographies, deadlines, or fleets.

## Resume bullets

- Extended an MIT-licensed logistics platform with a depot-aware React and TypeScript planner that compares competing fleet configurations using assignment coverage, distance, duration, and vehicle utilization.
- Hardened FastAPI plan acceptance with PostgreSQL row locking, stale-input validation, and atomic writes across routes, stops, orders, and vehicles. Verified that concurrent requests produced one dispatch.
- Verified synthetic fulfillment through a Docker Compose stack with PostgreSQL/PostGIS and Redis, covering capacity, delivery windows, WebSocket telemetry, and traffic-triggered stop re-optimization.
- Benchmarked OR-Tools against greedy nearest neighbour on fixed 50-, 100-, and 250-order cases. Measured 19.7%–34.2% shorter estimated routes with full assignment at each size.
