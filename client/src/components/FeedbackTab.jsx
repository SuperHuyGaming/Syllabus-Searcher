import { Link as RouterLink } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardContent, Link, Skeleton, Stack, Typography } from '@mui/material';
import { api } from '../api';
import { coursePath, displayCourse } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { REPORT_REASONS } from './ReportDialog';

const reasonLabel = (value) => REPORT_REASONS.find((r) => r.value === value)?.label || value;
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '');

// Admin: open problem reports (fix the syllabus in Published syllabi, then resolve) and the courses
// students asked for most.
export default function FeedbackTab({ token }) {
  const client = useQueryClient();
  const { data, isPending, error } = useQuery({ queryKey: ['admin-feedback'], queryFn: () => api.adminFeedback(token) });
  const resolve = useMutation({
    mutationFn: (id) => api.resolveReport(id, token),
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin-feedback'] }),
  });

  if (isPending) return <Skeleton variant="rounded" height={200} />;
  if (error) return <Alert severity="error">{error.message}</Alert>;

  return (
    <Stack spacing={4}>
      <Box component="section" aria-labelledby="reports-heading">
        <Typography id="reports-heading" variant="h6" component="h2" sx={{ mb: 1.5 }}>
          Problem reports ({data.reports.length})
        </Typography>
        {data.reports.length === 0 ? (
          <Alert severity="success">No open reports.</Alert>
        ) : (
          <Stack spacing={1.5}>
            {data.reports.map((r) => (
              <Card key={r.id} variant="outlined">
                <CardContent sx={{ display: 'grid', gap: 0.5, '&:last-child': { pb: 2 } }}>
                  <Typography sx={{ fontWeight: 600 }}>
                    <Link component={RouterLink} to={coursePath(r.code)}>{displayCourse(r.code)}</Link>
                    {': '}
                    {reasonLabel(r.reason)}
                  </Typography>
                  {r.note && <Typography variant="body2">{r.note}</Typography>}
                  <Typography variant="body2" color="text.secondary">
                    {[when(r.createdAt), r.email && `Reply to ${r.email}`, r.fileId && `File ${r.fileId}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </Typography>
                  <Box>
                    <Button size="small" onClick={() => resolve.mutate(r.id)} disabled={resolve.isPending}>
                      Mark resolved
                    </Button>
                  </Box>
                </CardContent>
              </Card>
            ))}
          </Stack>
        )}
        {resolve.isError && <Alert severity="error" sx={{ mt: 1 }}>{resolve.error.message}</Alert>}
      </Box>

      <Box component="section" aria-labelledby="requests-heading">
        <Typography id="requests-heading" variant="h6" component="h2" sx={{ mb: 1.5 }}>
          Most requested syllabi
        </Typography>
        {data.requests.length === 0 ? (
          <Alert severity="info">No requests yet.</Alert>
        ) : (
          <Card variant="outlined">
            <Box component="ol" sx={{ m: 0, py: 1, pl: 5, pr: 2 }}>
              {data.requests.map((r) => (
                <Box component="li" key={r.code} sx={{ py: 0.5 }}>
                  <Link component={RouterLink} to={coursePath(r.code)}>{displayCourse(r.code)}</Link>
                  {' '}
                  <Typography component="span" variant="body2" color="text.secondary">
                    {countLabel(r.count, 'request')}, last {when(r.lastAt)}
                  </Typography>
                </Box>
              ))}
            </Box>
          </Card>
        )}
      </Box>
    </Stack>
  );
}
