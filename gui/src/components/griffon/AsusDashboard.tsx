import { useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  BatteryCharging,
  Check,
  Fan,
  Gauge,
  Gpu,
  LayoutGrid,
  Leaf,
  Moon,
  Settings2,
  SlidersHorizontal,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { AsusDashboardElement, GriffonActionHandler, GriffonStore } from "@/components/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { dashboardState } from "@/lib/asusDashboard";
import type { ActionState } from "@/lib/griffonStore";
import GriffonRange from "./GriffonRange";
import GriffonSwitch from "./GriffonSwitch";

const TABS = [
  ["Overview", LayoutGrid],
  ["Performance", Gauge],
  ["Cooling", Fan],
  ["GPU", Gpu],
  ["Battery", BatteryCharging],
  ["System", Settings2],
] as const;

const PROFILES = new Map<string, [LucideIcon, string]>([
  ["quiet", [Moon, "Prioritizes quieter operation for lighter tasks."]],
  ["low_power", [Leaf, "Reduces power consumption for longer sessions on battery."]],
  ["balanced", [SlidersHorizontal, "Balances performance, power use and fan noise."]],
  ["performance", [Zap, "Prioritizes speed for demanding workloads. Fans may run faster."]],
  ["custom", [Settings2, "Uses the custom profile configured on this device."]],
]);

type View = ReturnType<typeof dashboardState>;
type Props = {
  element: AsusDashboardElement;
  store: GriffonStore;
  actionState: ActionState;
  onAction?: GriffonActionHandler;
};

function ProfileBanner({ profile, onAction }: Pick<View, "profile"> & Pick<Props, "onAction">) {
  if (!profile) return null;
  const current = profile.options?.find((option) => option.value === profile.value);
  const [Icon, description] = PROFILES.get(profile.value ?? "") ?? [
    Gauge,
    "Profile reported by asusd.",
  ];
  return (
    <section className="relative isolate overflow-hidden rounded-2xl border border-primary/30 bg-gradient-to-br from-primary/20 via-primary/10 to-card p-5 sm:p-7">
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 -z-10 h-full w-1/2 text-primary opacity-25"
        viewBox="0 0 500 180"
        preserveAspectRatio="none"
        fill="none"
      >
        {Array.from({ length: 18 }, (_, i) => (
          <path
            key={i}
            stroke="currentColor"
            d={`M0 ${205 + i * 5} C 210 ${140 - i * 7} 240 ${260 - i * 9} 510 ${-35 + i * 6}`}
          />
        ))}
      </svg>
      <div className="flex flex-wrap items-center justify-between gap-6">
        <div className="flex min-w-0 items-center gap-4">
          <span className="rounded-2xl bg-primary p-3 text-primary-foreground">
            <Icon className="size-7" />
          </span>
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              Active profile
            </p>
            <h3 className="text-3xl font-semibold tracking-tight">
              {current?.label ?? profile.value}
            </h3>
          </div>
        </div>
        <div
          role="group"
          aria-label={profile.label}
          aria-busy={profile.pending}
          className="flex flex-wrap gap-1 rounded-xl border bg-background/80 p-1"
        >
          {profile.options?.map((option) => {
            const selected = option.value === profile.value;
            const Mode = PROFILES.get(option.value)?.[0] ?? Gauge;
            return (
              <button
                type="button"
                key={option.value}
                aria-pressed={selected}
                disabled={profile.disabled}
                className="flex flex-auto items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                onClick={() => {
                  if (!selected && profile.action)
                    void onAction?.(profile.action, { id: profile.id, value: option.value });
                }}
              >
                <Mode className="size-4" />
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
      <p className="mt-4 max-w-prose text-sm text-foreground/75">{description}</p>
    </section>
  );
}

function display(value: number | null | undefined, unit: string) {
  return value == null ? "Unavailable" : `${value}${unit}`;
}

function Summary({
  title,
  icon: Icon,
  value,
  note,
  percent,
  open,
}: {
  title: string;
  icon: LucideIcon;
  value: string;
  note: string;
  percent?: number | null;
  open: () => void;
}) {
  return (
    <button
      type="button"
      onClick={open}
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-5 text-left transition-colors hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex w-full items-center gap-2 text-sm font-medium">
        <Icon className="size-5 text-primary" />
        {title}
        <ArrowUpRight className="ml-auto size-4 text-muted-foreground" />
      </span>
      <span className="break-words text-2xl font-semibold tracking-tight tabular-nums">
        {value}
      </span>
      <span className="mt-auto text-sm text-muted-foreground">{note}</span>
      {percent != null && (
        <span aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-primary" style={{ width: percent + "%" }} />
        </span>
      )}
    </button>
  );
}

function Details({
  title,
  rows,
  children,
}: {
  title: string;
  rows: [string, string][];
  children?: ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <h3 className="font-semibold">{title}</h3>
      <dl className="divide-y">
        {rows.map(([name, value], index) => (
          <div key={index} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </section>
  );
}

export default function AsusDashboard({ element, store, actionState, onAction }: Props) {
  const [tab, setTab] = useState("Overview");
  const {
    metrics: m,
    version,
    stale,
    profile,
    limit,
    switches,
  } = dashboardState(element, store, actionState);
  const banner = <ProfileBanner profile={profile} onAction={onAction} />;
  const slider = limit && <GriffonRange element={limit} onAction={onAction} />;
  const toggles = switches.map((control) => (
    <GriffonSwitch key={control.id} element={control} onAction={onAction} />
  ));
  const paired = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,21rem),1fr))] gap-4";
  const remaining =
    m.minutes === null ? "Unavailable" : `${Math.floor(m.minutes / 60)} h ${m.minutes % 60} min`;
  const fanRows: [string, string][] = m.fans.map((fan) => [fan.label, display(fan.rpm, " RPM")]);
  const cpu = display(m.cpuTemp, " °C");
  const gpu = display(m.gpuTemp, " °C");
  const service = version ? "asusd " + version : "asusd";
  return (
    <Tabs id={element.id} value={tab} onValueChange={setTab} className="min-w-0 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-2">
        <div className="min-w-0 overflow-x-auto pb-1">
          <TabsList aria-label="ASUS controls" variant="line">
            {TABS.map(([name, Icon]) => (
              <TabsTrigger key={name} value={name} className="px-3 after:bg-primary">
                <Icon />
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span
            className={
              stale ? "size-2 rounded-full bg-amber-500" : "size-2 rounded-full bg-emerald-500"
            }
          />
          {service} · {stale ? "Stale" : "Connected"}
        </span>
      </div>
      {stale && (
        <p
          role="status"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
        >
          These readings may be outdated. Controls will return when the service refreshes.
        </p>
      )}
      <TabsContent value="Overview" className="space-y-5">
        {banner}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-4">
          <Summary
            title="Battery"
            icon={BatteryCharging}
            value={display(m.battery, "%")}
            percent={m.battery}
            note={
              [m.status, limit && "Limit " + limit.value + "%"].filter(Boolean).join(" · ") ||
              "No battery data"
            }
            open={() => setTab("Battery")}
          />
          <Summary
            title="Cooling"
            icon={Fan}
            value={
              m.fans.length
                ? m.fans
                    .slice(0, 2)
                    .map((f) => f.rpm)
                    .join(" / ") + " RPM"
                : "RPM unavailable"
            }
            note={
              m.fans
                .slice(0, 2)
                .map((f) => f.label)
                .join(" / ") || (m.cpuTemp != null ? "CPU " + cpu : "No fan readings")
            }
            open={() => setTab("Cooling")}
          />
          <Summary
            title="GPU"
            icon={Gpu}
            value={m.usage != null ? display(m.usage, "% load") : (m.powerState ?? gpu)}
            percent={m.usage}
            note={m.gpu ?? "No device name reported"}
            open={() => setTab("GPU")}
          />
        </div>
        {(limit || switches.length > 0) && (
          <section className="space-y-3">
            <h3 className="text-lg font-semibold">Quick settings</h3>
            <div className={paired}>
              {limit && <div className="rounded-xl border bg-card p-5">{slider}</div>}
              {switches.length > 0 && <div className="grid gap-3">{toggles}</div>}
            </div>
          </section>
        )}
      </TabsContent>
      <TabsContent value="Performance" className="space-y-4">
        {banner}
        <Details
          title="Platform"
          rows={[
            ["CPU temperature", cpu],
            ["Profile control", profile ? "Available" : "Unavailable"],
          ]}
        >
          {profile?.options?.map((option) => (
            <div key={option.value} className="flex items-center gap-3 text-sm">
              {profile.value === option.value ? (
                <Check aria-label="Active" className="size-4 shrink-0 text-primary" />
              ) : (
                <span className="size-4 shrink-0" />
              )}
              <span>
                <strong>{option.label}</strong> ·{" "}
                {PROFILES.get(option.value)?.[1] ?? "Device profile"}
              </span>
            </div>
          ))}
        </Details>
      </TabsContent>
      <TabsContent value="Cooling" className={paired}>
        <Details title="Fans" rows={fanRows.length ? fanRows : [["Fan speed", "Unavailable"]]}>
          <p className="text-sm text-muted-foreground">
            Fan speeds are read-only. Fan curve editing is unavailable.
          </p>
        </Details>
        <Details
          title="Temperatures"
          rows={[
            ["CPU", cpu],
            ["GPU", gpu],
          ]}
        />
      </TabsContent>
      <TabsContent value="GPU">
        <Details
          title={m.gpu ?? "Graphics processor"}
          rows={[
            ["Power state", m.powerState ?? "Unavailable"],
            ["GPU load", display(m.usage, "%")],
            ["Temperature", gpu],
            ["Device power", display(m.power, " W")],
          ]}
        >
          <p className="text-sm text-muted-foreground">Graphics mode switching is unavailable.</p>
        </Details>
      </TabsContent>
      <TabsContent value="Battery" className={paired}>
        <Details
          title="Battery"
          rows={[
            ["Charge", display(m.battery, "%")],
            ["Status", m.status ?? "Unavailable"],
            ["Health", display(m.health, "%")],
            ["Estimated time left", remaining],
          ]}
        />
        {limit && (
          <section className="space-y-5 rounded-xl border bg-card p-5">
            <h3 className="font-semibold">Charge limit</h3>
            {slider}
            <div role="group" aria-label="Charge limit presets" className="flex flex-wrap gap-2">
              {[60, 80, 100].map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={limit.value === value}
                  disabled={limit.disabled}
                  className="rounded-lg border px-4 py-2 text-sm font-medium aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  onClick={() => {
                    if (limit.action && value !== limit.value)
                      void onAction?.(limit.action, { id: limit.id, value });
                  }}
                >
                  {value}%
                </button>
              ))}
            </div>
          </section>
        )}
      </TabsContent>
      <TabsContent value="System" className={paired}>
        <Details
          title="System service"
          rows={[
            ["Service", service],
            ["Readings", stale ? "Out of date" : "Current"],
          ]}
        />
        {switches.length > 0 && <div className="grid gap-3">{toggles}</div>}
      </TabsContent>
    </Tabs>
  );
}
