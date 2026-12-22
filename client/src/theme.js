import { createTheme } from '@mui/material/styles';

// Visual language: calm plain ground (#FFFFFF / #0E1411), crisp surfaces, ink and muted greens,
// Roboto Serif for the display headline only, Roboto for everything else.
// Each web font is followed by a fallback tuned to its size (public/fonts.css), so text doesn't move
// when the web font finishes loading.
const FONT = '"Roboto", "Roboto Fallback", system-ui, -apple-system, "Segoe UI", sans-serif';
export const SERIF = '"Roboto Serif", "Roboto Serif Fallback", Georgia, "Times New Roman", serif';
export const MONO = '"Roboto Mono", "Roboto Mono Fallback", ui-monospace, Consolas, monospace';
export const RADIUS = { sm: 10, md: 12, lg: 16, pill: 999 };
export const GMU = {
  green: '#006633',
  greenDeep: '#004d26',
  greenSoft: '#eaf2ed',
  gold: '#ffcc33',
  goldDeep: '#b88600',
};

// One colour per assessment kind for the stacked grading-mix bar and legend (matching Lite).
export const GRADING_COLORS = {
  exam: '#006633',
  project: '#ffcc33',
  homework: '#5fa37e',
  quiz: '#a9d0b8',
  paper: '#b07c00',
  lab: '#2f4f3e',
  participation: '#c9c3b4',
  other: '#8e887a',
};

const light = {
  bg: '#ffffff',
  paper: '#ffffff',
  surface: '#f6f8f7',
  paperHover: '#f6f8f7',
  ink: '#10201a',
  muted: '#5b6b63',
  line: '#e3e8e5',
  lineStrong: '#82908a', // edges of form fields: at least 3:1 on the backgrounds (WCAG 1.4.11)
  cardBorder: '#e3e8e5',
  cardTint: '#f6f8f7',
  goldSoft: 'rgba(255, 204, 51, 0.20)',
  goldInk: '#5c4300',
  action: GMU.green,
  actionDeep: GMU.greenDeep,
  actionSoft: 'rgba(0, 102, 51, 0.08)',
  actionInk: '#ffffff',
  header: '#ffffff',
  headerInk: '#10201a',
  footerBg: '#f6f8f7',
  footerInk: '#5b6b63',
  markBg: 'rgba(255, 204, 51, 0.34)',
  markInk: '#10201a',
  shadow: '0 1px 2px rgba(16, 32, 26, 0.06), 0 8px 24px rgba(16, 32, 26, 0.08)',
  lift: '0 2px 4px rgba(16, 32, 26, 0.06), 0 12px 28px rgba(16, 32, 26, 0.10)',
  menuShadow: '0 4px 12px rgba(16, 32, 26, 0.08), 0 16px 36px rgba(16, 32, 26, 0.12)',
};

const dark = {
  bg: '#0e1411',
  paper: '#151d18',
  surface: '#151d18',
  paperHover: '#1b2620',
  ink: '#e8eeea',
  muted: '#9aa89f',
  line: '#24302a',
  lineStrong: '#5e7469',
  cardBorder: '#24302a',
  cardTint: '#151d18',
  goldSoft: 'rgba(255, 204, 51, 0.16)',
  goldInk: '#ffe08a',
  action: '#4cc38a',
  actionDeep: '#6ad19f',
  actionSoft: 'rgba(76, 195, 138, 0.14)',
  actionInk: '#05170d',
  header: '#151d18',
  headerInk: '#e8eeea',
  footerBg: '#151d18',
  footerInk: '#9aa89f',
  markBg: 'rgba(255, 204, 51, 0.28)',
  markInk: '#fff4cf',
  shadow: '0 1px 2px rgba(0, 0, 0, 0.28), 0 8px 24px rgba(0, 0, 0, 0.32)',
  lift: '0 4px 16px rgba(0, 0, 0, 0.42)',
  menuShadow: '0 8px 28px rgba(0, 0, 0, 0.52)',
};

const scheme = (c) => ({
  palette: {
    primary: { main: c.action, dark: c.actionDeep, contrastText: c.actionInk },
    secondary: { main: GMU.gold, light: '#ffe08a', dark: GMU.goldDeep, contrastText: '#1a1405' },
    background: { default: c.bg, paper: c.paper },
    text: { primary: c.ink, secondary: c.muted },
    divider: c.line,
    header: { main: c.header, contrastText: c.headerInk },
    surface: {
      subtle: c.surface,
      hover: c.paperHover,
      soft: c.actionSoft,
      line: c.line,
      lineStrong: c.lineStrong,
      cardBorder: c.cardBorder,
      cardTint: c.cardTint,
      goldSoft: c.goldSoft,
      goldInk: c.goldInk,
      footerBg: c.footerBg,
      footerInk: c.footerInk,
      markBg: c.markBg,
      markInk: c.markInk,
    },
    shadow: { card: c.shadow, lift: c.lift, menu: c.menuShadow },
  },
});

const sansHeading = (size, lh, weight = 600) => ({
  fontFamily: FONT,
  fontWeight: weight,
  fontSize: size,
  lineHeight: lh,
  letterSpacing: '-0.015em',
});

// Shared section context line above page titles (sentence case Roboto, no all-caps tracking).
export const eyebrowSx = {
  fontFamily: FONT,
  fontSize: '0.875rem',
  fontWeight: 500,
  color: 'text.secondary',
};

// Read by screen readers, invisible on screen. Sizes are strings: in MUI's sx a bare 1 means 100%.
export const screenReaderOnlySx = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  p: 0,
  m: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
};

// Short rounded green bar placed under a page's top context line.
export const eyebrowAccentSx = {
  width: 32,
  height: 2,
  borderRadius: `${RADIUS.pill}px`,
  bgcolor: 'primary.main',
  mb: 1.5,
};

// Soft 6px gold indicator dot for term headings and syllabus-backed items.
export const goldDotSx = {
  width: 6,
  height: 6,
  borderRadius: '50%',
  bgcolor: 'secondary.main',
  flexShrink: 0,
};

// Pill-shaped primary search field with room on the right for an inset rounded Search button.
export const pillSearchSx = {
  '& .MuiOutlinedInput-root': {
    bgcolor: 'background.paper',
    borderRadius: `${RADIUS.pill}px`,
    boxShadow: 'var(--mui-palette-shadow-card)',
    pl: { xs: 1.25, sm: 2.25 },
    pr: '6px !important',
    minHeight: { xs: 56, sm: 54 },
    fontSize: { xs: '0.95rem', sm: '1.05rem' },
    transition: 'box-shadow 180ms ease, border-color 180ms ease',
  },
  '& .MuiOutlinedInput-notchedOutline': {
    borderColor: 'var(--mui-palette-surface-lineStrong)',
  },
  '& .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': {
    borderColor: 'text.primary',
  },
  '& .MuiOutlinedInput-root.Mui-focused': {
    boxShadow: '0 0 0 3px color-mix(in oklab, var(--mui-palette-primary-main) 20%, transparent), var(--mui-palette-shadow-lift)',
  },
  '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': {
    borderColor: 'primary.main',
    borderWidth: 2,
  },
};

export const pillSearchButtonSx = {
  borderRadius: `${RADIUS.pill}px`,
  px: { xs: 2, sm: 2.75 },
  minHeight: { xs: 44, sm: 42 },
  flexShrink: 0,
};

const focusRing = ({ theme: t }) => ({
  '&.Mui-focusVisible, &:focus-visible': {
    outline: `2px solid ${t.vars.palette.primary.main}`,
    outlineOffset: 3,
  },
});

export const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'class' },
  colorSchemes: { light: scheme(light), dark: scheme(dark) },
  shape: { borderRadius: RADIUS.md },
  typography: {
    fontFamily: FONT,
    fontWeightBold: 600,
    h1: {
      fontFamily: SERIF,
      fontWeight: 600,
      fontSize: 'clamp(2.2rem, 3.4vw, 3.75rem)',
      lineHeight: 1.07,
      letterSpacing: '-0.02em',
      textWrap: 'balance',
    },
    h2: sansHeading('clamp(1.6rem, 1.3rem + 1vw, 2.15rem)', 1.15, 600),
    h3: sansHeading('clamp(1.35rem, 1.15rem + 0.7vw, 1.75rem)', 1.2, 600),
    h4: sansHeading('1.35rem', 1.25, 600),
    h5: sansHeading('1.15rem', 1.28, 600),
    h6: sansHeading('1.0625rem', 1.3, 600),
    subtitle1: { fontWeight: 500, fontSize: '1rem', lineHeight: 1.45 },
    subtitle2: { fontWeight: 500, fontSize: '0.875rem', lineHeight: 1.45 },
    body1: { fontSize: '1rem', lineHeight: 1.55 },
    body2: { fontSize: '0.875rem', lineHeight: 1.55 },
    button: { fontWeight: 600, textTransform: 'none', letterSpacing: '0.01em', fontSize: '0.875rem' },
    caption: { fontSize: '0.8125rem', lineHeight: 1.45 },
    overline: { fontSize: '0.8125rem', fontWeight: 500, letterSpacing: '0', textTransform: 'none' },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: (t) => ({
        'html.light': { colorScheme: 'light' },
        'html.dark': { colorScheme: 'dark' },
        body: {
          WebkitFontSmoothing: 'antialiased',
          '& ::selection': {
            backgroundColor: t.vars.palette.surface.soft,
            color: t.vars.palette.text.primary,
          },
          '& code': {
            fontFamily: MONO,
            fontSize: '0.88em',
            backgroundColor: t.vars.palette.surface.soft,
            padding: '0.05em 0.4em',
            borderRadius: 6,
          },
        },
      }),
    },
    MuiButtonBase: { styleOverrides: { root: focusRing } },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: {
          borderRadius: RADIUS.sm,
          paddingInline: 16,
          minHeight: 40,
          transition: 'background-color 160ms cubic-bezier(0.2, 0.7, 0.2, 1), border-color 160ms cubic-bezier(0.2, 0.7, 0.2, 1), transform 120ms cubic-bezier(0.2, 0.7, 0.2, 1)',
          '&:active': { transform: 'scale(0.98)' },
        },
        sizeSmall: {
          minHeight: 34,
          paddingInline: 12,
          fontSize: '0.8125rem',
        },
        containedSecondary: {
          backgroundColor: GMU.gold,
          color: '#1a1405',
          '&:hover': { backgroundColor: '#ffd95c' },
        },
        outlined: ({ theme: t }) => ({
          borderColor: t.vars.palette.primary.main,
          '&:hover': {
            backgroundColor: t.vars.palette.surface.soft,
            borderColor: t.vars.palette.primary.dark,
          },
        }),
        text: ({ theme: t }) => ({
          '&:hover': { backgroundColor: t.vars.palette.surface.soft },
        }),
      },
    },
    MuiIconButton: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.sm,
          '&:hover': { backgroundColor: t.vars.palette.surface.soft },
        }),
      },
    },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: {
        root: { backgroundImage: 'none', borderRadius: RADIUS.md },
        outlined: ({ theme: t }) => ({
          borderColor: t.vars.palette.surface.cardBorder,
          boxShadow: t.vars.palette.shadow.card,
        }),
      },
    },
    MuiCard: {
      defaultProps: { variant: 'outlined' },
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.md,
          borderColor: t.vars.palette.surface.cardBorder,
          boxShadow: t.vars.palette.shadow.card,
          transition: 'transform 180ms ease, box-shadow 180ms ease, border-color 180ms ease',
          '@media (hover: hover)': {
            '&:has(.MuiCardActionArea-root:hover), &:has(a:hover)': {
              transform: 'translateY(-2px)',
              boxShadow: t.vars.palette.shadow.lift,
            },
          },
        }),
      },
    },
    MuiCardActionArea: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.md,
          '&.Mui-focusVisible': {
            outline: `2px solid ${t.vars.palette.primary.main}`,
            outlineOffset: -2,
          },
        }),
      },
    },
    MuiCardContent: { styleOverrides: { root: { padding: 20, '&:last-child': { paddingBottom: 20 } } } },
    MuiAppBar: {
      defaultProps: { elevation: 0, color: 'inherit', square: true },
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: 0,
          backgroundColor: t.vars.palette.header.main,
          color: t.vars.palette.header.contrastText,
          borderBottom: `1px solid ${t.vars.palette.divider}`,
          boxShadow: 'none',
          backgroundImage: 'none',
        }),
      },
    },
    MuiToolbar: {
      styleOverrides: {
        root: { minHeight: 60, '@media (min-width:600px)': { minHeight: 60 } },
      },
    },
    MuiDialog: {
      styleOverrides: {
        paper: ({ theme: t }) => ({
          borderRadius: RADIUS.lg,
          border: `1px solid ${t.vars.palette.surface.cardBorder}`,
          backgroundColor: t.vars.palette.background.paper,
          boxShadow: '0 24px 64px rgba(16, 32, 26, 0.24)',
        }),
      },
    },
    MuiMenu: {
      styleOverrides: {
        paper: ({ theme: t }) => ({
          borderRadius: RADIUS.md,
          border: `1px solid ${t.vars.palette.surface.cardBorder}`,
          boxShadow: t.vars.palette.shadow.menu,
          marginTop: 6,
        }),
      },
    },
    MuiMenuItem: {
      styleOverrides: {
        root: {
          borderRadius: 8,
          marginInline: 6,
          marginBlock: 2,
        },
      },
    },
    MuiAutocomplete: {
      styleOverrides: {
        paper: ({ theme: t }) => ({
          borderRadius: RADIUS.lg,
          border: `1px solid ${t.vars.palette.surface.cardBorder}`,
          boxShadow: t.vars.palette.shadow.menu,
          marginTop: 8,
        }),
        listbox: {
          padding: 6,
        },
        option: {
          borderRadius: 10,
        },
      },
    },
    MuiChip: {
      styleOverrides: {
        // Chips that can be tapped are taller on phones.
        root: ({ ownerState }) => ({
          borderRadius: RADIUS.pill,
          fontWeight: 500,
          fontSize: '0.8125rem',
          ...(ownerState.clickable && { '@media (max-width:599.95px)': { minHeight: 36 } }),
        }),
        outlined: ({ theme: t }) => ({ borderColor: t.vars.palette.divider }),
      },
    },
    MuiLinearProgress: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          height: 8,
          borderRadius: RADIUS.pill,
          backgroundColor: t.vars.palette.surface.soft,
          border: `1px solid ${t.vars.palette.surface.cardBorder}`,
        }),
        bar: { borderRadius: RADIUS.pill },
      },
    },
    MuiToggleButtonGroup: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.pill,
          padding: 3,
          gap: 4,
          border: `1px solid ${t.vars.palette.surface.cardBorder}`,
          backgroundColor: t.vars.palette.background.paper,
        }),
        grouped: {
          border: 0,
          borderRadius: `${RADIUS.pill}px !important`,
          '&:not(:first-of-type)': { borderLeft: 0, marginLeft: 0 },
        },
      },
    },
    MuiToggleButton: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          textTransform: 'none',
          fontWeight: 500,
          borderRadius: RADIUS.pill,
          paddingInline: 14,
          '&.Mui-selected': {
            backgroundColor: t.vars.palette.surface.soft,
            color: t.vars.palette.primary.main,
            '&:hover': { backgroundColor: t.vars.palette.surface.soft },
          },
        }),
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.sm,
          backgroundColor: t.vars.palette.background.paper,
          '& .MuiOutlinedInput-notchedOutline': { borderColor: t.vars.palette.surface.lineStrong },
          '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: t.vars.palette.text.primary },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: t.vars.palette.primary.main, borderWidth: 2 },
        }),
        // MUI fades placeholders to about 40%, too faint to read.
        input: ({ theme: t }) => ({ '&::placeholder': { color: t.vars.palette.text.secondary, opacity: 1 } }),
      },
    },
    MuiSwitch: { styleOverrides: { switchBase: focusRing } },
    MuiTooltip: { styleOverrides: { tooltip: { borderRadius: 10, fontSize: '0.8125rem' } } },
    MuiDivider: { styleOverrides: { root: ({ theme: t }) => ({ borderColor: t.vars.palette.divider }) } },
    MuiLink: {
      defaultProps: { underline: 'hover' },
      styleOverrides: {
        root: ({ theme: t }) => ({
          textUnderlineOffset: '3px',
          '&:focus-visible': { outline: `2px solid ${t.vars.palette.primary.main}`, outlineOffset: 2, borderRadius: 6 },
        }),
      },
    },
    MuiTabs: {
      styleOverrides: {
        indicator: ({ theme: t }) => ({
          backgroundColor: t.vars.palette.primary.main,
          height: 2,
          borderRadius: RADIUS.pill,
        }),
      },
    },
    MuiTab: { styleOverrides: { root: { textTransform: 'none', fontWeight: 500, borderRadius: RADIUS.sm } } },
    MuiTableCell: {
      styleOverrides: {
        head: ({ theme: t }) => ({
          fontFamily: FONT,
          fontSize: '0.8125rem',
          fontWeight: 600,
          color: t.vars.palette.text.secondary,
          borderBottom: `1px solid ${t.vars.palette.divider}`,
        }),
      },
    },
    MuiAlert: {
      styleOverrides: {
        root: { borderRadius: RADIUS.md, borderWidth: 1, borderStyle: 'solid' },
        outlinedSuccess: ({ theme: t }) => ({
          backgroundColor: t.vars.palette.surface.soft,
          borderColor: t.vars.palette.surface.cardBorder,
        }),
        outlinedInfo: ({ theme: t }) => ({
          backgroundColor: t.vars.palette.background.paper,
          borderColor: t.vars.palette.surface.cardBorder,
        }),
      },
    },
    MuiSkeleton: { defaultProps: { animation: 'wave' } },
  },
});
