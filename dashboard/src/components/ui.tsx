import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

// ── Icons (inline, no external deps) ─────────────────────────────────
const ICON_PATHS: Record<string, string> = {
  dashboard: "M3 3h7v7H3V3zm0 11h7v7H3v-7zm11-11h7v7h-7V3zm0 11h7v7h-7v-7z",
  accounts: "M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 7a4 4 0 100 8 4 4 0 000-8zm13 14v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75",
  models: "M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5",
  playground: "M8 10h8M8 14h5m-9 7l3.5-3.5A8 8 0 1112 20a7.96 7.96 0 01-4.5-1.4L4 21z",
  keys: "M21 2l-2 2m-7.6 7.6a5.5 5.5 0 11-7.78 7.78 5.5 5.5 0 017.78-7.78zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4",
  requests: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  errors: "M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z",
  ratelimits: "M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z",
  settings: "M12 15a3 3 0 100-6 3 3 0 000 6zm7.43-3a7.43 7.43 0 00-.1-1.2l2.1-1.64a.5.5 0 00.12-.64l-2-3.46a.5.5 0 00-.61-.22l-2.49 1a7.7 7.7 0 00-2.07-1.2l-.38-2.65A.5.5 0 0013.6 2h-4a.5.5 0 00-.5.42l-.38 2.65a7.7 7.7 0 00-2.07 1.2l-2.49-1a.5.5 0 00-.61.22l-2 3.46a.5.5 0 00.12.64L3.77 11.2a7.43 7.43 0 000 2.4l-2.1 1.64a.5.5 0 00-.12.64l2 3.46c.13.22.4.31.61.22l2.49-1a7.7 7.7 0 002.07 1.2l.38 2.65a.5.5 0 00.5.42h4a.5.5 0 00.5-.42l.38-2.65a7.7 7.7 0 002.07-1.2l2.49 1c.22.09.48 0 .61-.22l2-3.46a.5.5 0 00-.12-.64l-2.1-1.64c.06-.4.1-.8.1-1.2z",
  docs: "M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6zM14 2v6h6M16 13H8m8 4H8m2-8H8",
  logout: "M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4m7 14l5-5-5-5m5 5H9",
  refresh: "M23 4v6h-6M1 20v-6h6m21-2a9 9 0 01-15.5 6.4L1 10m23 10a9 9 0 00-15.5-6.4M23 14",
  plus: "M12 5v14m-7-7h14",
  play: "M5 3l14 9-14 9V3z",
  stop: "M6 6h12v12H6z",
  copy: "M9 9h11v11H9V9zM5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1",
  send: "M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z",
  image: "M3 5a2 2 0 012-2h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V5zM15 9a1.5 1.5 0 11-3 0 1.5 1.5 0 013 0zM21 15l-5-5L5 21",
  check: "M20 6L9 17l-5-5",
  x: "M18 6L6 18M6 6l12 12",
  bolt: "M13 2L3 14h9l-1 8 10-12h-9l1-8z",
  menu: "M3 6h18M3 12h18M3 18h18",
  trash: "M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"
};

export function Icon({ name, className = "w-5 h-5" }: { name: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d={ICON_PATHS[name] ?? ICON_PATHS.dashboard} />
    </svg>
  );
}

// ── Toasts ───────────────────────────────────────────────────────────
type Toast = { id: number; kind: "success" | "error" | "info"; message: string };
const ToastContext = createContext<(kind: Toast["kind"], message: string) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);
  const push = useCallback((kind: Toast["kind"], message: string) => {
    const id = ++idRef.current;
    setToasts((t) => [...t, { id, kind, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="fixed bottom-5 right-5 z-[100] flex flex-col gap-2 w-[min(92vw,380px)]">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`animate-slide-up rounded-xl border px-4 py-3 text-sm shadow-xl backdrop-blur-md flex items-start gap-2.5 ${
              t.kind === "success"
                ? "border-mint/30 bg-mint/10 text-mint"
                : t.kind === "error"
                  ? "border-rose2/30 bg-rose2/10 text-rose2"
                  : "border-accent/30 bg-accent/10 text-accent-bright"
            }`}
          >
            <Icon name={t.kind === "success" ? "check" : t.kind === "error" ? "errors" : "bolt"} className="w-4 h-4 mt-0.5 shrink-0" />
            <span className="leading-snug break-words">{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ── Primitives ───────────────────────────────────────────────────────
export function Card({ children, className = "", hover = false }: { children: React.ReactNode; className?: string; hover?: boolean }) {
  return <div className={`card ${hover ? "card-hover" : ""} ${className}`}>{children}</div>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 mb-6 animate-fade-in">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">{title}</h1>
        {subtitle && <p className="text-sm text-zinc-400 mt-1 max-w-2xl">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Badge({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "success" | "warn" | "danger" | "accent" }) {
  const tones: Record<string, string> = {
    neutral: "bg-white/[0.06] text-zinc-300 border-white/10",
    success: "bg-mint/10 text-mint border-mint/25",
    warn: "bg-amberx/10 text-amberx border-amberx/25",
    danger: "bg-rose2/10 text-rose2 border-rose2/25",
    accent: "bg-accent/15 text-accent-bright border-accent/30"
  };
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${tones[tone]}`}>{children}</span>;
}

export function Stat({ label, value, hint, icon }: { label: string; value: React.ReactNode; hint?: string; icon?: string }) {
  return (
    <Card hover className="p-5 animate-slide-up">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">{label}</span>
        {icon && (
          <span className="text-accent-bright/70">
            <Icon name={icon} className="w-5 h-5" />
          </span>
        )}
      </div>
      <div className="mt-2 text-2xl font-semibold text-white tabular-nums">{value}</div>
      {hint && <div className="mt-1 text-xs text-zinc-500">{hint}</div>}
    </Card>
  );
}

export function Spinner({ className = "w-5 h-5" }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
    </svg>
  );
}

export function EmptyState({ icon = "docs", title, hint }: { icon?: string; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center animate-fade-in">
      <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-zinc-500">
        <Icon name={icon} className="w-7 h-7" />
      </div>
      <p className="mt-4 text-sm font-medium text-zinc-300">{title}</p>
      {hint && <p className="mt-1 text-xs text-zinc-500 max-w-sm">{hint}</p>}
    </div>
  );
}

export function Modal({ open, onClose, title, children, width = "max-w-lg" }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; width?: string }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (open) window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-fade-in" onClick={onClose} />
      <div className={`relative w-full ${width} card animate-slide-up p-6`}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-white">{title}</h2>
          <button className="btn-ghost !p-2" onClick={onClose} aria-label="Close">
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn-ghost !px-2.5 !py-1.5 text-xs"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          const el = document.createElement("textarea");
          el.value = value;
          document.body.appendChild(el);
          el.select();
          document.execCommand("copy");
          document.body.removeChild(el);
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      <Icon name={copied ? "check" : "copy"} className="w-3.5 h-3.5" />
      {copied ? "Copied" : label}
    </button>
  );
}

export function Sparkline({ data, className = "", stroke = "#818cf8" }: { data: number[]; className?: string; stroke?: string }) {
  if (!data.length) return <div className={className} />;
  const max = Math.max(...data, 1);
  const w = 100;
  const h = 28;
  const step = data.length > 1 ? w / (data.length - 1) : w;
  const points = data.map((d, i) => `${i * step},${h - (d / max) * (h - 4) - 2}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={className} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill="none" stroke={stroke} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-zinc-400 mb-1.5">{label}</span>
      {children}
      {hint && <span className="block mt-1 text-[11px] text-zinc-500">{hint}</span>}
    </label>
  );
}
