import * as React from "react";
import { cn } from "@/lib/utils";

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  "aria-label": ariaLabel,
  className,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-state={checked ? "checked" : "unchecked"}
      data-slot="switch"
      disabled={disabled}
      onClick={() => {
        if (!disabled) onCheckedChange(!checked);
      }}
      className={cn(
        "w-9 h-5 rounded-full border transition-colors bg-input relative shrink-0 data-[state=checked]:bg-primary data-[state=checked]:border-primary disabled:pointer-events-none disabled:opacity-50",
        checked && "bg-primary border-primary",
        className
      )}
    >
      <span
        aria-hidden="true"
        className="size-4 rounded-full bg-background absolute left-0.5 top-1/2 -translate-y-1/2 transition-transform"
        style={{
          transform: `translateY(-50%) translateX(${checked ? "1rem" : "0"})`,
        }}
      />
    </button>
  );
}
