import * as React from "react";
import { cn } from "@/lib/utils";

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const { className, ...rest } = props;
  return (
    <select
      data-slot="select"
      className={cn(
        "h-10 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30 outline-none focus-visible:border-ring",
        className
      )}
      {...rest}
    />
  );
}
