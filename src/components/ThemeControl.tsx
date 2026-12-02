import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "../theme";

export default function ThemeControl() {
  const { preference, setPreference } = useTheme();
  const Icon = preference === "system" ? Monitor : preference === "dark" ? Moon : Sun;
  return <label className="theme-control" title="Mailbox appearance">
    <Icon size={15} aria-hidden="true" />
    <select aria-label="Color theme" value={preference} onChange={(event) => {
      const value = event.target.value;
      if (value === "system" || value === "light" || value === "dark") setPreference(value);
    }}>
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  </label>;
}
