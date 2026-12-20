import React from "react";
import * as Lucide from "lucide-react";

const { icons } = Lucide;

// Exports of lucide-react that are not icons.
const NOT_ICONS = new Set(["icons", "Icon", "createLucideIcon", "LucideProvider", "useLucideContext"]);

// "eye-off" / "eye_off" / "eye off" / "loader2" -> "EyeOff" / "Loader2"
const toPascal = (s) =>
  String(s)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");

const isComponent = (c) =>
  c != null && (typeof c === "function" || (typeof c === "object" && "$$typeof" in c));

const cache = new Map();

// Resolve an icon name to a lucide component. Tries the current names first,
// then lucide's alias exports (old names such as Loader2, HelpCircle,
// CheckCircle2, AlertTriangle), each as given and in PascalCase.
export function resolveIcon(name) {
  if (!name || typeof name !== "string") return null;
  if (cache.has(name)) return cache.get(name);
  const pascal = toPascal(name);
  let found = null;
  for (const key of [name, pascal]) {
    if (icons?.[key]) { found = icons[key]; break; }
  }
  if (!found) {
    for (const key of [name, pascal]) {
      if (!NOT_ICONS.has(key) && isComponent(Lucide[key])) { found = Lucide[key]; break; }
    }
  }
  cache.set(name, found);
  return found;
}

function Icon({
  name,
  size = 24,
  color = "currentColor",
  className = "",
  strokeWidth = 2,
  ...props
}) {
  const IconComponent = resolveIcon(name);

  if (!IconComponent) {
    // Fallback to a grey question mark if the icon is not found
    const Fallback = icons?.CircleHelp;
    if (Fallback) {
      return (
        <Fallback
          size={size}
          color="gray"
          strokeWidth={strokeWidth}
          className={className}
          {...props}
        />
      );
    }
    return null;
  }

  return (
    <IconComponent
      size={size}
      color={color}
      strokeWidth={strokeWidth}
      className={className}
      {...props}
    />
  );
}
export default Icon;
