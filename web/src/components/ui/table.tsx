import * as React from "react";
import { cn } from "@/lib/utils";

function Table({
  className,
  children,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="table-container"
      className={cn("overflow-auto rounded-xl border", className)}
      {...props}
    >
      <table data-slot="table" className="w-full caption-bottom">
        {children}
      </table>
    </div>
  );
}

function TableHeader({
  className,
  children,
  ...props
}: React.ComponentProps<"thead">) {
  return (
    <thead data-slot="table-header" className={cn("border-b", className)} {...props}>
      {children}
    </thead>
  );
}

function TableBody({
  className,
  children,
  ...props
}: React.ComponentProps<"tbody">) {
  return (
    <tbody data-slot="table-body" className={cn("divide-y", className)} {...props}>
      {children}
    </tbody>
  );
}

function TableRow({
  className,
  children,
  ...props
}: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn("hover:bg-muted/40", className)}
      {...props}
    >
      {children}
    </tr>
  );
}

function TableHead({
  className,
  children,
  ...props
}: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "px-4 py-3 text-left text-sm font-medium text-muted-foreground",
        className
      )}
      {...props}
    >
      {children}
    </th>
  );
}

function TableCell({
  className,
  children,
  ...props
}: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn("px-4 py-3 text-sm align-middle", className)}
      {...props}
    >
      {children}
    </td>
  );
}

export { Table, TableHeader, TableBody, TableRow, TableHead, TableCell };
