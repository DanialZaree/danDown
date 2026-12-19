const APPLE_SQUIRCLE_PATH =
  'M 91.628 0 L 164.372 0 C 201.576 0 212.481 0 224.732 6.242 A 57.267 57.267 0 0 1 249.758 31.268 C 256 43.519 256 54.424 256 91.628 L 256 164.372 C 256 201.576 256 212.481 249.758 224.732 A 57.267 57.267 0 0 1 224.732 249.758 C 212.481 256 201.576 256 164.372 256 L 91.628 256 C 54.424 256 43.519 256 31.268 249.758 A 57.267 57.267 0 0 1 6.242 224.732 C 0 212.481 0 201.576 0 164.372 L 0 91.628 C 0 54.424 0 43.519 6.242 31.268 A 57.267 57.267 0 0 1 31.268 6.242 C 43.519 0 54.424 0 91.628 0 Z';

export function BrandLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 200 200"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M0 99.329L100 200L200 99.329L101.333 99.329L200 0L0 0L98.667 99.329L0 99.329Z"
        fillRule="evenodd"
        clipRule="evenodd"
        fill="currentColor"
      />
    </svg>
  );
}

export function BrandSquircleBadge({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 256 256"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <path d={APPLE_SQUIRCLE_PATH} fill="#111113" />
      <g transform="translate(53.76 55.808) scale(0.7424)">
        <path
          d="M0 99.329L100 200L200 99.329L101.333 99.329L200 0L0 0L98.667 99.329L0 99.329Z"
          fillRule="evenodd"
          clipRule="evenodd"
          fill="#FFFFFF"
        />
      </g>
    </svg>
  );
}
