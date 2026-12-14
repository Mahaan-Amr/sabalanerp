"use client";

import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { InquiryButton } from "./design";

const themeKey = "sabalan-inquiry-theme";

export function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark" | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem(themeKey);
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const current = saved === "light" || saved === "dark"
        ? saved
        : preference.matches ? "dark" : "light";
      document.documentElement.dataset.theme = current;
      setTheme(current);
    };
    sync();
  }, []);

  function toggle() {
    const current = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = current;
    localStorage.setItem(themeKey, current);
    setTheme(current);
  }

  return (
    <InquiryButton type="button" aria-label={theme === "dark" ? "فعال‌کردن حالت روشن" : "فعال‌کردن حالت تاریک"} onClick={toggle}>
      {theme === "dark" ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
    </InquiryButton>
  );
}
