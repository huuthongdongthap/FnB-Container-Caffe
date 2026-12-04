/* ─── AURA CAFE Design DNA tokens (DESIGN.md) ───────────────────────────────
 * Canonical project palette: deep navy #00142c, silver-blue primary #b8c7e2,
 * chrome secondary #c6c6c7, warm bronze tertiary #efbd8a.
 * Fonts: Libre Caslon Text (display), Space Grotesk (body).
 * 8px base grid. MD3 corner tokens: 8/12/16/28px, pill 9999px.
 */
export const POS_STYLES = `
  :root {
    --aura-bg-page: #00142c;
    --aura-surface: #00142c;
    --aura-surface-container-low: #061c35;
    --aura-surface-container: #0b203a;
    --aura-surface-container-high: #172b45;
    --aura-on-surface: #d4e3ff;
    --aura-on-surface-variant: #c5c6cd;
    --aura-primary: #b8c7e2;
    --aura-on-primary: #223146;
    --aura-secondary: #c6c6c7;
    --aura-on-secondary: #2f3132;
    --aura-tertiary: #efbd8a;
    --aura-on-tertiary: #472a03;
    --aura-tertiary-container: #291500;
    --aura-outline: #8e9097;
    --aura-outline-variant: #44474d;
    --aura-error: #ffb4ab;
    --aura-on-error: #690005;
    --aura-error-container: #93000a;
    --aura-on-error-container: #ffdad6;
    --aura-bronze-glow: 0 0 20px rgba(212, 165, 116, 0.15);
    --aura-bronze-glow-hover: 0 0 30px rgba(212, 165, 116, 0.35);
    --aura-glass-bg: rgba(255, 255, 255, 0.05);
    --aura-glass-border: 1px solid rgba(198, 198, 199, 0.15);
    --aura-font-body: 'Space Grotesk', Inter, sans-serif;
    --aura-font-display: 'Libre Caslon Text', 'EB Garamond', Georgia, serif;
    --aura-radius-sm: 8px;
    --aura-radius-md: 12px;
    --aura-radius-lg: 16px;
    --aura-radius-full: 9999px;
  }

  .glass-card {
    background: var(--aura-glass-bg);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border: var(--aura-glass-border);
    border-radius: var(--aura-radius-md);
  }

  .industrial-gradient {
    background: linear-gradient(135deg, var(--aura-surface-container-high) 0%, var(--aura-bg-page) 100%);
  }

  .bronze-glow:active {
    box-shadow: var(--aura-bronze-glow-hover);
    filter: brightness(1.1);
  }

  .custom-scrollbar-pos::-webkit-scrollbar { width: 4px; }
  .custom-scrollbar-pos::-webkit-scrollbar-track { background: transparent; }
  .custom-scrollbar-pos::-webkit-scrollbar-thumb {
    background: rgba(239, 189, 138, 0.3);
    border-radius: 10px;
  }
`;
