interface EveLogoProps {
  size?: number;
  showWordmark?: boolean;
}

export function EveLogo({ size = 34, showWordmark = true }: EveLogoProps) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      <span
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          overflow: 'hidden',
          border: '1.6px solid var(--border-strong)',
          boxShadow: '0 0 14px var(--accent-soft)',
          background: '#16131d',
          display: 'inline-flex',
          flexShrink: 0,
        }}
      >
        <img
          src="/images/eve-avatar.jpg"
          alt="Eve"
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            objectPosition: 'center 24%',
          }}
        />
      </span>
      {showWordmark && (
        <span
          className="font-display"
          style={{
            fontSize: size >= 40 ? 38 : 27,
            fontWeight: 600,
            letterSpacing: '0.14em',
            color: 'var(--accent)',
            lineHeight: 1,
          }}
        >
          EVE
        </span>
      )}
    </span>
  );
}
