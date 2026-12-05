import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { api } from '../api';

// Site-wide "Report a bug" dialog opened from the footer. Reports go to the admin Reports tab.
export default function BugReportDialog({ open, onClose, page }) {
  const id = useId();
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const path = page || (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/');
  const [note, setNote] = useState('');
  const [email, setEmail] = useState('');
  const send = useMutation({
    mutationFn: () =>
      api.reportBug({
        note,
        page: path,
        device: {
          width: window.innerWidth,
          height: window.innerHeight,
          ua: navigator.userAgent,
        },
        email,
      }),
  });

  // Cleared once the dialog has finished closing, so the form doesn't flash empty.
  function reset() {
    setNote('');
    setEmail('');
    send.reset();
  }

  // Stays open while a report is sending, so its answer lands in this dialog.
  const close = () => {
    if (!send.isPending) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      fullScreen={fullScreen}
      fullWidth
      maxWidth="xs"
      aria-labelledby={`${id}-title`}
      slotProps={{ transition: { onExited: reset } }}
    >
      <DialogTitle id={`${id}-title`}>Report a bug</DialogTitle>
      {send.isSuccess ? (
        <>
          <DialogContent>
            <Alert severity="success">Thanks! We read every report.</Alert>
          </DialogContent>
          <DialogActions>
            <Button onClick={close} autoFocus>Close</Button>
          </DialogActions>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate();
          }}
        >
          <DialogContent sx={{ pt: 0 }}>
            <TextField
              label="What went wrong?"
              helperText="What you clicked or searched, and what you expected."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              multiline
              minRows={3}
              fullWidth
              slotProps={{ htmlInput: { maxLength: 2000 } }}
              sx={{ mt: 1 }}
            />
            <TextField
              label="Your email, if you want a reply"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              fullWidth
              slotProps={{ htmlInput: { maxLength: 254 } }}
              sx={{ mt: 2 }}
            />
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
              We&apos;ll include this page ({path}) and your screen size.
            </Typography>
            {send.isError && <Alert severity="error" sx={{ mt: 2 }}>{send.error.message}</Alert>}
          </DialogContent>
          <DialogActions>
            <Button onClick={close} disabled={send.isPending}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={!note.trim() || send.isPending}>
              {send.isPending ? 'Sending…' : 'Send'}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}
