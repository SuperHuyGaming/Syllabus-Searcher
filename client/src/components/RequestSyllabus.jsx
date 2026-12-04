import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Typography } from '@mui/material';
import { api } from '../api';
import { countLabel } from '../lib/plural';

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
export default function RequestSyllabus({ code, display }) {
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
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
      <Button variant="outlined" onClick={() => send.mutate()} disabled={asked || send.isPending}>
        {asked ? 'Requested' : `Request the ${display} syllabus`}
      </Button>
      <Typography variant="body2" color="text.secondary">
        {count > 0 ? `${countLabel(count, 'student has', 'students have')} asked for this syllabus.` : 'Be the first to ask for it.'}
      </Typography>
      <Box role="status" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
        {asked && send.isSuccess ? 'Request sent.' : ''}
      </Box>
      {send.isError && <Alert severity="error" sx={{ flexBasis: '100%' }}>{send.error.message}</Alert>}
    </Box>
  );
}
