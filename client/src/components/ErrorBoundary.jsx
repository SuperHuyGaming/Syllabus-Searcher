import { Component } from 'react';
import { Link as RouterLink, useInRouterContext } from 'react-router-dom';
import { Alert, Button, Paper, Stack, Typography } from '@mui/material';
import { eyebrowSx } from '../theme';
import { isStaleChunkError, reloadForNewVersion } from '../lib/staleChunk';

function BackHomeButton({ onReset }) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Button component={RouterLink} to="/" variant="contained" onClick={onReset}>
        Back to home
      </Button>
    );
  }
  return (
    <Button component="a" href="/" variant="contained" onClick={onReset}>
      Back to home
    </Button>
  );
}

// Catches a crash in one part of the page (like the PDF viewer) or an entire route and shows
// a message there, instead of React unmounting the whole app and leaving a blank page.
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    // A page file from the build before a deploy: reload for the new one (once).
    if (isStaleChunkError(error) && reloadForNewVersion()) return;
    console.error(error);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  reset = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      if (this.props.message) {
        return <Alert severity="error">{this.props.message}: {this.state.error.message}</Alert>;
      }
      return (
        <Paper
          variant="outlined"
          sx={{ maxWidth: 520, mx: 'auto', p: { xs: 3, sm: 5 }, textAlign: 'center' }}
        >
          <Stack spacing={2} sx={{ alignItems: 'center' }}>
            <Typography sx={eyebrowSx}>Unexpected error</Typography>
            <Typography variant="h4" component="h1">
              Something went wrong
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {this.state.error.message || 'This page ran into a problem.'}
            </Typography>
            <BackHomeButton onReset={this.reset} />
          </Stack>
        </Paper>
      );
    }
    return this.props.children;
  }
}
