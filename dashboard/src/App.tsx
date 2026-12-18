import React, { useEffect, useState } from "react";
import { NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { api, AuthError, post } from "./lib/api";
import { Badge, Icon, Spinner, ToastProvider } from "./components/ui";
import Overview from "./pages/Overview";
import Accounts from "./pages/Accounts";
import Models from "./pages/Models";
import Playground from "./pages/Playground";
import Keys from "./pages/Keys";
import Requests from "./pages/Requests";
import Errors from "./pages/Errors";
import RateLimits from "./pages/RateLimits";
import Settings from "./pages/Settings";
import Docs from "./pages/Docs";

const NAV_GROUPS: Array<{ title: string; items: Array<{ to: string; label: string; icon: string; end?: boolean }> }> = [
  {
    title: "Gateway",
    items: [
      { to: "/", label: "Overview", icon: "dashboard", end: true },
      { to: "/accounts", label: "Accounts", icon: "accounts" },
      { to: "/models", label: "Models", icon: "models" },
      { to: "/playground", label: "Playground", icon: "playground" }
    ]
  },
  {
    title: "Operations",
    items: [
      { to: "/keys", label: "API Keys", icon: "keys" },
      { to: "/requests", label: "Requests", icon: "requests" },
      { to: "/errors", label: "Errors", icon: "errors" },
      { to: "/ratelimits", label: "Rate Limits", icon: "ratelimits" }
    ]
  },
  {
    title: "System",
    items: [
      { to: "/settings", label: "Settings", icon: "settings" },
      { to: "/docs", label: "API Docs", icon: "docs" }
    ]
  }
];
const NAV = NAV_GROUPS.flatMap((g) => g.items);

function LoginPage({ onAuthed }: { onAuthed: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await post("/login", { password });
      onAuthed();
    } catch (err: any) {
      setError(err?.message ?? "Login failed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-sm card p-8 animate-slide-up">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-accent flex items-center justify-center text-white font-bold text-lg shadow-lg shadow-accent/30">V</div>
          <div>
            <h1 className="text-lg font-semibold text-white">VeoBridge</h1>
            <p className="text-xs text-zinc-500">OpenAI-compatible gateway console</p>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">Admin password</label>
            <input
              type="password"
              className="input-base"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your dashboard password"
              autoFocus
            />
          </div>
          {error && <div className="rounded-lg border border-rose2/30 bg-rose2/10 px-3 py-2 text-xs text-rose2">{error}</div>}
          <button type="submit" className="btn-primary w-full" disabled={busy || !password}>
            {busy ? <Spinner className="w-4 h-4" /> : <Icon name="keys" className="w-4 h-4" />}
            Sign in
          </button>
        </form>
        <p className="mt-5 text-[11px] leading-relaxed text-zinc-600">
          The initial password is set via <code className="text-zinc-500">VEOBRIDGE_ADMIN_PASSWORD</code> or generated to{" "}
          <code className="text-zinc-500">data/admin_password.txt</code> on first start.
        </p>
      </div>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => setSidebarOpen(false), [location.pathname]);
  const logout = async () => {
    try {
      await post("/logout");
    } finally {
      navigate("/__login__");
      window.location.reload();
    }
  };
  const current = NAV.find((n) => (n.end ? n.to === location.pathname : location.pathname.startsWith(n.to)));
  return (
    <div className="flex min-h-screen">
      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 z-50 h-screen w-64 shrink-0 border-r border-white/[0.06] bg-ink-900/90 backdrop-blur-xl flex flex-col transition-transform duration-200 lg:translate-x-0 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center gap-3 px-5 h-16 border-b border-white/[0.06]">
          <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center text-white font-bold shadow-lg shadow-accent/25">V</div>
          <div className="flex-1">
            <div className="text-sm font-semibold text-white leading-tight">VeoBridge</div>
            <div className="text-[10px] text-zinc-500 leading-tight">v1.1.0</div>
          </div>
          <button className="lg:hidden btn-ghost !p-1.5" onClick={() => setSidebarOpen(false)} aria-label="Close menu">
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 py-4">
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="mb-5 last:mb-0">
              <div className="px-3.5 pb-1.5 text-[10px] font-semibold uppercase tracking-widest text-zinc-600">{group.title}</div>
              <div className="space-y-1">
                {group.items.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end}>
                    {({ isActive }) => (
                      <span
                        className={`relative flex items-center gap-3 rounded-xl py-2 pl-2.5 pr-3 text-sm transition-all duration-150 ${
                          isActive ? "bg-accent/15 font-medium text-accent-bright shadow-[inset_0_0_0_1px_rgba(99,102,241,0.25)]" : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                        }`}
                      >
                        {isActive && <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-accent-bright" />}
                        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${isActive ? "bg-accent/25 text-accent-bright" : "bg-white/[0.04]"}`}>
                          <Icon name={item.icon} className="w-4 h-4 shrink-0" />
                        </span>
                        {item.label}
                      </span>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="p-3 border-t border-white/[0.06]">
          <button onClick={logout} className="flex w-full items-center gap-3 rounded-xl py-2 pl-2.5 pr-3 text-sm text-zinc-400 hover:bg-rose2/10 hover:text-rose2 transition-colors">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.04]">
              <Icon name="logout" className="w-4 h-4" />
            </span>
            Sign out
          </button>
        </div>
      </aside>
      {sidebarOpen && <div className="fixed inset-0 z-40 bg-black/60 lg:hidden" onClick={() => setSidebarOpen(false)} />}

      {/* Main */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 border-b border-white/[0.06] bg-ink-950/80 backdrop-blur-xl flex items-center gap-3 px-4 sm:px-6">
          <button className="lg:hidden btn-ghost !p-2" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
            <Icon name="menu" className="w-5 h-5" />
          </button>
          <div className="text-sm font-medium text-zinc-300">{current?.label ?? "VeoBridge"}</div>
          <div className="ml-auto flex items-center gap-3">
            <Badge tone="success">
              <span className="w-1.5 h-1.5 rounded-full bg-mint animate-pulse-soft" /> Server up
            </Badge>
          </div>
        </header>
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1400px] w-full mx-auto">{children}</main>
        <footer className="px-6 py-4 text-center text-[11px] text-zinc-600">VeoBridge · OpenAI-compatible bridge for veoaifree.com · use responsibly and within the upstream's terms</footer>
      </div>
    </div>
  );
}

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  useEffect(() => {
    api("/me")
      .then(() => setAuthed(true))
      .catch((err) => setAuthed(err instanceof AuthError ? false : false));
  }, []);
  if (authed === null) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Spinner className="w-8 h-8 text-accent" />
      </div>
    );
  }
  if (!authed) {
    return (
      <ToastProvider>
        <LoginPage onAuthed={() => setAuthed(true)} />
      </ToastProvider>
    );
  }
  return (
    <ToastProvider>
      <Shell>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/accounts" element={<Accounts />} />
          <Route path="/models" element={<Models />} />
          <Route path="/playground" element={<Playground />} />
          <Route path="/keys" element={<Keys />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="/errors" element={<Errors />} />
          <Route path="/ratelimits" element={<RateLimits />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/docs" element={<Docs />} />
          <Route path="*" element={<Overview />} />
        </Routes>
      </Shell>
    </ToastProvider>
  );
}
