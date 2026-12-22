import { Cast, Laptop, MonitorSpeaker, Smartphone, Speaker, Tablet, type LucideIcon } from "lucide-react";
import type { Target } from "../lib/types";

export const DEVICE_ICONS: Record<Target["type"], LucideIcon> = {
  desktop: Laptop,
  phone: Smartphone,
  tablet: Tablet,
  player: MonitorSpeaker,
  cast: Cast,
  sonos: Speaker,
  dlna: Speaker,
  snapcast: Speaker,
};
