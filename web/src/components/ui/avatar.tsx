import * as React from "react";
import { cn } from "@/lib/utils";

function Avatar({ className, children, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar"
      className={cn(
        "relative size-8 rounded-lg overflow-hidden shrink-0",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

function AvatarFallback({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="avatar-fallback"
      className={cn(
        "flex h-full w-full items-center justify-center bg-muted text-xs font-medium",
        className
      )}
      {...props}
    >
      {children}
    </span>
  );
}

export { Avatar, AvatarFallback };
