import { Suspense, useEffect, useRef, useState } from 'react';
import { Link as RouterLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AppBar,
  Box,
  Button,
  IconButton,
  Link,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  Toolbar,
  Tooltip,
  Typography,
} from '@mui/material';
import { useColorScheme } from '@mui/material/styles';
import CheckIcon from '@mui/icons-material/Check';
import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlinedIcon from '@mui/icons-material/LightModeOutlined';
import SettingsBrightnessOutlinedIcon from '@mui/icons-material/SettingsBrightnessOutlined';
import ErrorBoundary from './ErrorBoundary';
import BugReportDialog from './BugReportDialog';
import Wrap from './Wrap';
import { api } from '../api';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { updatedDetails, updatedLabel } from '../lib/status';
import { useVisits } from '../lib/visits';
import { useAnalytics } from '../lib/analytics';
import { GMU, RADIUS } from '../theme';
import { SchoolProvider, useSchool } from './School';

export default function Layout() {
  return (
    <SchoolProvider>
      <Page />
    </SchoolProvider>
  );
}

// Opening another page starts at its top, with focus in the page rather than on a link that is gone
// or in the footer. Back and Forward keep the scroll position the browser restores.
function useFreshPage(pathname) {
  const mainRef = useRef(null);
  const seen = useRef(pathname);
  const how = useNavigationType();
  useEffect(() => {
    if (seen.current === pathname) return;
    seen.current = pathname;
    if (how !== 'POP') window.scrollTo(0, 0);
    // A page that put the cursor in its own search box keeps it there.
    const main = mainRef.current;
    if (main && !main.contains(document.activeElement)) main.focus({ preventScroll: true });
  }, [pathname, how]);
  return mainRef;
}

function Page() {
  // Nothing is shown until it loads, or if it fails; the rest of the page doesn't wait for it.
  const { data: status } = useQuery({ queryKey: ['status'], queryFn: api.status });
  const updated = updatedLabel(status?.lastUpdated);
  const details = updatedDetails(status);
  const visits = useVisits('syllabus', 'findmysyllabus.bentruong.dev');
  const { pathname, search } = useLocation();
  const { school, chosen } = useSchool();
  const [bugOpen, setBugOpen] = useState(false);
  useAnalytics(pathname);
  const mainRef = useFreshPage(pathname);

  const home = pathname === '/';
  const schoolQuery = chosen && school && school.key !== DEFAULT_SCHOOL ? `?school=${school.key}` : '';
  const footerLinkSx = {
    color: 'primary.main',
    fontWeight: 500,
    fontSize: '0.875rem',
    minHeight: { xs: 44, sm: 36 },
    display: 'inline-flex',
    alignItems: 'center',
  };

  const navItems = [
    { label: 'Topics', to: `/topics${schoolQuery}`, active: pathname.startsWith('/topics') },
    { label: 'Search syllabi', to: `/search${schoolQuery}`, active: pathname === '/search' },
    // { label: 'Courses', to: schoolHome(school?.key), active: pathname === '/' || pathname.startsWith('/courses') },
    // Professors tab hidden for now; re-enable by uncommenting
    // { label: 'Professors', to: `/professors${schoolQuery}`, active: pathname.startsWith('/professors') },
  ];

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <Link
        href="#top"
        sx={{
          position: 'absolute',
          left: -9999,
          top: 8,
          bgcolor: 'background.paper',
          color: 'text.primary',
          borderRadius: `${RADIUS.sm}px`,
          boxShadow: 3,
          px: 2,
          py: 1,
          zIndex: 1300,
          '&:focus': { left: 8 },
        }}
      >
        Skip to content
      </Link>

      <AppBar position="sticky">
        <Wrap>
          <Toolbar
            disableGutters
            sx={{
              flexWrap: { xs: 'wrap', md: 'nowrap' },
              columnGap: { xs: 0.75, sm: 2 },
              rowGap: 0,
              pt: { xs: 0.75, md: 0 },
              pb: { xs: 0.25, md: 0 },
              alignItems: 'center',
            }}
          >
            <Box
              component={RouterLink}
              to="/"
              aria-label="findmysyllabus home"
              sx={{
                display: 'flex',
                alignItems: 'center',
                minHeight: 44,
                gap: 0.75,
                color: 'primary.main',
                textDecoration: 'none',
                flexShrink: 0,
                mr: { md: 1 },
              }}
            >
              <Typography
                component="span"
                noWrap
                sx={{ fontWeight: 700, fontSize: { xs: '1.05rem', sm: '1.15rem' }, letterSpacing: '-0.02em' }}
              >
                findmysyllabus
              </Typography>
            </Box>

            {navItems.length > 0 && (
              <Box
                component="nav"
                aria-label="Main"
                sx={{
                  // Phones get these under the home search box instead of a second header row.
                  display: { xs: 'none', md: 'flex' },
                  alignItems: 'center',
                  order: { xs: 3, md: 0 },
                  width: { xs: '100%', md: 'auto' },
                  gap: 0.5,
                  py: { xs: 0.75, md: 0 },
                  mt: { xs: 0.75, md: 0 },
                  overflowX: 'auto',
                  borderTop: { xs: 1, md: 0 },
                  borderColor: { xs: 'divider', md: 'transparent' },
                }}
              >
                {navItems.map((item) => (
                  <Box
                    key={item.label}
                    component={RouterLink}
                    to={item.to}
                    aria-current={item.active ? 'page' : undefined}
                    sx={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flex: { xs: '1 0 auto', md: '0 0 auto' },
                      minHeight: { xs: 44, md: 36 },
                      px: { xs: 1.5, sm: 1.75 },
                      py: 0.5,
                      borderRadius: `${RADIUS.pill}px`,
                      fontSize: '0.875rem',
                      fontWeight: item.active ? 600 : 500,
                      whiteSpace: 'nowrap',
                      textDecoration: 'none',
                      color: item.active ? 'primary.main' : 'text.secondary',
                      bgcolor: item.active ? 'surface.soft' : 'transparent',
                      transition: 'color 160ms ease, background-color 160ms ease',
                      '&:hover': {
                        color: item.active ? 'primary.main' : 'text.primary',
                        bgcolor: item.active ? 'surface.soft' : 'surface.hover',
                      },
                    }}
                  >
                    {item.label}
                  </Box>
                ))}
              </Box>
            )}

            <Box sx={{ flexGrow: 1 }} />
            <ThemeMenu />
            <Button
              component={RouterLink}
              to={`/upload${schoolQuery}`}
              variant="contained"
              size="small"
              sx={{
                whiteSpace: 'nowrap',
                flexShrink: 0,
                minHeight: { xs: 44, sm: 38 },
                px: { xs: 1.5, sm: 1.75 },
                borderRadius: '10px',
                fontSize: { xs: '0.8rem', sm: '0.84rem' },
                fontWeight: 600,
                bgcolor: GMU.green,
                color: '#ffffff',
                '&:hover': { bgcolor: GMU.greenDeep },
              }}
            >
              Upload
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                &nbsp;a syllabus
              </Box>
            </Button>
          </Toolbar>
        </Wrap>
      </AppBar>

      {/* At least a screen tall, so the footer starts below the fold and isn't pushed down as the page
          loads. Pages that load separately keep the header and footer while they arrive. */}
      <Box component="main" id="top" ref={mainRef} tabIndex={-1} sx={{ flexGrow: 1, minHeight: '100vh', outline: 'none' }}>
        {home ? (
          <ErrorBoundary resetKey={pathname}>
            <Suspense>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <Wrap sx={{ py: { xs: 2, md: 4 } }}>
            <ErrorBoundary resetKey={pathname}>
              <Suspense>
                <Outlet />
              </Suspense>
            </ErrorBoundary>
          </Wrap>
        )}
      </Box>

      <Box
        component="footer"
        sx={{
          bgcolor: 'surface.footerBg',
          color: 'surface.footerInk',
          borderTop: 1,
          borderColor: 'divider',
        }}
      >
        <Wrap sx={{ py: 2 }}>
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            sx={{ gap: { xs: 1.25, md: 3 }, justifyContent: 'space-between', alignItems: { md: 'center' } }}
          >
            <Typography variant="body2" sx={{ color: 'inherit' }}>
              <Box
                component="strong"
                sx={{ fontWeight: 700, fontSize: '0.95rem', color: 'primary.main', letterSpacing: '-0.02em', mr: 1.5 }}
              >
                findmysyllabus
              </Box>
              {updated && (
                <Box component="span" title={details || undefined} data-testid="data-last-updated">
                  Data last updated <time dateTime={status.lastUpdated}>{updated}</time>.{' '}
                </Box>
              )}
              {visits && (
                <>
                  {visits.total.toLocaleString()} visitors.{' '}
                </>
              )}
              Not affiliated with any of the schools listed.
            </Typography>
            <Stack direction="row" component="nav" aria-label="Footer" sx={{ gap: 2.5, flexWrap: 'wrap', flexShrink: 0 }}>
              {[
                [`/topics${schoolQuery}`, 'Topics'],
                [`/professors${schoolQuery}`, 'Professors'],
                ['/privacy', 'Privacy'],
                ['/copyright', 'Copyright & removal'],
              ].map(([to, label]) => (
                <Link
                  key={to}
                  component={RouterLink}
                  to={to}
                  sx={footerLinkSx}
                >
                  {label}
                </Link>
              ))}
              <Link
                component="button"
                type="button"
                onClick={() => setBugOpen(true)}
                sx={footerLinkSx}
              >
                Report a bug
              </Link>
            </Stack>
          </Stack>
        </Wrap>
      </Box>
      <BugReportDialog open={bugOpen} onClose={() => setBugOpen(false)} page={`${pathname}${search}`} />
    </Box>
  );
}

const THEME_OPTIONS = [
  { value: 'light', label: 'Light', Icon: LightModeOutlinedIcon },
  { value: 'dark', label: 'Dark', Icon: DarkModeOutlinedIcon },
  { value: 'system', label: 'System', Icon: SettingsBrightnessOutlinedIcon },
];

// Theme selector offering Light, Dark, and System (persisted by MUI in localStorage).
function ThemeMenu() {
  const { mode, systemMode, setMode } = useColorScheme();
  const [anchorEl, setAnchorEl] = useState(null);
  const open = Boolean(anchorEl);
  const activeMode = mode || 'system';
  // The button shows a sun or a moon for the look on screen, even when it follows the system,
  // since the half-filled "system" icon didn't read as a light/dark switch.
  const shown = activeMode === 'system' ? systemMode : activeMode;
  const ActiveIcon = shown === 'dark' ? DarkModeOutlinedIcon : shown === 'light' ? LightModeOutlinedIcon : SettingsBrightnessOutlinedIcon;

  return (
    <>
      <Tooltip title="Theme">
        <IconButton
          onClick={(e) => setAnchorEl(e.currentTarget)}
          color="inherit"
          aria-label="Theme"
          aria-haspopup="menu"
          aria-expanded={open ? 'true' : undefined}
          aria-controls={open ? 'theme-menu' : undefined}
          sx={{
            flexShrink: 0,
            width: { xs: 44, sm: 40 },
            height: { xs: 44, sm: 40 },
            color: 'text.secondary',
            '&:hover': { color: 'text.primary', bgcolor: 'surface.soft' },
          }}
        >
          <ActiveIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu
        id="theme-menu"
        anchorEl={anchorEl}
        open={open}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ list: { 'aria-label': 'Theme', dense: true } }}
      >
        {THEME_OPTIONS.map(({ value, label, Icon }) => {
          const selected = activeMode === value;
          return (
            <MenuItem
              key={value}
              role="menuitemradio"
              aria-checked={selected}
              selected={selected}
              onClick={() => {
                setMode(value);
                setAnchorEl(null);
              }}
            >
              <ListItemIcon>
                <Icon fontSize="small" />
              </ListItemIcon>
              <ListItemText>{label}</ListItemText>
              <CheckIcon fontSize="small" aria-hidden sx={{ ml: 2, opacity: selected ? 1 : 0, color: 'primary.main' }} />
            </MenuItem>
          );
        })}
      </Menu>
    </>
  );
}
