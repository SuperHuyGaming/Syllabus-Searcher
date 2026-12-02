import { Link as RouterLink } from 'react-router-dom';
import { Button, Paper, Stack, Typography } from '@mui/material';
import { SITE_NAME, usePageMeta } from '../lib/seo';
import { GMU, eyebrowSx } from '../theme';

export default function NotFound() {
  usePageMeta({
    title: `Page not found · ${SITE_NAME}`,
    description: 'The page you requested could not be found.',
  });
  return (
    <Paper
      variant="outlined"
      sx={{ maxWidth: 520, mx: 'auto', p: { xs: 3, sm: 5 }, textAlign: 'center', borderTop: `4px solid ${GMU.gold}` }}
    >
      <Stack spacing={2} sx={{ alignItems: 'center' }}>
        <Typography sx={eyebrowSx}>404 · missing page</Typography>
        <Typography variant="h3" component="h1">
          Page not found
        </Typography>
        <Typography variant="body2" color="text.secondary">
          The page you requested could not be found.
        </Typography>
        <Button component={RouterLink} to="/" variant="contained">
          Search syllabi
        </Button>
      </Stack>
    </Paper>
  );
}
