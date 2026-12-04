export function LogoMark({ className = '' }: { className?: string }) {
  return (
    <span className={`brand__mark ${className}`.trim()} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <circle cx="17.8" cy="6.2" r="2.1" fill="#200a12" opacity="0.85" />
        <path
          d="M4.6 7.4c2.4.8 4.9 1.2 7.4 1.2s5-.4 7.4-1.2"
          stroke="#200a12"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <path
          d="M6.4 9.9h11.2M7.4 9.9v7.4M16.6 9.9v7.4M9.6 12.2h4.8"
          stroke="#200a12"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <path
          d="M3.8 19.2c1.8-1.2 3.5-1.2 5.3 0s3.5 1.2 5.3 0 3.5-1.2 5.3 0"
          stroke="#200a12"
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity="0.55"
        />
      </svg>
    </span>
  )
}

export function Logo() {
  return (
    <span className="brand">
      <LogoMark />
      <span className="brand__name">EasyBangumi</span>
    </span>
  )
}
