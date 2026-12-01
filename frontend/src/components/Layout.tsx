// The application shell and the shared page header.
//
// Presentational only — neither component fetches anything. Layout reads the
// auth store purely to render the user's name and the sign-out button.
import { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../stores/auth";

// The single source of the sidebar. Adding a screen means one entry here plus
// one <Route> in App.tsx — nothing else.
const NAV = [
  // `end: true` is REQUIRED on this one. Its path is "/", which is a prefix of
  // every other route, and NavLink matches by prefix by default — so without
  // `end` the Dashboard link would render as active on every single page.
  { to: "/", label: "Dashboard", icon: "▚", end: true },
  { to: "/orders", label: "Orders", icon: "▤" },
  { to: "/fleet", label: "Fleet", icon: "▦" },
  { to: "/depots", label: "Depots", icon: "◈" },
  { to: "/planner", label: "Route Planner", icon: "✦" },
  { to: "/routes", label: "Active Routes", icon: "➟" },
  { to: "/live", label: "Live Operations", icon: "◉" },
  { to: "/analytics", label: "Analytics", icon: "▨" },
  { to: "/optimization", label: "Optimization Log", icon: "❋" },
  // Note /settings is deliberately absent — it is reached from the user block
  // at the bottom of the sidebar instead of the main nav.
];

/**
 * The frame every signed-in screen renders inside.
 *
 * Mounted ONCE by App.tsx as the parent route, so navigating between screens
 * swaps only the <Outlet/> content — the sidebar is never remounted, which is
 * why moving around does not flash the shell.
 */
export function Layout() {
  const { user, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    // h-screen + overflow-hidden here, with overflow-y-auto on <main> below, is
    // what pins the sidebar while the content scrolls. It is also what gives
    // the map screens a bounded height to fill: RoutePlanner and LiveOps rely
    // on this, since Leaflet needs a container with a real height.
    <div className="flex h-dvh flex-col overflow-hidden md:flex-row">
      <div className="flex items-center justify-between bg-ink-900 px-4 py-3 text-white md:hidden">
        <NavLink to="/" onClick={() => setMenuOpen(false)}><Wordmark /></NavLink>
        <button type="button" className="rounded-md border border-white/30 px-3 py-2 text-sm"
          aria-controls="workspace-navigation" aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}>
          {menuOpen ? "Close menu" : "Menu"}
        </button>
      </div>
      <aside id="workspace-navigation" className={`${menuOpen ? "flex" : "hidden"} max-h-[62dvh] shrink-0 flex-col overflow-y-auto bg-ink-900 text-white md:flex md:max-h-none md:w-60`}>
        <NavLink to="/" className="mx-5 my-6 hidden md:block"><Wordmark /></NavLink>
        <nav aria-label="Workspace" className="flex-1 space-y-1 px-3 py-2">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              onClick={() => setMenuOpen(false)}
              // NavLink passes its own active state to a className function,
              // so the highlight needs no manual comparison against the
              // current location.
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  isActive ? "bg-brand-400/20 text-brand-200" : "text-slate-300 hover:bg-white/10 hover:text-white"
                }`
              }
            >
              <span aria-hidden="true" className="w-5 text-center text-brand-300">{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-white/15 p-3">
          {/* The user's name doubles as the link to Settings. */}
          <NavLink to="/settings" onClick={() => setMenuOpen(false)} className="block rounded-lg px-3 py-2 text-sm text-white hover:bg-white/10">
            {/* Optional chaining because Layout can render for the instant
                before the auth store settles. */}
            <div className="font-medium">{user?.name}</div>
            <div className="text-[11px] text-ink-400">{user?.role}</div>
          </NavLink>
          {/* No confirmation: logout only drops a local token, so it costs
              nothing to undo by signing in again. */}
          <button className="btn mt-1 w-full border border-white/15 text-slate-200 hover:bg-white/10" onClick={logout}>
            Sign out
          </button>
        </div>
      </aside>

      {/* The only scrolling region. <Outlet/> is where the matched child route
          renders — see the nested routes in App.tsx. */}
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-ink-50">
        <Outlet />
      </main>
    </div>
  );
}

/**
 * The title bar at the top of every screen.
 *
 * Used by all ten pages, which is what makes them look like one application.
 * Lives here rather than in ui.tsx because it is part of the page frame rather
 * than a reusable widget.
 *
 * `subtitle` is a ReactNode, not a string, so a page can pass markup — LiveOps
 * puts its live connection indicator there.
 */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-ink-200 bg-white px-4 py-5 sm:px-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-sm text-ink-400">{subtitle}</p>}
      </div>
      {/* Right-aligned action slot. Pages pass `editable && <button/>`, so a
          VIEWER simply gets nothing here. */}
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

function Wordmark() {
  return (
    <span className="flex items-center gap-3">
      <span aria-hidden="true" className="grid size-9 place-items-center rounded-lg bg-brand-300 font-bold text-ink-900">R</span>
      <span className="text-xl font-bold tracking-tight">RouteOS</span>
    </span>
  );
}
