"""Exercise a running local demo stack. Creates synthetic orders and dispatches them."""
from __future__ import annotations

import argparse
import asyncio
import json
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import httpx
from websockets.asyncio.client import connect


async def verify(origin: str, check_conflicts: bool) -> None:
    if urlsplit(origin).hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Use a local RouteOS demo instance")
    async with httpx.AsyncClient(base_url=origin, timeout=60) as api:
        async def request(method, path, **kwargs):
            response = await api.request(method, path, **kwargs)
            response.raise_for_status()
            return response.json()

        health = await request("GET", "/health")
        assert health["status"] == "ok", health
        assert not health["simulation_running"], "Stop the local demo simulation first"
        prefix = "/api/v1"
        token = await request("POST", prefix + "/auth/login", data={
            "username": "dispatcher@routeos.dev", "password": "dispatch12345",
        })
        api.headers["Authorization"] = f"Bearer {token['access_token']}"
        depots = await request("GET", prefix + "/depots")
        depot = depots[0]
        vehicles = await request("GET", prefix + "/vehicles", params={
            "status": "AVAILABLE", "depot_id": depot["id"],
        })
        vehicles = [vehicle for vehicle in vehicles if vehicle["capacity_kg"] >= 120]
        assert len(vehicles) >= 2
        start = datetime.now(timezone.utc).replace(second=0, microsecond=0)
        end = start + timedelta(hours=4)
        orders = []
        for offset in range(1, 7):
            orders.append(await request("POST", prefix + "/orders", json={
                "depot_id": depot["id"], "customer_name": f"QA stop {offset}",
                "delivery_address": f"{offset} Verification Lane",
                "latitude": depot["latitude"] + offset * 0.012,
                "longitude": depot["longitude"] + (offset % 3) * 0.018,
                "weight_kg": 20, "service_time_minutes": 5,
                "delivery_window_start": start.isoformat(), "delivery_window_end": end.isoformat(),
            }))
        body = {
            "depot_id": depot["id"], "order_ids": [order["id"] for order in orders],
            "vehicle_ids": [vehicles[0]["id"]], "objective": "BALANCED",
        }
        opt = prefix + "/optimization"
        first = await request("POST", opt + "/run", json=body)
        assert first["assigned_count"] == len(orders), first
        if check_conflicts:
            second = await request("POST", opt + "/jobs", json={
                **body, "vehicle_ids": [vehicle["id"] for vehicle in vehicles[:2]],
            })
            for _ in range(90):
                await asyncio.sleep(1)
                second = await request("GET", f"{opt}/runs/{second['id']}")
                if second["status"] != "PROCESSING":
                    break
            assert second["status"] == "COMPLETED", second
            assert first["result_payload"]["order_ids"] == second["result_payload"]["order_ids"]
            assert first["vehicles_count"] == 1 and second["vehicles_count"] == 2
            print(f"Scenarios #{first['id']} and #{second['id']} solved over the same six orders.", flush=True)
            first_path = f"{opt}/runs/{first['id']}/accept"
            second_path = f"{opt}/runs/{second['id']}/accept"
            responses = await asyncio.gather(
                api.post(first_path), api.post(first_path), api.post(second_path)
            )
            assert sorted(response.status_code for response in responses) == [200, 409, 409], [
                response.text for response in responses
            ]
            routes = next(response.json() for response in responses if response.is_success)
            conflict_codes = [response.json()["error"]["code"] for response in responses if response.is_error]
            assert "PLAN_STALE" in conflict_codes, conflict_codes
            print(f"Concurrent acceptance: one commit, conflicts {conflict_codes}", flush=True)
        else:
            routes = await request("POST", f"{opt}/runs/{first['id']}/accept")

        capacity = {vehicle["id"]: vehicle["capacity_kg"] for vehicle in vehicles}
        weights = {order["id"]: order["weight_kg"] for order in orders}
        seen = []
        for route in routes:
            stops = route["stops"]
            assert sum(weights[stop["order_id"]] for stop in stops) <= capacity[route["vehicle_id"]]
            for stop in stops:
                assert start <= datetime.fromisoformat(stop["estimated_arrival"]) <= end
                seen.append(stop["order_id"])
        assert sorted(seen) == sorted(body["order_ids"])
        print(f"Health, sign-in, storage, capacity and six delivery windows passed ({first['execution_time_ms']} ms solve).", flush=True)

        socket_origin = origin.replace("https://", "wss://").replace("http://", "ws://")
        async with connect(socket_origin + "/ws/fleet") as socket:
            assert json.loads(await asyncio.wait_for(socket.recv(), 5))["type"] == "SNAPSHOT"
            async def wait_for(event_type, route_id):
                async with asyncio.timeout(15):
                    while True:
                        event = json.loads(await socket.recv())
                        if event["type"] == event_type and event["data"].get("route_id") == route_id:
                            return event

            sim = prefix + "/simulation"
            route_id = max(routes, key=lambda route: len(route["stops"]))["id"]
            try:
                started = await request("POST", sim + "/start", json={"speed_multiplier": 1})
                assert started["started"], started
                await wait_for("VEHICLE_LOCATION_UPDATED", route_id)
                traffic = await request("POST", sim + "/traffic", json={"route_id": route_id, "severity": "severe"})
                assert traffic["speed_factor"] == 0.35, traffic
                await wait_for("ROUTE_DELAYED", route_id)
                reroute = await request("POST", f"{sim}/routes/{route_id}/reoptimize")
                assert reroute["reoptimized"], reroute
                await wait_for("ROUTE_REOPTIMIZED", route_id)
                print(f"WebSocket telemetry, severe traffic and live re-optimization passed on route {route_id}.")
            finally:
                await request("POST", sim + "/stop")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://localhost:8000")
    parser.add_argument("--check-conflicts", action="store_true")
    args = parser.parse_args()
    asyncio.run(verify(args.origin.rstrip("/"), args.check_conflicts))
