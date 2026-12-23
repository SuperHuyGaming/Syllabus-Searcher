import { Link as RouterLink } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardContent, Link, Skeleton, Stack, Typography } from '@mui/material';
import { api } from '../api';
import { DEFAULT_SCHOOL, coursePath, displayCourse, schoolOf } from '../lib/courses';
import { termLabel } from '../lib/terms';
import { countLabel } from '../lib/plural';
import { REPORT_REASONS } from './ReportDialog';

const reasonLabel = (value) => REPORT_REASONS.find((r) => r.value === value)?.label || value;
// "gatech:CS1301" -> "GATECH CS 1301", so schools with the same course number stay apart; GMU stays "CS 310".
const courseName = (code) =>
  schoolOf(code) === DEFAULT_SCHOOL ? displayCourse(code) : `${schoolOf(code).toUpperCase()} ${displayCourse(code)}`;
// "TERM#2026-3#SEC#001#…" -> "Fall 2026, section 001".
function offeringName(id) {
  const m = /^TERM#([^#]+)#SEC#([^#]+)/.exec(id || '');
  return m ? `${termLabel(m[1])}, section ${m[2]}` : '';
}
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const isSafePath = (page) => typeof page === 'string' && page.startsWith('/') && !page.startsWith('//');
const screenSize = (device) =>
  device && Number.isFinite(device.width) && Number.isFinite(device.height) ? `${device.width}×${device.height}` : '';

// Admin: open problem reports (fix the syllabus in Published syllabi, then resolve) and the courses
// students asked for most.
export default function FeedbackTab({ token, scope = token }) {
  const client = useQueryClient();
  const { data, isPending, error } = useQuery({
    queryKey: ['admin-feedback', scope],
    queryFn: () => api.adminFeedback(token),
    staleTime: 0,
  });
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
          Problem reports ({data.openReports ?? data.reports.length})
        </Typography>
        {resolve.isError && <Alert severity="error" sx={{ mb: 1.5 }}>{resolve.error.message}</Alert>}
        {data.reports.length === 0 ? (
          <Alert severity="success">No open reports.</Alert>
        ) : (
          <Stack spacing={1.5}>
            {data.reports.map((r) => {
              const isBug = r.reason === 'site-bug';
              return (
                <Card key={r.id} variant="outlined">
                  <CardContent sx={{ display: 'grid', gap: 0.5, '&:last-child': { pb: 2 } }}>
                    <Typography sx={{ fontWeight: 600 }}>
                      {isBug ? (
                        <>
                          Site bug
                          {isSafePath(r.page) && (
                            <>
                              {' · '}
                              <Link component={RouterLink} to={r.page}>{r.page}</Link>
                            </>
                          )}
                        </>
                      ) : (
                        <>
                          <Link component={RouterLink} to={coursePath(r.code)}>{courseName(r.code)}</Link>
                          {offeringName(r.offeringId) && ` (${offeringName(r.offeringId)})`}
                          {': '}
                          {reasonLabel(r.reason)}
                        </>
                      )}
                    </Typography>
                    {r.note && <Typography variant="body2">{r.note}</Typography>}
                    <Typography variant="body2" color="text.secondary">
                      {[
                        when(r.createdAt),
                        isBug && screenSize(r.device),
                        r.email && `Reply to ${r.email}`,
                        !isBug && r.fileId && `File ${r.fileId}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Typography>
                    <Box>
                      <Button
                        size="small"
                        onClick={() => resolve.mutate(r.id)}
                        disabled={resolve.isPending}
                        aria-label={`Mark the ${isBug ? 'Site bug' : courseName(r.code)} report resolved`}
                      >
                        Mark resolved
                      </Button>
                    </Box>
                  </CardContent>
                </Card>
              );
            })}
          </Stack>
        )}
      </Box>

      <Box component="section" aria-labelledby="broken-links-heading">
        <Typography id="broken-links-heading" variant="h6" component="h2" sx={{ mb: 1.5 }}>
          Broken links ({(data.brokenLinks || []).length})
        </Typography>
        {(data.brokenLinks || []).length === 0 ? (
          <Alert severity="success">No broken links.</Alert>
        ) : (
          <Stack spacing={1.5}>
            {data.brokenLinks.map((b) => (
              <Card key={b.url} variant="outlined">
                <CardContent sx={{ display: 'grid', gap: 0.5, '&:last-child': { pb: 2 } }}>
                  <Typography sx={{ fontWeight: 600 }}>
                    {b.code ? (
                      <Link component={RouterLink} to={coursePath(b.code)}>
                        {courseName(b.code)}
                      </Link>
                    ) : (
                      'Unlinked course'
                    )}
                    {' · '}
                    {b.status ? `HTTP ${b.status}` : 'Unreachable'}
                  </Typography>
                  <Typography variant="body2" sx={{ wordBreak: 'break-all' }}>
                    <Link href={b.url} target="_blank" rel="noopener noreferrer">
                      {b.url}
                    </Link>
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {[
                      countLabel(b.failures || 2, 'consecutive failure'),
                      b.checkedAt && `last checked ${when(b.checkedAt)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Typography>
                </CardContent>
              </Card>
            ))}
          </Stack>
        )}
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
                  <Link component={RouterLink} to={coursePath(r.code)}>{courseName(r.code)}</Link>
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
