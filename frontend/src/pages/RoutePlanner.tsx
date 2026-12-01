// The core screen: pick orders and vehicles, solve, review, accept.
//
// Mirrors the backend's three-phase workflow, and the middle phase is the point
// - a solved plan is DISPLAYED and nothing is dispatched until "Accept Plan" is
// pressed. Until then the fleet is untouched.
//
// Three panels: pending orders (left), the map (centre), controls and the
// result (right). See pages/README.md.
import { useEffect, useMemo, useState } from "react";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PageHeader } from "../components/Layout";
import { EmptyState, ErrorState, Skeleton, StatusBadge } from "../components/ui";
import { ApiError } from "../api/client";
import { depotApi, optimizationApi, orderApi, vehicleApi } from "../api/endpoints";
import { useToast } from "../stores/toast";
import { useFleetSocket } from "../hooks/useFleetSocket";
import { ROUTE_COLORS, coloredDot, depotIcon } from "../utils/map";
import type { Depot, Objective, OptimizationRun } from "../types";

export default function RoutePlanner() {
  const depots = useQuery({ queryKey: ["depots"], queryFn: depotApi.list });
  const [depotId, setDepotId] = useState<number>();
  const depot = depots.data?.find((item) => item.id === depotId) ?? depots.data?.[0];
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Route Planner" subtitle="Build, compare and dispatch delivery plans"
        actions={depot && <select aria-label="Planning depot" className="input max-w-56"
          value={depot.id} onChange={(event) => setDepotId(Number(event.target.value))}>
          {depots.data?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>} />
      {depot ? <PlannerWorkspace key={depot.id} depot={depot} /> : (
        <div className="p-6">
          {depots.isLoading ? <Skeleton className="h-32" /> :
            <EmptyState title={depots.isError ? "Could not load depots" : "No depots available"} />}
        </div>
      )}
    </div>
  );
}

function PlannerWorkspace({ depot }: { depot: Depot }) {
  const push = useToast((s) => s.push);
  const [objective, setObjective] = useState<Objective>("BALANCED");
  // Sets, not arrays: the only questions asked are "is this selected?" and
  // "toggle it", both O(1) on a Set and O(n) on an array. With 200 orders
  // rendered as checkboxes that difference is worth having.
  const [selOrders, setSelOrders] = useState<Set<number>>(new Set());
  const [selVehicles, setSelVehicles] = useState<Set<number>>(new Set());
  const [run, setRun] = useState<OptimizationRun | null>(null);
  const [reference, setReference] = useState<OptimizationRun | null>(null);
  // The run currently being solved. Kept separately from `run` because it is
  // needed to FILTER incoming progress events, and it is set before any result
  // exists.
  const [jobId, setJobId] = useState<number | null>(null);
  const [progress, setProgress] = useState<{ elapsed: number; budget: number } | null>(null);

  const orders = useQuery({
    queryKey: ["planner-orders", depot.id],
    queryFn: () => orderApi.list({ status: "PENDING", depot_id: depot.id, page_size: 200 }),
  });
  const vehicles = useQuery({
    queryKey: ["planner-vehicles", depot.id],
    queryFn: () => vehicleApi.list({ status: "AVAILABLE", depot_id: depot.id }),
  });

  // The solve runs as a background job, so the request returns immediately with
  // a PROCESSING run. Poll it until it settles; progress arrives over the fleet
  // WebSocket meanwhile. This is what lets the solver use a minutes-long budget
  // instead of whatever an HTTP request will tolerate.
  const runMut = useMutation({
    mutationFn: async () => {
      const queued = await optimizationApi.startJob({
        depot_id: depot.id,
        order_ids: [...selOrders],
        vehicle_ids: [...selVehicles],
        objective,
      });
      // Record the id before polling starts, so progress events arriving for
      // this run are recognised.
      setJobId(queued.id);
      // budget 0 until the first event says what it is; the bar renders a
      // nominal 8% width in the meantime rather than looking stalled at zero.
      setProgress({ elapsed: 0, budget: 0 });
      // Give the default three-minute solver budget time to persist its result.
      const deadline = Date.now() + 5 * 60_000;
      while (Date.now() < deadline) {
        // Sleep FIRST: the run was created a moment ago and cannot be finished
        // yet, so an immediate poll is a wasted request.
        await new Promise((r) => setTimeout(r, 2000));
        const latest = await optimizationApi.get(queued.id);
        if (latest.status === "COMPLETED") return latest;
        // Throwing routes this into the mutation's onError, so a failed solve
        // surfaces as a toast like any other failure.
        if (latest.status === "FAILED") {
          throw new Error(latest.error_message || "Optimization failed");
        }
      }
      throw new Error(`Run #${queued.id} is still processing. Check its status in Optimization Log.`);
    },
    onSuccess: (r) => {
      setRun(r);
      setJobId(null);
      push(`Optimization complete in ${r.execution_time_ms} ms`, "success");
    },
    onError: (e: any) => {
      setJobId(null);
      push(e.message, "error");
    },
  });

  // Progress heartbeats for the run currently being solved.
  // Progress arrives by a DIFFERENT route than the result: polling above detects
  // completion, while the percentage comes from the WebSocket.
  //
  // The `run_id === jobId` test is why the socket handler must see current
  // state - and therefore why useFleetSocket keeps the handler in a ref rather
  // than as an effect dependency. A stale closure would compare against an old
  // jobId and silently drop every event.
  useFleetSocket((e) => {
    if (e.type === "OPTIMIZATION_PROGRESS" && e.data?.run_id === jobId) {
      setProgress({ elapsed: e.data.elapsed_seconds, budget: e.data.budget_seconds });
    }
  });

  const acceptMut = useMutation({
    mutationFn: (id: number) => optimizationApi.accept(id),
    onSuccess: () => {
      push("Plan accepted. Routes are ready for dispatch.", "success");
      // Clear the whole workspace: the plan is now real routes, so leaving it
      // on screen would invite accepting it twice.
      setRun(null);
      setReference(null);
      setSelOrders(new Set());
      setSelVehicles(new Set());
      // Both lists changed server-side - the accepted orders are no longer
      // PENDING and the used vehicles no longer AVAILABLE - so refetch rather
      // than leave a stale picker showing them as selectable.
      orders.refetch();
      vehicles.refetch();
    },
    onError: (error) => {
      push(error.message, "error");
      if (error instanceof ApiError && error.code === "PLAN_STALE") {
        setRun(null);
        setReference(null);
        setSelOrders(new Set());
        setSelVehicles(new Set());
        orders.refetch();
        vehicles.refetch();
      }
    },
  });

  // Toggle membership immutably. A NEW Set every time, because mutating the
  // existing one would not change its identity and React would not re-render.
  const toggle = (set: Set<number>, id: number, setter: (s: Set<number>) => void) => {
    const next = new Set(set);
    next.has(id) ? next.delete(id) : next.add(id);
    setter(next);
  };

  const payload = run?.result_payload;
  // Build one polyline per planned route: depot -> each stop in sequence ->
  // depot, so the closed loop matches what the vehicle will actually drive.
  //
  // useMemo because this runs on every render otherwise, and it is O(routes x
  // stops) - with the map re-rendering on each progress event that adds up.
  const polylines = useMemo(() => {
    if (!payload || !depot) return [];
    return payload.routes.map((r, i) => ({
      color: ROUTE_COLORS[i % ROUTE_COLORS.length],
      positions: [
        [depot.latitude, depot.longitude],
        ...r.stops.map((s) => [s.latitude, s.longitude] as [number, number]),
        [depot.latitude, depot.longitude],
      ] as [number, number][],
      reg: r.registration_number,
    }));
  }, [payload, depot]);

  const comp = payload?.comparison;
  const routeBounds = useMemo(() => polylines.flatMap((line) => line.positions), [polylines]);

  return (
    <div className="grid flex-1 gap-4 p-4 xl:min-h-0 xl:grid-cols-[minmax(12rem,1fr)_minmax(18rem,2fr)_minmax(18rem,1.25fr)]">
        {/* LEFT: pending orders */}
        <div className="card flex max-h-80 flex-col overflow-hidden xl:max-h-none">
          <div className="flex items-center justify-between px-4 py-3">
            <h3 className="text-sm font-semibold">Pending Orders</h3>
            <button
              className="text-xs text-brand-600 hover:underline"
              onClick={() =>
                setSelOrders(new Set((orders.data?.items || []).slice(0, 50).map((o) => o.id)))
              }
            >
              Select 50
            </button>
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto px-3 pb-3">
            {orders.isLoading ? (
              <Skeleton className="h-40" />
            ) : orders.isError ? (
              <ErrorState message="Could not load pending orders." />
            ) : (
              (orders.data?.items || []).map((o) => (
                <label key={o.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-sm ${selOrders.has(o.id) ? "border-brand-400 bg-brand-50" : "border-transparent hover:bg-ink-50"}`}>
                  <input type="checkbox" checked={selOrders.has(o.id)} onChange={() => toggle(selOrders, o.id, setSelOrders)} />
                  <span className="flex-1 truncate">{o.order_number}</span>
                  <span className="text-xs text-ink-400">{o.weight_kg}kg</span>
                  <StatusBadge value={o.priority} />
                </label>
              ))
            )}
          </div>
          <div className="border-t border-ink-200 px-4 py-2 text-xs text-ink-500">{selOrders.size} selected</div>
        </div>

        {/* CENTER: map */}
        <div className="card relative isolate min-h-80 overflow-hidden">
          <MapContainer center={[depot.latitude, depot.longitude]} zoom={11} className="h-full">
            <FitRoutes positions={routeBounds} />
            <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="© OpenStreetMap" />
            {depot && <Marker position={[depot.latitude, depot.longitude]} icon={depotIcon}><Popup>{depot.name}</Popup></Marker>}
            {polylines.map((p, i) => (
              <Polyline key={i} positions={p.positions} pathOptions={{ color: p.color, weight: 4, opacity: 0.8 }} />
            ))}
            {/* Two modes for the same map area: once a plan exists, show its
                stops coloured by route; before that, show the selected orders as
                grey dots so the user can see the shape of what they picked. */}
            {payload
              ? payload.routes.flatMap((r, ri) =>
                  r.stops.map((s) => (
                    <Marker key={`${ri}-${s.order_id}`} position={[s.latitude, s.longitude]} icon={coloredDot(ROUTE_COLORS[ri % ROUTE_COLORS.length])}>
                      <Popup>{s.order_number} · stop {s.stop_sequence} · {r.registration_number}</Popup>
                    </Marker>
                  ))
                )
              : (orders.data?.items || [])
                  .filter((o) => selOrders.has(o.id))
                  .map((o) => <Marker key={o.id} position={[o.latitude, o.longitude]} icon={coloredDot("#94a3b8", 10)} />)}
          </MapContainer>
        </div>

        {/* RIGHT: controls + result */}
        <div className="card flex flex-col xl:overflow-y-auto">
          <div className="space-y-3 border-b border-ink-200 p-4">
            <h3 className="text-sm font-semibold">Available Vehicles</h3>
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {vehicles.isLoading && <Skeleton className="h-20" />}
              {vehicles.isError && <ErrorState message="Could not load available vehicles." />}
              {vehicles.data?.length === 0 && <p className="text-sm text-ink-500">No vehicles available at this depot.</p>}
              {(vehicles.data || []).map((v) => (
                <label key={v.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-sm ${selVehicles.has(v.id) ? "border-brand-400 bg-brand-50" : "border-transparent hover:bg-ink-50"}`}>
                  <input type="checkbox" checked={selVehicles.has(v.id)} onChange={() => toggle(selVehicles, v.id, setSelVehicles)} />
                  <span className="flex-1 truncate">{v.registration_number}</span>
                  <span className="text-xs text-ink-400">{v.capacity_kg}kg</span>
                </label>
              ))}
            </div>
            <button className="text-xs text-brand-600 hover:underline" onClick={() => setSelVehicles(new Set((vehicles.data || []).map((v) => v.id)))}>
              Select all vehicles
            </button>
            <div>
              <label className="label">Objective</label>
              <select className="input" value={objective} onChange={(e) => setObjective(e.target.value as Objective)}>
                <option value="BALANCED">Balanced</option>
                <option value="MIN_DISTANCE">Minimize distance</option>
                <option value="MIN_TIME">Minimize time</option>
              </select>
            </div>
            <button
              className="btn-primary w-full"
              // Guarded four ways, each matching a backend error this avoids
              // provoking: already solving, no orders (422), no vehicles (422),
              // or no depot loaded yet (404).
              disabled={runMut.isPending || acceptMut.isPending || selOrders.size === 0 || selVehicles.size === 0}
              onClick={() => runMut.mutate()}
            >
              {runMut.isPending ? "Optimizing…" : "Optimize Routes"}
            </button>
          </div>

          <div className="flex-1 p-4">
            {runMut.isPending && (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs text-ink-500">
                  <span>Solving…</span>
                  {progress && progress.budget > 0 && (
                    <span className="tabular-nums">
                      {progress.elapsed}s / up to {progress.budget}s
                    </span>
                  )}
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
                  <div
                    className="h-full rounded-full bg-brand-600 transition-all duration-500"
                    style={{
                      // Capped at 99% so the bar never claims completion while
                      // the result is still being written. The 8% fallback gives
                      // it a visible starting width before the first event
                      // reports the budget.
                      width: progress?.budget
                        ? `${Math.min(99, (progress.elapsed / progress.budget) * 100)}%`
                        : "8%",
                    }}
                  />
                </div>
                <p className="text-[11px] leading-relaxed text-ink-400">
                  The solve runs in the background, so it is not limited by how long a request can
                  stay open. It stops early once the search stops improving.
                </p>
                <Skeleton className="h-28" />
              </div>
            )}
            {!run && !runMut.isPending && <EmptyState title="No plan yet" hint="Select orders + vehicles and optimize." />}
            {reference && <ScenarioComparison reference={reference} current={run}
              onClear={() => setReference(null)}
              onSwap={() => { setRun(reference); setReference(run); }}
              busy={runMut.isPending || acceptMut.isPending} />}
            {run && comp && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Plan #{run.id}</h3>
                  {!reference && <button className="btn-ghost" disabled={runMut.isPending}
                    onClick={() => setReference(run)}>Save for comparison</button>}
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <Metric label="Routes" value={comp.optimized.vehicles_used} />
                  <Metric label="Distance" value={`${comp.optimized.total_distance_km} km`} />
                  <Metric label="Duration" value={`${Math.round(comp.optimized.estimated_duration_minutes)} min`} />
                  <Metric label="Assigned" value={comp.optimized.assigned_orders} />
                </div>
                <div className="rounded-lg bg-ink-50 p-3 text-sm">
                  <div className="font-medium text-ink-800">Compared with nearest neighbour</div>
                  <div className="mt-1 grid grid-cols-3 gap-1 text-center text-xs">
                    <BaselineDelta label="distance" value={comp.distance_reduction_pct} />
                    <BaselineDelta label="time" value={comp.time_reduction_pct} />
                    <BaselineDelta label="vehicles" value={comp.vehicles_reduction_pct} />
                  </div>
                  <div className="mt-2 text-xs text-ink-600">
                    Baseline: {comp.baseline.total_distance_km} km / {comp.baseline.vehicles_used} vehicles
                  </div>
                </div>
                {/* Surfaced rather than hidden: a plan that leaves orders behind
                    is a decision the dispatcher needs to see, with the backend's
                    inferred reason for each. */}
                {payload!.unassigned.length > 0 && (
                  <details className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                    <summary className="cursor-pointer font-medium">{payload!.unassigned.length} unassigned orders</summary>
                    <ul className="mt-2 max-h-44 space-y-1 overflow-y-auto">
                      {payload!.unassigned.map((order) => <li key={order.order_id}>
                        {order.order_number} · {unassignedLabel[order.reason] ?? "Could not be scheduled"}
                      </li>)}
                    </ul>
                  </details>
                )}
                <div className="flex gap-2">
                  <button className="btn-primary flex-1" disabled={acceptMut.isPending || runMut.isPending || comp.optimized.vehicles_used === 0} onClick={() => acceptMut.mutate(run.id)}>
                    Accept Plan
                  </button>
                  <button className="btn-ghost flex-1" disabled={acceptMut.isPending} onClick={() => setRun(null)}>Close preview</button>
                </div>
                {payload!.plan_source === "baseline" && (
                  // Be explicit rather than quietly presenting a 0% gain: the
                  // solver ran out of time budget and the greedy plan won.
                  <div className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
                    <b>Nearest-neighbour plan selected.</b> The solver did not beat the nearest-neighbour
                    plan within its {Math.round(run.execution_time_ms! / 1000)}s budget
                    {payload!.solver_plan
                      ? ` (its best was ${payload!.solver_plan.total_distance_km} km on ${payload!.solver_plan.vehicles_used} vehicles)`
                      : ""}
                    , so the better plan was kept. Raise <code>SOLVER_TIME_LIMIT_SECONDS</code> or
                    give the service more CPU to improve on this.
                  </div>
                )}
                <div className="text-[11px] text-ink-400">
                  Solver: {payload!.matrix_source} matrix · objective {run.objective} ·{" "}
                  {run.execution_time_ms} ms
                  {payload!.plan_source ? ` · plan: ${payload!.plan_source}` : ""}
                </div>
              </div>
            )}
          </div>
        </div>
    </div>
  );
}

// A small labelled figure. Local to this file - nothing else uses it, so it
// stays out of components/ui.tsx.
function Metric({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-ink-50 p-2">
      <div className="text-[10px] uppercase text-ink-400">{label}</div>
      <div className="font-semibold">{value}</div>
    </div>
  );
}


function FitRoutes({ positions }: { positions: [number, number][] }) {
  const map = useMap();
  useEffect(() => {
    if (positions.length) map.fitBounds(positions, { padding: [28, 28], maxZoom: 13, animate: false });
  }, [map, positions]);
  return null;
}

function BaselineDelta({ label, value }: { label: string; value: number }) {
  const color = value < 0 ? "text-amber-800" : value > 0 ? "text-green-700" : "text-ink-600";
  return (
    <div>
      <div className={`text-lg font-semibold tabular-nums ${color}`}>{value}%</div>
      {label}
    </div>
  );
}

const unassignedLabel: Record<string, string> = {
  CAPACITY_EXCEEDED: "Exceeds vehicle capacity",
  NO_AVAILABLE_VEHICLE: "No vehicle found for this stop",
  UNKNOWN: "Could not be scheduled",
};

function ScenarioComparison({ reference, current, onClear, onSwap, busy }: {
  reference: OptimizationRun;
  current: OptimizationRun | null;
  onClear: () => void;
  onSwap: () => void;
  busy: boolean;
}) {
  const left = reference.result_payload;
  const right = current?.result_payload;
  const hasAlternative = current && current.id !== reference.id && left && right;
  const sameInputs = hasAlternative && left.order_ids && right.order_ids
    && left.order_ids.join(",") === right.order_ids.join(",")
    && reference.objective === current.objective;
  return (
    <section className="mb-5 space-y-3 rounded-xl border border-brand-200 bg-brand-50 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Fleet comparison</h3>
        <button className="text-sm text-brand-700 underline" onClick={onClear}>Clear</button>
      </div>
      {hasAlternative ? (
        <>
          {!sameInputs && <p role="status" className="text-sm text-amber-800">Order sets or objectives differ. Compare coverage before distance.</p>}
          {sameInputs && left.matrix_source !== right.matrix_source &&
            <p role="status" className="text-sm text-amber-800">Distance sources differ between runs.</p>}
          <table className="w-full text-left text-sm tabular-nums">
            <thead>
              <tr><th scope="col">Metric</th><th scope="col">#{reference.id}</th><th scope="col">#{current.id}</th></tr>
            </thead>
            <tbody>
              {[
                ["Vehicles offered", reference.vehicles_count, current.vehicles_count],
                ["Vehicles used", left.routes.length, right.routes.length],
                ["Assigned", reference.assigned_count, current.assigned_count],
                ["Unassigned", reference.unassigned_count, current.unassigned_count],
                ["Distance (km)", reference.total_distance_after, current.total_distance_after],
                ["Duration (min)", left.comparison.optimized.estimated_duration_minutes, right.comparison.optimized.estimated_duration_minutes],
              ].map(([label, first, second]) => (
                <tr key={label} className="border-t border-brand-200">
                  <th scope="row" className="py-1.5 font-medium">{label}</th><td>{first}</td><td>{second}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn-ghost" disabled={busy} onClick={onSwap}>Preview plan #{reference.id}</button>
        </>
      ) : <p className="text-sm text-ink-600">Plan #{reference.id} saved. Change the fleet selection and optimize again.</p>}
    </section>
  );
}
