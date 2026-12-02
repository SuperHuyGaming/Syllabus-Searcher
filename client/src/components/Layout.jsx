import { Link as RouterLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AppBar, Box, Button, IconButton, Link, Stack, Toolbar, Tooltip, Typography } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';
import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlinedIcon from '@mui/icons-material/LightModeOutlined';
import Wrap from './Wrap';
import { api } from '../api';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { updatedDetails, updatedLabel } from '../lib/status';
import { useVisits } from '../lib/visits';
import { useAnalytics } from '../lib/analytics';
import { GMU, SERIF } from '../theme';
import { SchoolPicker, SchoolProvider, schoolHome, useSchool } from './School';

export default function Layout() {
  return (
    <SchoolProvider>
      <Page />
    </SchoolProvider>
  );
}

function Page() {
  // Nothing is shown until it loads, or if it fails; the rest of the page doesn't wait for it.
  const { data: status } = useQuery({ queryKey: ['status'], queryFn: api.status });
  const updated = updatedLabel(status?.lastUpdated);
  const details = updatedDetails(status);
  const visits = useVisits('syllabus', 'findmysyllabus.bentruong.dev');
  const { pathname } = useLocation();
  const { school } = useSchool();
  useAnalytics(pathname);

  const home = pathname === '/';
  const schoolQuery = school.key !== DEFAULT_SCHOOL ? `?school=${school.key}` : '';

  const navItems = [
    { label: 'Courses', to: schoolHome(school.key), active: pathname === '/' || pathname.startsWith('/courses') },
    { label: 'Search', to: `/search${schoolQuery}`, active: pathname.startsWith('/search') },
    { label: 'Professors', to: `/professors${schoolQuery}`, active: pathname.startsWith('/professors') },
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
              pt: { xs: 0.5, md: 0 },
              alignItems: 'center',
            }}
          >
            <Box
              component={RouterLink}
              to={schoolHome(school.key)}
              aria-label="findmysyllabus home"
              sx={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 0.75,
                color: 'inherit',
                textDecoration: 'none',
                flexShrink: 0,
                mr: { md: 1 },
              }}
            >
              <Typography
                component="span"
                noWrap
                sx={{ fontFamily: SERIF, fontWeight: 600, fontSize: { xs: '1rem', sm: '1.15rem' }, letterSpacing: '-0.01em' }}
              >
                findmysyllabus
              </Typography>
            </Box>

            <Box
              component="nav"
              aria-label="Main"
              sx={{
                display: 'flex',
                alignSelf: 'stretch',
                order: { xs: 3, md: 0 },
                width: { xs: '100%', md: 'auto' },
                gap: 0.25,
                overflowX: 'auto',
                borderTop: { xs: '1px solid rgba(255,255,255,0.14)', md: 0 },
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
                    minHeight: { xs: 42, md: 56 },
                    px: { xs: 1.5, sm: 1.75 },
                    fontSize: '0.875rem',
                    fontWeight: 500,
                    whiteSpace: 'nowrap',
                    textDecoration: 'none',
                    color: item.active ? '#ffffff' : 'rgba(255, 255, 255, 0.76)',
                    borderBottom: '3px solid',
                    borderBottomColor: item.active ? GMU.gold : 'transparent',
                    transition: 'color 160ms ease, border-color 160ms ease',
                    '&:hover': { color: '#ffffff' },
                  }}
                >
                  {item.label}
                </Box>
              ))}
            </Box>

            <Box sx={{ flexGrow: 1 }} />
            <SchoolPicker />
            <ThemeToggle />
            <Button
              component={RouterLink}
              to={`/upload${schoolQuery}`}
              variant="contained"
              color="secondary"
              size="small"
              sx={{
                whiteSpace: 'nowrap',
                flexShrink: 0,
                minHeight: { xs: 34, sm: 38 },
                px: { xs: 1.25, sm: 1.75 },
                fontSize: { xs: '0.72rem', sm: '0.78rem' },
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

      <Box component="main" id="top" sx={{ flexGrow: 1 }}>
        {home ? (
          <Outlet />
        ) : (
          <Wrap sx={{ py: { xs: 3, md: 4 } }}>
            <Outlet />
          </Wrap>
        )}
      </Box>

      <Box
        component="footer"
        sx={{
          bgcolor: 'surface.footerBg',
          color: 'surface.footerInk',
          borderTop: '3px solid',
          borderColor: 'text.primary',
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
                sx={{ fontFamily: SERIF, fontWeight: 600, fontSize: '1rem', color: 'text.primary', mr: 1.5 }}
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
                  {visits.live} here now, {visits.total.toLocaleString()} visitors.{' '}
                </>
              )}
              Not affiliated with any of the schools listed.
            </Typography>
            <Stack direction="row" component="nav" aria-label="Footer" sx={{ gap: 2.5, flexWrap: 'wrap', flexShrink: 0 }}>
              {[
                [`/professors${schoolQuery}`, 'Professors'],
                ['/privacy', 'Privacy'],
                ['/admin', 'Admin'],
              ].map(([to, label]) => (
                <Link
                  key={to}
                  component={RouterLink}
                  to={to}
                  sx={{
                    color: 'primary.main',
                    fontWeight: 500,
                    fontSize: '0.875rem',
                    minHeight: 36,
                    display: 'inline-flex',
                    alignItems: 'center',
                  }}
                >
                  {label}
                </Link>
              ))}
            </Stack>
          </Stack>
        </Wrap>
      </Box>
    </Box>
  );
}

// Switches between light and dark; the first visit follows the device's setting.
function ThemeToggle() {
  const { mode, systemMode, setMode } = useColorScheme();
  const current = (mode === 'system' ? systemMode : mode) || 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  return (
    <Tooltip title={`Switch to ${next} mode`}>
      <IconButton
        onClick={() => setMode(next)}
        color="inherit"
        aria-label={`Switch to ${next} mode`}
        sx={{
          flexShrink: 0,
          width: { xs: 34, sm: 40 },
          height: { xs: 34, sm: 40 },
          '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.12)' },
        }}
      >
        {current === 'dark' ? <LightModeOutlinedIcon fontSize="small" /> : <DarkModeOutlinedIcon fontSize="small" />}
      </IconButton>
    </Tooltip>
  );
}
