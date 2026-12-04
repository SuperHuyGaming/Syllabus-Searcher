import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Radio,
  RadioGroup,
  TextField,
} from '@mui/material';
import { api } from '../api';

export const REPORT_REASONS = [
  { value: 'not-a-syllabus', label: 'This isn’t a syllabus' },
  { value: 'wrong-course', label: 'It’s for a different course' },
  { value: 'wrong-details', label: 'The term, section or professor is wrong' },
  { value: 'broken-link', label: 'The file doesn’t open' },
  { value: 'removal', label: 'I’m the instructor and want it removed' },
  { value: 'other', label: 'Something else' },
];

// "Report a problem" on one syllabus. Reports go to the admin page's Reports tab.
export default function ReportDialog({ open, onClose, courseCode, courseDisplay, offering }) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [email, setEmail] = useState('');
  const send = useMutation({
    mutationFn: () =>
      api.report({ code: courseCode, fileId: offering.fileId, offeringId: offering.id, reason, note, email }),
  });

  function close() {
    onClose();
    // Reset after the closing animation, so the form doesn't flash empty.
    setTimeout(() => {
      setReason('');
      setNote('');
      setEmail('');
      send.reset();
    }, 200);
  }

  return (
    <Dialog open={open} onClose={close} fullWidth maxWidth="xs" aria-labelledby="report-title">
      <DialogTitle id="report-title">
        Report a problem with this {courseDisplay} syllabus
      </DialogTitle>
      {send.isSuccess ? (
        <>
          <DialogContent>
            <Alert severity="success">Report sent. Thanks for helping keep the syllabi right.</Alert>
          </DialogContent>
          <DialogActions>
            <Button onClick={close}>Close</Button>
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
            <RadioGroup aria-label="What’s wrong?" value={reason} onChange={(e) => setReason(e.target.value)}>
              {REPORT_REASONS.map((r) => (
                <FormControlLabel key={r.value} value={r.value} control={<Radio size="small" />} label={r.label} />
              ))}
            </RadioGroup>
            <TextField
              label="Details (optional)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              multiline
              minRows={2}
              fullWidth
              inputProps={{ maxLength: 1000 }}
              sx={{ mt: 2 }}
            />
            {reason === 'removal' && (
              <TextField
                label="Your school email, so we can confirm"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                fullWidth
                sx={{ mt: 2 }}
              />
            )}
            {send.isError && <Alert severity="error" sx={{ mt: 2 }}>{send.error.message}</Alert>}
          </DialogContent>
          <DialogActions>
            <Button onClick={close}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={!reason || send.isPending}>
              {send.isPending ? 'Sending…' : 'Send report'}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}
