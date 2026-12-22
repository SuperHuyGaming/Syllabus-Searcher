import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Typography } from '@mui/material';
import { api } from '../api';
import { countLabel } from '../lib/plural';
import { screenReaderOnlySx } from '../theme';

const STORAGE_KEY = 'requested-syllabi';

function requestedBefore(code) {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]').includes(code);
  } catch {
    return false;
  }
}

function remember(code) {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...new Set([...list, code])].slice(-200)));
  } catch {
    // Private mode: the request still counts, the button just won't remember it.
  }
}

// On a course with no syllabus: lets a student say they want one. The counts tell the admin which
// courses to look for first, and tell students who took the course that others need it.
// `children` (the Upload button) sits beside the request button.
export default function RequestSyllabus({ code, display, children }) {
  const client = useQueryClient();
  const [asked, setAsked] = useState(() => requestedBefore(code));
  const { data } = useQuery({ queryKey: ['requests', code], queryFn: () => api.requestCount(code) });
  const send = useMutation({
    mutationFn: () => api.requestSyllabus(code),
    onSuccess: (res) => {
      remember(code);
      setAsked(true);
      client.setQueryData(['requests', code], res);
    },
  });
  const count = data?.count || 0;

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Button
          variant="contained"
          disableElevation
          onClick={() => send.mutate()}
          disabled={asked || send.isPending}
          sx={{ minHeight: { xs: 44, sm: 40 } }}
        >
          {asked ? 'Requested' : `Request the ${display} syllabus`}
        </Button>
        {children}
      </Box>
      {count > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {countLabel(count, 'student has', 'students have')} asked for this syllabus.
        </Typography>
      )}
      <Box role="status" sx={screenReaderOnlySx}>
        {asked && send.isSuccess ? 'Request sent.' : ''}
      </Box>
      {send.isError && <Alert severity="error" sx={{ flexBasis: '100%' }}>{send.error.message}</Alert>}
    </Box>
  );
}
