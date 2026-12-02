import { CalendarDays, Cloud, HardDrive, Mail, ListTodo, Video, type LucideIcon } from "lucide-react";
import {
  SERVICE_CATALOG,
  availableServices,
  getService,
  type ServiceDefinition,
  type ServiceId,
  type ServiceProvider,
  type ServiceStatus,
} from "../../shared/services";

export {
  SERVICE_CATALOG,
  availableServices,
  getService,
  type ServiceDefinition,
  type ServiceId,
  type ServiceProvider,
  type ServiceStatus,
};

export const serviceIcons: Record<ServiceId, LucideIcon> = {
  mail: Mail,
  calendar: CalendarDays,
  calls: Video,
  drive: HardDrive,
  tasks: ListTodo,
};

export const serviceProviderIcons: Record<ServiceProvider, LucideIcon> = {
  cloudflare: Cloud,
  google: HardDrive,
};
