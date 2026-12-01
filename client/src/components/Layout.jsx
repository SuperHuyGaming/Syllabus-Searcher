import { Link as RouterLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AppBar, Box, Button, IconButton, Link, Stack, Toolbar, Tooltip, Typography } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';
import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined';
import LightModeOutlinedIcon from '@mui/icons-material/LightModeOutlined';
import Wrap from './Wrap';
import { api } from '../api';
import { updatedDetails, updatedLabel } from '../lib/status';
import { useVisits } from '../lib/visits';
import { useAnalytics } from '../lib/analytics';
import { SchoolPicker, SchoolProvider } from './School';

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
  useAnalytics(pathname);

  const home = pathname === '/';

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <AppBar position="sticky">
        <Wrap>
          <Toolbar disableGutters sx={{ gap: { xs: 1, sm: 2 } }}>
            <Box
              component={RouterLink}
              to="/"
              aria-label="findmysyllabus home"
              sx={{ display: 'flex', alignItems: 'center', gap: 1.25, color: 'inherit', textDecoration: 'none', flexShrink: 0 }}
            >
              <Typography component="span" noWrap sx={{ fontWeight: 800, fontSize: { xs: 17, sm: 19 }, letterSpacing: '-0.02em' }}>
                findmysyllabus
              </Typography>
            </Box>
            {/* Professors lives in the footer; the home search already finds them by name. */}
            <Box sx={{ flexGrow: 1 }} />
            <SchoolPicker />
            <ThemeToggle />
            <Button component={RouterLink} to="/upload" variant="contained" color="secondary" sx={{ whiteSpace: 'nowrap', flexShrink: 0, minHeight: 44 }}>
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
          <Wrap sx={{ py: { xs: 4, md: 6 } }}>
            <Box sx={{ maxWidth: 900, mx: 'auto' }}>
              <Outlet />
            </Box>
          </Wrap>
        )}
      </Box>

      <Box component="footer" sx={{ bgcolor: '#07170e', color: '#c3cec6' }}>
        <Wrap sx={{ py: { xs: 6, md: 8 } }}>
          <Stack direction={{ xs: 'column', md: 'row' }} sx={{ gap: 4, justifyContent: 'space-between', alignItems: { md: 'flex-end' } }}>
            <Box>
              <Stack direction="row" sx={{ alignItems: 'center', gap: 1.25, color: '#ffffff', mb: 2 }}>
                                <Typography sx={{ fontWeight: 800, fontSize: 19, letterSpacing: '-0.02em' }}>findmysyllabus</Typography>
              </Stack>
              <Typography variant="body2" sx={{ maxWidth: '52ch' }}>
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
            </Box>
            <Stack direction="row" component="nav" aria-label="Footer" sx={{ gap: 3, flexWrap: 'wrap' }}>
              {[
                ['/professors', 'Professors'],
                ['/privacy', 'Privacy'],
                ['/admin', 'Admin'],
              ].map(([to, label]) => (
                <Link key={to} component={RouterLink} to={to} sx={{ color: '#ffffff', fontSize: 15, minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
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
      <IconButton onClick={() => setMode(next)} color="inherit" aria-label={`Switch to ${next} mode`} sx={{ flexShrink: 0, width: 44, height: 44 }}>
        {current === 'dark' ? <LightModeOutlinedIcon fontSize="small" /> : <DarkModeOutlinedIcon fontSize="small" />}
      </IconButton>
    </Tooltip>
  );
}
