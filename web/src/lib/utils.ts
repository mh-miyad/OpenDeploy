import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function relative(epochSeconds: number): string {
  const secs = Math.max(0, Math.floor(Date.now() / 1000) - epochSeconds);
  const ago = (n: number, one: string, about = false) =>
    `${about ? "about " : ""}${n} ${one}${n === 1 ? "" : "s"} ago`;
  if (secs < 60) return "just now";
  if (secs < 3600) return ago(Math.floor(secs / 60), "minute");
  if (secs < 86400) return ago(Math.floor(secs / 3600), "hour", true);
  if (secs < 30 * 86400) return ago(Math.floor(secs / 86400), "day");
  if (secs < 365 * 86400) return ago(Math.floor(secs / 2592000), "month");
  return ago(Math.floor(secs / 31536000), "year");
}
