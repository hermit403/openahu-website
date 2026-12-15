export function navigationSection(path: string) {
  const normalized = path === "/" ? path : path.replace(/\/+$/, "");
  if (normalized.startsWith("/projects/")) return "/";
  return normalized;
}
