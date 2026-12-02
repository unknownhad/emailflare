import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";

type ThemePreference = "system" | "light" | "dark";
type Theme = "light" | "dark";
const STORAGE_KEY = "flaremail.theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";
const ThemeContext = createContext<{
  preference: ThemePreference;
  theme: Theme;
  setPreference(value: ThemePreference): void;
} | undefined>(undefined);

function readPreference(): ThemePreference {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch { /* Private/locked storage must not prevent mailbox access. */ }
  return "system";
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#111d19" : "#116d65");
}

// Apply before React renders to avoid flashing the light palette on reload.
export function initializeTheme() {
  const preference = readPreference();
  applyTheme(preference === "system" ? (matchMedia(DARK_QUERY).matches ? "dark" : "light") : preference);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setValue] = useState<ThemePreference>(readPreference);
  const [systemDark, setSystemDark] = useState(() => matchMedia(DARK_QUERY).matches);
  const theme = preference === "system" ? (systemDark ? "dark" : "light") : preference;
  useLayoutEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    const media = matchMedia(DARK_QUERY);
    const changed = () => setSystemDark(media.matches);
    const stored = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) setValue(readPreference());
    };
    changed();
    media.addEventListener("change", changed);
    window.addEventListener("storage", stored);
    return () => {
      media.removeEventListener("change", changed);
      window.removeEventListener("storage", stored);
    };
  }, []);

  function setPreference(value: ThemePreference) {
    if (!["system", "light", "dark"].includes(value)) return;
    setValue(value);
    try { localStorage.setItem(STORAGE_KEY, value); } catch { /* Remain usable without persistence. */ }
  }

  return <ThemeContext.Provider value={{ preference, theme, setPreference }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("ThemeProvider is required.");
  return context;
}
