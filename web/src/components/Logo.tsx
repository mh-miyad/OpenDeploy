export function Logo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M16 4.5A12 12 0 1 0 27.5 16M15.5 16.5 27 5M19.5 4H28v8.5" />
    </svg>
  );
}
