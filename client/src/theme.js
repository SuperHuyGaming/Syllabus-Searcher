import { createTheme } from '@mui/material/styles';

// GMU-branded: Mason green carries the header and the main actions, Mason gold is the
// second accent (the Upload button, the mark, highlights, term markers). Cool neutral
// grounds, bold headings, 8px corners on controls and soft shadows on cards.
// Light and dark follow the header toggle.
const FONT = '"Plus Jakarta Sans", system-ui, sans-serif';
export const MONO = '"JetBrains Mono", ui-monospace, Consolas, monospace';
export const RADIUS = { sm: 6, md: 8, lg: 12 };
export const GMU = { green: '#006633', greenDeep: '#004d26', gold: '#ffcc33', goldDeep: '#e0a800' };

const light = {
  bg: '#f4f6f5',
  paper: '#ffffff',
  ink: '#0f1a14',
  muted: '#56615a',
  action: GMU.green,
  actionInk: '#ffffff',
  header: GMU.green,
  shadow: '0 1px 2px rgba(15, 26, 20, 0.06), 0 2px 8px rgba(15, 26, 20, 0.06)',
  lift: '0 2px 4px rgba(15, 26, 20, 0.08), 0 8px 24px rgba(15, 26, 20, 0.10)',
};
const dark = {
  bg: '#0c110e',
  paper: '#141c17',
  ink: '#e9eee9',
  muted: '#9da8a1',
  action: '#4cc38a',
  actionInk: '#04130b',
  header: '#0a3a20',
  shadow: '0 1px 2px rgba(0, 0, 0, 0.4), 0 2px 8px rgba(0, 0, 0, 0.3)',
  lift: '0 2px 4px rgba(0, 0, 0, 0.45), 0 8px 24px rgba(0, 0, 0, 0.4)',
};

// MUI derives channel tokens from the divider, so it has to be plain rgba.
const alpha = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')}, ${a})`;

const scheme = (c) => ({
  palette: {
    primary: { main: c.action, contrastText: c.actionInk },
    secondary: { main: GMU.gold, light: '#ffe08a', dark: GMU.goldDeep, contrastText: '#1a1405' },
    background: { default: c.bg, paper: c.paper },
    text: { primary: c.ink, secondary: c.muted },
    divider: alpha(c.ink, 0.12),
    header: { main: c.header, contrastText: '#ffffff' },
    shadow: { card: c.shadow, lift: c.lift },
  },
});

const heading = (size, lh, weight = 700) => ({ fontFamily: FONT, fontWeight: weight, fontSize: size, lineHeight: lh, letterSpacing: '-0.025em' });

// A visible ring for keyboard focus on everything that can take it.
const focusRing = ({ theme: t }) => ({
  '&.Mui-focusVisible, &:focus-visible': { outline: `2px solid ${t.vars.palette.secondary.main}`, outlineOffset: 2 },
});

export const theme = createTheme({
  cssVariables: { colorSchemeSelector: 'class' },
  colorSchemes: { light: scheme(light), dark: scheme(dark) },
  shape: { borderRadius: RADIUS.md },
  typography: {
    fontFamily: FONT,
    fontWeightBold: 700,
    h1: { ...heading('clamp(2.5rem, 1.7rem + 3vw, 4.25rem)', 1.04, 800), letterSpacing: '-0.035em' },
    h2: heading('clamp(1.875rem, 1.45rem + 1.7vw, 2.75rem)', 1.1),
    h3: heading('clamp(1.75rem, 1.4rem + 1.2vw, 2.25rem)', 1.15),
    h4: heading('clamp(1.375rem, 1.2rem + 0.6vw, 1.75rem)', 1.2, 600),
    h5: heading('1.375rem', 1.25, 600),
    h6: { fontWeight: 700, fontSize: '1.125rem', lineHeight: 1.3, letterSpacing: '-0.01em' },
    subtitle1: { fontWeight: 600, fontSize: '1rem', lineHeight: 1.45 },
    subtitle2: { fontWeight: 600, fontSize: '0.875rem', lineHeight: 1.45 },
    body1: { fontSize: '1rem', lineHeight: 1.6 },
    body2: { fontSize: '0.875rem', lineHeight: 1.55 },
    button: { fontWeight: 600, textTransform: 'none', letterSpacing: 0, fontSize: '0.9375rem' },
    caption: { fontSize: '0.8125rem', lineHeight: 1.45 },
    overline: { fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.08em' },
  },
  components: {
    MuiButtonBase: { styleOverrides: { root: focusRing } },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: {
          borderRadius: RADIUS.md,
          paddingInline: 16,
          minHeight: 40,
          transition: 'background-color 160ms ease, border-color 160ms ease, transform 120ms ease, box-shadow 160ms ease',
          '&:hover': { transform: 'translateY(-1px)' },
          '&:active': { transform: 'translateY(1px)' },
        },
        outlined: ({ theme: t }) => ({ borderColor: `color-mix(in oklab, ${t.vars.palette.primary.main} 45%, transparent)` }),
      },
    },
    MuiIconButton: { styleOverrides: { root: { borderRadius: RADIUS.md } } },
    MuiPaper: {
      defaultProps: { elevation: 0 },
      styleOverrides: { root: { backgroundImage: 'none' }, outlined: ({ theme: t }) => ({ borderColor: t.vars.palette.divider }) },
    },
    MuiCard: {
      defaultProps: { variant: 'outlined' },
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.lg,
          borderColor: t.vars.palette.divider,
          boxShadow: t.vars.palette.shadow.card,
          transition: 'transform 160ms ease, box-shadow 160ms ease',
          '&:has(a:hover)': { transform: 'translateY(-2px)', boxShadow: t.vars.palette.shadow.lift },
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
        }),
      },
    },
    MuiToolbar: { styleOverrides: { root: { minHeight: 64, '@media (min-width:600px)': { minHeight: 68 } } } },
    MuiChip: {
      styleOverrides: {
        root: { borderRadius: RADIUS.sm, fontWeight: 600 },
        outlined: ({ theme: t }) => ({ borderColor: t.vars.palette.divider }),
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: ({ theme: t }) => ({
          borderRadius: RADIUS.md,
          backgroundColor: t.vars.palette.background.paper,
          '& .MuiOutlinedInput-notchedOutline': { borderColor: `color-mix(in oklab, ${t.vars.palette.text.primary} 22%, transparent)` },
          '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderWidth: 2 },
        }),
      },
    },
    MuiSwitch: { styleOverrides: { switchBase: focusRing } },
    MuiTooltip: { styleOverrides: { tooltip: { borderRadius: RADIUS.sm, fontSize: '0.8125rem' } } },
    MuiDivider: { styleOverrides: { root: ({ theme: t }) => ({ borderColor: t.vars.palette.divider }) } },
    MuiLink: {
      defaultProps: { underline: 'hover' },
      styleOverrides: { root: ({ theme: t }) => ({ textUnderlineOffset: '0.2em', '&:focus-visible': { outline: `2px solid ${t.vars.palette.secondary.main}`, outlineOffset: 2, borderRadius: 2 } }) },
    },
    MuiTab: { styleOverrides: { root: { textTransform: 'none', fontWeight: 600 } } },
    MuiTableCell: { styleOverrides: { head: { fontWeight: 700 } } },
    MuiAlert: { styleOverrides: { root: { borderRadius: RADIUS.md } } },
    MuiSkeleton: { defaultProps: { animation: 'wave' } },
  },
});
