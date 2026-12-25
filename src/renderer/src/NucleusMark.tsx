export function NucleusMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="16" cy="16" r="3.4" fill="currentColor" />
      <path
        d="M16 5.6c5.74 0 10.4 4.66 10.4 10.4S21.74 26.4 16 26.4 5.6 21.74 5.6 16 10.26 5.6 16 5.6Z"
        stroke="currentColor"
        strokeOpacity="0.46"
        strokeWidth="1.35"
      />
      <circle cx="25.1" cy="10.2" r="2" fill="currentColor" />
      <circle cx="7.2" cy="21.4" r="1.6" fill="currentColor" fillOpacity="0.7" />
      <circle cx="20.8" cy="25.6" r="1.2" fill="currentColor" fillOpacity="0.55" />
    </svg>
  )
}
