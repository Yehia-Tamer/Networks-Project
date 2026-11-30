// The app mark: a yellow speech bubble on graphite (same drawing as public/favicon.svg).
export default function Logo({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="logo">
      <rect width="64" height="64" rx="16" fill="var(--text)" />
      <path
        d="M18 20h20a8 8 0 0 1 8 8v4a8 8 0 0 1-8 8h-9l-8 6v-6h-3a8 8 0 0 1-8-8v-4a8 8 0 0 1 8-8z"
        fill="var(--you)"
      />
    </svg>
  );
}
