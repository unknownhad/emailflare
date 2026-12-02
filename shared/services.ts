/**
 * The platform catalog is deliberately provider-neutral.
 *
 * A service can be hosted in the owner's Cloudflare account while also
 * supporting optional Google adapters. Provider credentials and sync state
 * never belong in this catalog.
 */
export type ServiceId = "mail" | "calendar" | "calls" | "drive" | "tasks";
export type ServiceProvider = "cloudflare" | "google";
export type ServiceStatus = "active" | "planned";

export interface ServiceDefinition {
  id: ServiceId;
  label: string;
  route: string;
  status: ServiceStatus;
  providers: readonly ServiceProvider[];
  description: string;
}

export const SERVICE_CATALOG = [
  {
    id: "mail",
    label: "Mail",
    route: "/",
    status: "active",
    providers: ["cloudflare"],
    description: "Private mail stored in the owner's Cloudflare account.",
  },
  {
    id: "calendar",
    label: "Flare Calendar",
    route: "/calendar",
    status: "planned",
    providers: ["cloudflare", "google"],
    description: "A local calendar first, with optional Google Calendar sync.",
  },
  {
    id: "calls",
    label: "Flare Calls",
    route: "/calls",
    status: "planned",
    providers: ["cloudflare"],
    description: "Owner-controlled calls backed by a supported Cloudflare media product.",
  },
  {
    id: "drive",
    label: "Flare Drive",
    route: "/drive",
    status: "planned",
    providers: ["google"],
    description: "An optional, explicitly authorized Google Drive connection.",
  },
  {
    id: "tasks",
    label: "Tasks",
    route: "/tasks",
    status: "planned",
    providers: ["cloudflare", "google"],
    description: "Local tasks with optional Google Tasks synchronization.",
  },
] as const satisfies readonly ServiceDefinition[];

export function getService(id: string) {
  return SERVICE_CATALOG.find((service) => service.id === id);
}

export function availableServices() {
  return SERVICE_CATALOG.filter((service) => service.status === "active");
}
