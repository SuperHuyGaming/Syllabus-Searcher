import { lazy, Suspense, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import CloseIcon from '@mui/icons-material/Close';
import DownloadIcon from '@mui/icons-material/Download';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import ErrorBoundary from './ErrorBoundary';
import { syllabusUrl } from '../api';

// pdf.js is large, so it is only downloaded when a student opens a preview.
const PdfViewer = lazy(() => import('./PdfViewer'));

// Some files are on another address (/api/syllabi redirects there), which the site's
// Content-Security-Policy keeps the page from reading: those get a link to open them instead.
export default function PdfPreviewDialog({ open, onClose, fileId, title = 'Syllabus preview' }) {
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open || !fileId) return undefined;
    const controller = new AbortController();
    fetch(syllabusUrl(fileId), { signal: controller.signal, redirect: 'manual' })
      .then((res) => {
        if (res.type === 'opaqueredirect') return null;
        if (!res.ok) throw new Error(`Could not load syllabus (${res.status})`);
        return res.arrayBuffer();
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          setResult({ fileId, data, error: null });
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setResult({ fileId, data: null, error: err?.message || 'Could not load this PDF' });
      });
    return () => controller.abort();
  }, [open, fileId]);

  const active = open && fileId;
  const current = active && result?.fileId === fileId ? result : null;
  const loading = Boolean(active && !current);
  const error = current?.error || null;
  const pdfData = current?.data || null;
  const linked = Boolean(current && !error && !pdfData);

  const url = fileId ? syllabusUrl(fileId) : '';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullScreen={isPhone}
      fullWidth
      maxWidth="lg"
      aria-labelledby="pdf-preview-title"
    >
      <DialogTitle
        id="pdf-preview-title"
        sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, pr: 1.5 }}
      >
        <Typography component="span" variant="h6" noWrap>
          {title}
        </Typography>
        <IconButton aria-label="Close preview" onClick={onClose} sx={{ minWidth: 44, minHeight: 44 }}>
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers sx={{ height: isPhone ? 'auto' : '75vh', display: 'flex', flexDirection: 'column' }}>
        {loading && (
          <Stack spacing={1.5} sx={{ alignItems: 'center', justifyContent: 'center', flex: 1, py: 4 }}>
            <CircularProgress size={28} />
            <Typography variant="body2" color="text.secondary">
              Loading syllabus…
            </Typography>
          </Stack>
        )}
        {error && (
          <Alert severity="error" sx={{ my: 1 }}>
            Could not load this preview: {error}
          </Alert>
        )}
        {current && !error && (
          <ErrorBoundary message="Could not show this PDF">
            <Suspense
              fallback={
                <Stack spacing={1.5} sx={{ alignItems: 'center', justifyContent: 'center', flex: 1, py: 4 }}>
                  <CircularProgress size={28} />
                  <Typography variant="body2" color="text.secondary">
                    Loading viewer…
                  </Typography>
                </Stack>
              }
            >
              <PdfViewer data={pdfData} linked={linked} fileId={fileId} />
            </Suspense>
          </ErrorBoundary>
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: { xs: 2, sm: 3 }, py: 1.5 }}>
        {url && (
          <>
            <Button
              component="a"
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              startIcon={<OpenInNewIcon />}
              sx={{ minHeight: { xs: 44, sm: 36 } }}
            >
              Open in new tab
            </Button>
            <Button
              component="a"
              href={url}
              download
              startIcon={<DownloadIcon />}
              sx={{ minHeight: { xs: 44, sm: 36 } }}
            >
              Download
            </Button>
          </>
        )}
        <Box sx={{ flexGrow: 1 }} />
        <Button onClick={onClose} variant="outlined" sx={{ minHeight: { xs: 44, sm: 36 } }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
