import { createTheme } from '@mui/material/styles';

// Visual language adapted from Syllabus Search Lite ("syllabus pages on a paper desk"):
// warm paper surfaces on a desk ground, Mason green and gold accents, Roboto + Roboto Serif +
// Roboto Mono, crisp 2px sheet corners, ruled dividers, and soft layered paper shadows.
const FONT = '"Roboto", system-ui, -apple-system, "Segoe UI", sans-serif';
export const SERIF = '"Roboto Serif", Georgia, "Times New Roman", serif';
export const MONO = '"Roboto Mono", ui-monospace, Consolas, monospace';
export const RADIUS = { sm: 2, md: 2, lg: 2 };
export const GMU = {
  green: '#006633',
  greenDeep: '#004d26',
  greenSoft: '#e4eee6',
  gold: '#ffcc33',
  goldDeep: '#e0a800',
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
  bg: '#ebe8e1',
  paper: '#fffdf8',
  paperHover: '#fbf7ec',
  ink: '#1d1b16',
  muted: '#46433b',
  line: '#d9d4c7',
  lineStrong: '#7d776a',
  action: GMU.green,
  actionDeep: GMU.greenDeep,
  actionSoft: '#e4eee6',
  actionInk: '#ffffff',
  header: GMU.greenDeep,
  footerBg: '#fffdf8',
  footerInk: '#46433b',
  markBg: '#ffe9a3',
  markInk: '#1d1b16',
  shadow: '0 1px 2px rgba(40, 32, 12, 0.14), 0 2px 6px rgba(40, 32, 12, 0.08)',
  lift: '0 2px 3px rgba(40, 32, 12, 0.16), 0 8px 18px rgba(40, 32, 12, 0.11)',
};

const dark = {
  bg: '#131411',
  paper: '#1b1d18',
  paperHover: '#23261f',
  ink: '#edeae1',
  muted: '#aba79c',
  line: '#2e3129',
  lineStrong: '#69665b',
  action: '#4cc38a',
  actionDeep: '#6ad19f',
  actionSoft: 'rgba(76, 195, 138, 0.14)',
  actionInk: '#05170d',
  header: '#00381b',
  footerBg: '#1b1d18',
  footerInk: '#aba79c',
  markBg: 'rgba(255, 204, 51, 0.28)',
  markInk: '#fff4cf',
  shadow: '0 1px 3px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.32)',
  lift: '0 2px 4px rgba(0, 0, 0, 0.55), 0 8px 20px rgba(0, 0, 0, 0.42)',
};

const scheme = (c) => ({
  palette: {
    primary: { main: c.action, dark: c.actionDeep, contrastText: c.actionInk },
    secondary: { main: GMU.gold, light: '#ffe08a', dark: GMU.goldDeep, contrastText: '#1a1405' },
    background: { default: c.bg, paper: c.paper },
    text: { primary: c.ink, secondary: c.muted },
    divider: c.line,
    header: { main: c.header, contrastText: '#ffffff' },
    surface: {
      hover: c.paperHover,
      soft: c.actionSoft,
      line: c.line,
      lineStrong: c.lineStrong,
      footerBg: c.footerBg,
      footerInk: c.footerInk,
      markBg: c.markBg,
      markInk: c.markInk,
    },
    shadow: { card: c.shadow, lift: c.lift },
  },
});

const serifHeading = (size, lh, weight = 600) => ({
  fontFamily: SERIF,
  fontWeight: weight,
  fontSize: size,
  lineHeight: lh,
  letterSpacing: '-0.015em',
});

// Shared eyebrow style: typed monospace header line above page titles.
export const eyebrowSx = {
  fontFamily: MONO,
  fontSize: '0.75rem',
  fontWeight: 500,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'text.secondary',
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
    h1: serifHeading('clamp(2.2rem, 3.4vw, 3.75rem)', 1.07, 600),
    h2: serifHeading('clamp(1.65rem, 1.35rem + 1.1vw, 2.25rem)', 1.15, 600),
    h3: serifHeading('clamp(1.4rem, 1.2rem + 0.8vw, 1.85rem)', 1.18, 600),
    h4: serifHeading('1.45rem', 1.2, 600),
    h5: serifHeading('1.25rem', 1.25, 600),
    h6: { fontFamily: SERIF, fontWeight: 600, fontSize: '1.125rem', lineHeight: 1.3, letterSpacing: '-0.01em' },
    subtitle1: { fontWeight: 500, fontSize: '1rem', lineHeight: 1.45 },
    subtitle2: { fontWeight: 500, fontSize: '0.875rem', lineHeight: 1.45 },
    body1: { fontSize: '1rem', lineHeight: 1.55 },
    body2: { fontSize: '0.875rem', lineHeight: 1.55 },
    button: { fontWeight: 600, textTransform: 'none', letterSpacing: '0.015em', fontSize: '0.875rem' },
    caption: { fontSize: '0.8125rem', lineHeight: 1.45 },
    overline: { fontSize: '0.78rem', fontWeight: 500, letterSpacing: '0.01em', textTransform: 'none' },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: (t) => ({
        body: {
          WebkitFontSmoothing: 'antialiased',
          '& code': {
            fontFamily: MONO,
            fontSize: '0.88em',
            backgroundColor: t.vars.palette.surface.soft,
            padding: '0.05em 0.35em',
            borderRadius: RADIUS.sm,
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
          fontSize: '0.78rem',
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
        root: { backgroundImage: 'none', borderRadius: RADIUS.sm },
        outlined: ({ theme: t }) => ({
          borderColor: t.vars.palette.divider,
          boxShadow: t.vars.palette.shadow.card,
        }),
      },
    },
    MuiCard: {
      defaultProps: { variant: 'outlined' },
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.sm,
          borderColor: t.vars.palette.divider,
          boxShadow: t.vars.palette.shadow.card,
          transition: 'transform 200ms cubic-bezier(0.2, 0.7, 0.2, 1), box-shadow 200ms cubic-bezier(0.2, 0.7, 0.2, 1)',
          '&:has(.MuiCardActionArea-root:hover), &:has(a:hover)': {
            transform: 'translateY(-2px)',
            boxShadow: t.vars.palette.shadow.lift,
          },
        }),
      },
    },
    MuiCardActionArea: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.sm,
          '&.Mui-focusVisible': {
            outline: `2px solid ${t.vars.palette.primary.main}`,
            outlineOffset: -2,
          },
        }),
      },
    },
    MuiCardContent: { styleOverrides: { root: { padding: 20, '&:last-child': { paddingBottom: 20 } } } },
    MuiAppBar: {
      defaultProps: { elevation: 0, color: 'inherit' },
      styleOverrides: {
        root: ({ theme: t }) => ({
          backgroundColor: t.vars.palette.header.main,
          color: t.vars.palette.header.contrastText,
          borderBottom: `3px solid ${GMU.gold}`,
          backgroundImage: 'none',
          '& .Mui-focusVisible, & :focus-visible': { outlineColor: GMU.gold },
        }),
      },
    },
    MuiToolbar: {
      styleOverrides: {
        root: { minHeight: 56, '@media (min-width:600px)': { minHeight: 56 } },
      },
    },
    MuiDialog: {
      styleOverrides: {
        paper: ({ theme: t }) => ({
          borderRadius: RADIUS.sm,
          borderTop: `4px solid ${GMU.gold}`,
          backgroundColor: t.vars.palette.background.paper,
          boxShadow: '0 24px 64px rgba(29, 27, 22, 0.35)',
        }),
      },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          borderRadius: RADIUS.sm,
          fontWeight: 500,
          fontSize: '0.78rem',
        },
        outlined: ({ theme: t }) => ({ borderColor: t.vars.palette.divider }),
      },
    },
    MuiLinearProgress: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          height: 8,
          borderRadius: RADIUS.sm,
          backgroundColor: t.vars.palette.surface.soft,
          border: `1px solid ${t.vars.palette.divider}`,
        }),
        bar: { borderRadius: RADIUS.sm },
      },
    },
    MuiToggleButtonGroup: {
      styleOverrides: {
        root: { borderRadius: RADIUS.sm },
      },
    },
    MuiToggleButton: {
      styleOverrides: {
        root: { textTransform: 'none', fontWeight: 500, borderRadius: RADIUS.sm },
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
      },
    },
    MuiSwitch: { styleOverrides: { switchBase: focusRing } },
    MuiTooltip: { styleOverrides: { tooltip: { borderRadius: RADIUS.sm, fontSize: '0.8125rem' } } },
    MuiDivider: { styleOverrides: { root: ({ theme: t }) => ({ borderColor: t.vars.palette.divider }) } },
    MuiLink: {
      defaultProps: { underline: 'hover' },
      styleOverrides: {
        root: ({ theme: t }) => ({
          textUnderlineOffset: '3px',
          '&:focus-visible': { outline: `2px solid ${t.vars.palette.primary.main}`, outlineOffset: 2, borderRadius: 2 },
        }),
      },
    },
    MuiTabs: {
      styleOverrides: {
        indicator: { backgroundColor: GMU.gold, height: 3 },
      },
    },
    MuiTab: { styleOverrides: { root: { textTransform: 'none', fontWeight: 500 } } },
    MuiTableCell: {
      styleOverrides: {
        head: ({ theme: t }) => ({
          fontFamily: MONO,
          fontSize: '0.72rem',
          fontWeight: 500,
          textTransform: 'uppercase',
          letterSpacing: '0.08em',
          color: t.vars.palette.text.secondary,
          borderBottom: `2px solid ${t.vars.palette.text.primary}`,
        }),
      },
    },
    MuiAlert: {
      styleOverrides: {
        root: { borderRadius: RADIUS.sm, borderLeftWidth: 4, borderLeftStyle: 'solid' },
        outlinedSuccess: ({ theme: t }) => ({
          backgroundColor: t.vars.palette.surface.soft,
          borderColor: t.vars.palette.divider,
          borderLeftColor: t.vars.palette.primary.main,
        }),
        outlinedInfo: ({ theme: t }) => ({
          backgroundColor: t.vars.palette.background.paper,
          borderColor: t.vars.palette.divider,
          borderLeftColor: GMU.gold,
        }),
      },
    },
    MuiSkeleton: { defaultProps: { animation: 'wave' } },
  },
});
