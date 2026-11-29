import { Link as RouterLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AppBar, Box, Button, Container, Link, Toolbar, Typography } from '@mui/material';
import MenuBookIcon from '@mui/icons-material/MenuBook';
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
  useAnalytics(useLocation().pathname);

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <AppBar position="static" elevation={0}>
        <Toolbar sx={{ gap: 1 }}>
          {/* On a phone the name gives its room to the school picker; the book icon still links home. */}
          <Typography
            component={RouterLink}
            to="/"
            variant="h6"
            noWrap
            aria-label="Syllabus Searcher home"
            sx={{
              flexGrow: 1,
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              minWidth: 0,
              color: 'inherit',
              textDecoration: 'none',
              fontWeight: 700,
              fontSize: 20,
            }}
          >
            <MenuBookIcon aria-hidden />
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
              Syllabus Searcher
            </Box>
          </Typography>
          <SchoolPicker />
          <Button component={RouterLink} to="/professors" color="inherit">
            Professors
          </Button>
          <Button
            component={RouterLink}
            to="/upload"
            color="secondary"
            variant="contained"
            disableElevation
            sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            Upload
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
              &nbsp;a syllabus
            </Box>
          </Button>
        </Toolbar>
      </AppBar>

      <Container component="main" maxWidth="md" sx={{ py: 4, flexGrow: 1 }}>
        <Outlet />
      </Container>

      <Box component="footer" sx={{ py: 3, textAlign: 'center', color: 'text.secondary', fontSize: 14 }}>
        {updated && (
          <Box component="span" title={details || undefined} data-testid="data-last-updated">
            Data last updated{' '}
            <time dateTime={status.lastUpdated}>{updated}</time>.{' '}
          </Box>
        )}
        {visits && (
          <>
            {visits.live} here now, {visits.total.toLocaleString()} visitors.{' '}
          </>
        )}
        Not affiliated with any of the schools listed.{' '}
        <Link component={RouterLink} to="/privacy" color="inherit">
          Privacy
        </Link>
        {' · '}
        <Link component={RouterLink} to="/admin" color="inherit">
          Admin
        </Link>
      </Box>
    </Box>
  );
}
